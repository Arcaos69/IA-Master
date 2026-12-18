// Logique de la fonction « github » avec une base simulée, un faux Vault et un faux GitHub (aucun accès réseau).
// Lancer : cd supabase/functions/github && deno test --allow-env --allow-read .
import { assert, assertEquals, assertFalse, assertMatch, assertNotEquals } from 'jsr:@std/assert@1';

import { fakeDb, type Row } from '../_shared/fake-db.ts';
import { handleGithub, MAX_ARCHIVE_KB } from './github.ts';

const ME = '00000000-0000-4000-8000-0000000000a1';
const OTHER = '00000000-0000-4000-8000-0000000000a2';
const TOKEN = 'gho_SENTINELJETONSECRET0123456789';
const REFRESH = 'ghr_SENTINELREFRESH0123456789';
const NEW_TOKEN = 'gho_NOUVEAUJETONSECRET0123456789';
const DEVICE_CODE = 'devcode-3584d83530557fdd1f46af8289938c8ef79f9dc5';
const NOW = Date.parse('2026-12-09T10:00:00Z');

type Call = {
  url: string;
  method: string;
  headers: Record<string, string>;
  form: Record<string, string> | null;
  json: unknown;
};
type Handler = (call: Call) => Response | undefined;

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

type Creds = { token: string; refresh_token: string | null; expires_at: string | null };

function setup(
  options: {
    connected?: Partial<Creds> | false;
    handlers?: Handler[];
    tables?: Record<string, Row[]>;
    fetch?: typeof fetch;
  } = {},
) {
  const creds = new Map<string, Creds>();
  const saved: Row[] = [];
  const rpcLog: string[] = [];
  const locks = new Set<string>();
  const updates: Row[] = [];
  const tables: Record<string, Row[]> = { github_device_flows: [], github_connections: [], ...options.tables };
  if (options.connected !== false) {
    creds.set(ME, { token: TOKEN, refresh_token: null, expires_at: null, ...options.connected });
    tables.github_connections.push({
      owner_id: ME,
      login: 'antoine-d',
      avatar_url: 'https://avatars.githubusercontent.com/u/1?v=4',
      scopes: ['repo', 'read:user'],
      expires_at: options.connected?.expires_at ?? null,
    });
  }
  const rpcs = {
    get_github_credentials: (a: Row) => {
      rpcLog.push('get_github_credentials');
      const c = creds.get(a.p_owner as string);
      return c ? [c] : [];
    },
    save_github_connection: (a: Row) => {
      rpcLog.push('save_github_connection');
      saved.push(a);
      creds.set(a.p_owner as string, {
        token: a.p_token as string,
        refresh_token: (a.p_refresh as string | null) ?? null,
        expires_at: (a.p_expires_at as string | null) ?? null,
      });
      // Comme en SQL : une reconnexion remplace la ligne.
      tables.github_connections = tables.github_connections.filter((r) => r.owner_id !== a.p_owner);
      tables.github_connections.push({
        owner_id: a.p_owner,
        login: a.p_login,
        avatar_url: a.p_avatar,
        scopes: a.p_scopes,
        expires_at: a.p_expires_at,
      });
      return null;
    },
    // Verrou de rafraîchissement : comme en SQL, un seul appel le prend tant qu'il n'est ni rendu ni levé.
    claim_github_refresh: (a: Row) => {
      rpcLog.push('claim_github_refresh');
      if (locks.has(a.p_owner as string)) return false;
      locks.add(a.p_owner as string);
      return true;
    },
    release_github_refresh: (a: Row) => {
      rpcLog.push('release_github_refresh');
      locks.delete(a.p_owner as string);
      return null;
    },
    update_github_token: (a: Row) => {
      rpcLog.push('update_github_token');
      locks.delete(a.p_owner as string);
      const c = creds.get(a.p_owner as string);
      if (!c) return false;
      updates.push(a);
      creds.set(a.p_owner as string, {
        token: a.p_token as string,
        refresh_token: (a.p_refresh as string | null) ?? c.refresh_token,
        expires_at: (a.p_expires_at as string | null) ?? null,
      });
      return true;
    },
    delete_github_connection: (a: Row) => {
      rpcLog.push('delete_github_connection');
      const had = creds.delete(a.p_owner as string);
      tables.github_connections = tables.github_connections.filter((r) => r.owner_id !== a.p_owner);
      tables.github_device_flows = tables.github_device_flows.filter((r) => r.owner_id !== a.p_owner);
      return had;
    },
  };
  const calls: Call[] = [];
  const handlers = options.handlers ?? [];
  const fetcher = ((input: string | URL | Request, init?: RequestInit) => {
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((v, k) => (headers[k] = v));
    const call: Call = {
      url: String(input),
      method: init?.method ?? 'GET',
      headers,
      form: init?.body instanceof URLSearchParams ? Object.fromEntries(init.body) : null,
      json: typeof init?.body === 'string' ? JSON.parse(init.body) : null,
    };
    calls.push(call);
    for (const h of handlers) {
      const res = h(call);
      if (res) return Promise.resolve(res);
    }
    return Promise.resolve(json({ message: 'Not Found' }, 404));
  }) as typeof fetch;
  let now = NOW;
  // La base simulée relit `tables` à chaque appel : delete_github_connection la remplace, on lui passe donc un accès direct.
  const db = fakeDb(
    new Proxy(tables, { get: (t, k: string) => t[k], set: (t, k: string, v) => ((t[k] = v), true) }),
    rpcs,
  );
  const cache = new Map<string, { at: number; value: unknown }>();
  const sleep = () => new Promise<void>((r) => setTimeout(r, 1));
  const deps = { db: db as never, fetch: options.fetch ?? fetcher, now: () => now, cache, sleep };
  return {
    tables,
    creds,
    locks,
    updates,
    saved,
    rpcLog,
    calls,
    cache,
    clock: (ms: number) => (now = NOW + ms),
    call: (body: unknown, userId = ME) => handleGithub(deps, { userId, body }),
    github: (path: string) => calls.filter((c) => c.url.startsWith(`https://api.github.com${path}`)),
  };
}

// --- Faux GitHub ---------------------------------------------------------------------------------------------------

const deviceCode: Handler = (c) =>
  c.url === 'https://github.com/login/device/code'
    ? json({
      device_code: DEVICE_CODE,
      user_code: 'WDJB-MJHT',
      verification_uri: 'https://github.com/login/device',
      expires_in: 900,
      interval: 5,
    })
    : undefined;

const accessToken = (reply: Record<string, unknown>): Handler => (c) =>
  c.url === 'https://github.com/login/oauth/access_token' ? json(reply) : undefined;

const profile: Handler = (c) =>
  c.url === 'https://api.github.com/user'
    ? json({ login: 'antoine-d', avatar_url: 'https://avatars.githubusercontent.com/u/1?v=4' })
    : undefined;

const commit = (i: number) => ({
  sha: `${String(i).padStart(7, '0')}abcdef0123456789abcdef0123456789abc`,
  html_url: `https://github.com/a/b/commit/${i}`,
  commit: { message: `Commit ${i}\n\nDétail`, author: { name: 'Antoine', date: `2026-12-09T0${i}:00:00Z` } },
  author: { login: 'antoine-d' },
});

const repoApi = (overrides: Record<string, unknown> = {}): Handler => (c) =>
  c.url === 'https://api.github.com/repos/a/b'
    ? json({ default_branch: 'main', pushed_at: '2026-12-09T09:30:00Z', size: 2048, ...overrides })
    : undefined;

const repoRoutes = (checks: unknown[] = [{ name: 'test', status: 'completed', conclusion: 'success' }]): Handler[] => [
  repoApi(),
  (
    c,
  ) => (c.url.startsWith('https://api.github.com/repos/a/b/commits?')
    ? json([commit(3), commit(2), commit(1)])
    : undefined),
  (
    c,
  ) => (/\/commits\/0000003[0-9a-f]+\/check-runs/.test(c.url)
    ? json({ total_count: checks.length, check_runs: checks })
    : undefined),
  (c) =>
    c.url.includes('/pulls?state=open')
      ? json([{
        number: 12,
        title: 'Ajoute GitHub',
        state: 'open',
        user: { login: 'antoine-d' },
        html_url: 'https://github.com/a/b/pull/12',
        created_at: '2026-12-08T10:00:00Z',
        merged_at: null,
      }])
      : undefined,
  (c) =>
    c.url.includes('/pulls?state=closed')
      ? json([
        {
          number: 11,
          title: 'Fusionnée',
          state: 'closed',
          merged_at: '2026-12-07T10:00:00Z',
          user: { login: 'x' },
          html_url: 'https://github.com/a/b/pull/11',
        },
        {
          number: 10,
          title: 'Fermée sans fusion',
          state: 'closed',
          merged_at: null,
          user: { login: 'x' },
          html_url: 'https://github.com/a/b/pull/10',
        },
      ])
      : undefined,
];

/** Aucune réponse ne doit jamais contenir un jeton. */
function assertNoSecret(value: unknown) {
  const text = JSON.stringify(value);
  for (const secret of [TOKEN, REFRESH, NEW_TOKEN, DEVICE_CODE]) {
    assertFalse(text.includes(secret), `fuite : ${secret}`);
  }
}

// --- Connexion ------------------------------------------------------------------------------------------------------

Deno.test('start : demande le code à GitHub avec l’identifiant public et les droits, garde le device_code côté serveur', async () => {
  const t = setup({ connected: false, handlers: [deviceCode] });
  const res = await t.call({ action: 'start' });
  assertEquals(res.status, 200);
  assertEquals(res.body, {
    user_code: 'WDJB-MJHT',
    verification_uri: 'https://github.com/login/device',
    interval: 5,
    expires_in: 900,
    flow: new Date(NOW + 900_000).toISOString(),
  });
  assertNoSecret(res.body);
  const [call] = t.calls;
  assertEquals(call.method, 'POST');
  assertEquals(call.form, { client_id: 'Ov23livT6cTarMGCxsKH', scope: 'repo read:user workflow' });
  assertFalse('client_secret' in (call.form ?? {}), 'jamais de client_secret');
  assertEquals(call.headers.accept, 'application/json');
  assertEquals(call.headers['user-agent'], 'IA-Master');
  // Le device_code est rangé dans la table privée, avec le délai et l’échéance.
  assertEquals(t.tables.github_device_flows.length, 1);
  const flow = t.tables.github_device_flows[0];
  assertEquals(flow.owner_id, ME);
  assertEquals(flow.device_code, DEVICE_CODE);
  assertEquals(flow.interval_s, 5);
  assertEquals(flow.expires_at, new Date(NOW + 900_000).toISOString());
});

Deno.test('start : une nouvelle demande remplace l’ancienne ; adresse venue d’ailleurs ignorée', async () => {
  const t = setup({
    connected: false,
    handlers: [
      (c) => (c.url.endsWith('/device/code')
        ? json({
          device_code: 'x'.repeat(40),
          user_code: 'ABCD-1234',
          verification_uri: 'https://evil.example/login',
          expires_in: 900,
          interval: 5,
        })
        : undefined),
    ],
    tables: { github_device_flows: [{ owner_id: ME, device_code: 'ancien-code-ancien', interval_s: 5 }] },
  });
  const res = await t.call({ action: 'start' });
  assertEquals(res.body.verification_uri, 'https://github.com/login/device');
  assertEquals(t.tables.github_device_flows.length, 1);
  assertNotEquals(t.tables.github_device_flows[0].device_code, 'ancien-code-ancien');
});

Deno.test('start : Device Flow désactivé, réponse illisible, GitHub en panne', async () => {
  const off = setup({
    connected: false,
    handlers: [(c) => (c.url.endsWith('/device/code') ? json({ error: 'device_flow_disabled' }) : undefined)],
  });
  const a = await off.call({ action: 'start' });
  assertEquals(a.status, 400);
  assertEquals(a.body.code, 'device_flow_disabled');
  assertMatch(String(a.body.error), /Device Flow/);

  const bad = setup({
    connected: false,
    handlers: [
      (
        c,
      ) => (c.url.endsWith('/device/code') ? json({ user_code: '<script>', device_code: 'x'.repeat(40) }) : undefined),
    ],
  });
  assertEquals((await bad.call({ action: 'start' })).status, 502);
  assertEquals(bad.tables.github_device_flows.length, 0);

  const down = setup({
    connected: false,
    fetch: (() =>
      Promise.reject(
        new TypeError('error sending request for url (https://github.com/login/device/code?secret=1)'),
      )) as typeof fetch,
  });
  const res = await down.call({ action: 'start' });
  assertEquals(res.status, 502);
  assertEquals(res.body.code, 'github_down');
  assertFalse(JSON.stringify(res.body).includes('secret=1'), 'aucune adresse de la requête dans le message');
});

Deno.test('poll : en attente, puis pas de question à GitHub avant le délai demandé', async () => {
  const t = setup({ connected: false, handlers: [deviceCode, accessToken({ error: 'authorization_pending' })] });
  await t.call({ action: 'start' });
  // Tout de suite après : GitHub ne doit pas être interrogé (il répondrait « slow_down »).
  assertEquals((await t.call({ action: 'poll' })).body, { status: 'pending', interval: 5 });
  assertEquals(t.calls.filter((c) => c.url.endsWith('/access_token')).length, 0);
  // Après le délai : une question, réponse « en attente ».
  t.clock(6000);
  assertEquals((await t.call({ action: 'poll' })).body, { status: 'pending', interval: 5 });
  const asked = t.calls.filter((c) => c.url.endsWith('/access_token'));
  assertEquals(asked.length, 1);
  assertEquals(asked[0].form, {
    client_id: 'Ov23livT6cTarMGCxsKH',
    device_code: DEVICE_CODE,
    grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
  });
  assertFalse('client_secret' in (asked[0].form ?? {}));
  // Encore trop tôt : pas de nouvelle question.
  t.clock(7000);
  await t.call({ action: 'poll' });
  assertEquals(t.calls.filter((c) => c.url.endsWith('/access_token')).length, 1);
});

Deno.test('poll : deux appels en même temps ne posent qu’une question à GitHub', async () => {
  const t = setup({ connected: false, handlers: [deviceCode, accessToken({ error: 'authorization_pending' })] });
  await t.call({ action: 'start' });
  t.clock(6000);
  const [a, b] = await Promise.all([t.call({ action: 'poll' }), t.call({ action: 'poll' })]);
  assertEquals(a.body.status, 'pending');
  assertEquals(b.body.status, 'pending');
  assertEquals(t.calls.filter((c) => c.url.endsWith('/access_token')).length, 1);
});

Deno.test('poll : slow_down ajoute 5 secondes au délai', async () => {
  const t = setup({ connected: false, handlers: [deviceCode, accessToken({ error: 'slow_down', interval: 10 })] });
  await t.call({ action: 'start' });
  t.clock(6000);
  assertEquals((await t.call({ action: 'poll' })).body, { status: 'pending', interval: 10 });
  assertEquals(t.tables.github_device_flows[0].interval_s, 10);
  // GitHub ne donne pas le nouvel intervalle : +5 s sur l’ancien.
  const u = setup({ connected: false, handlers: [deviceCode, accessToken({ error: 'slow_down' })] });
  await u.call({ action: 'start' });
  u.clock(6000);
  assertEquals((await u.call({ action: 'poll' })).body, { status: 'pending', interval: 10 });
});

Deno.test('poll : succès, le jeton part dans Vault et ne revient jamais', async () => {
  const t = setup({
    connected: false,
    handlers: [
      deviceCode,
      accessToken({ access_token: TOKEN, token_type: 'bearer', scope: 'repo,read:user' }),
      profile,
    ],
  });
  await t.call({ action: 'start' });
  t.clock(6000);
  const res = await t.call({ action: 'poll' });
  assertEquals(res.status, 200);
  assertEquals(res.body, {
    status: 'connected',
    login: 'antoine-d',
    avatar_url: 'https://avatars.githubusercontent.com/u/1?v=4',
  });
  assertNoSecret(res.body);
  assertEquals(t.saved.length, 1);
  assertEquals(t.saved[0].p_owner, ME);
  assertEquals(t.saved[0].p_token, TOKEN);
  assertEquals(t.saved[0].p_login, 'antoine-d');
  assertEquals(t.saved[0].p_scopes, ['repo', 'read:user']);
  assertEquals(t.saved[0].p_refresh, null);
  assertEquals(t.saved[0].p_expires_at, null, 'un jeton sans expires_in n’expire pas');
  assertEquals(t.tables.github_device_flows.length, 0, 'la demande est terminée');
  // Le profil est lu avec le jeton, dans les en-têtes demandés par GitHub.
  const [me] = t.github('/user');
  assertEquals(me.headers.authorization, `Bearer ${TOKEN}`);
  assertEquals(me.headers.accept, 'application/vnd.github+json');
  assertEquals(me.headers['x-github-api-version'], '2022-11-28');
  assertEquals(me.headers['user-agent'], 'IA-Master');
  // Un nouvel appel retrouve la connexion sans rien redemander.
  assertEquals((await t.call({ action: 'poll' })).body.status, 'connected');
});

Deno.test('poll : jeton expirant (expires_in, refresh_token) enregistré avec son échéance', async () => {
  const t = setup({
    connected: false,
    handlers: [
      deviceCode,
      accessToken({
        access_token: TOKEN,
        scope: 'repo',
        expires_in: 28800,
        refresh_token: REFRESH,
        refresh_token_expires_in: 15811200,
      }),
      profile,
    ],
  });
  await t.call({ action: 'start' });
  t.clock(6000);
  const res = await t.call({ action: 'poll' });
  assertEquals(res.body.status, 'connected');
  assertNoSecret(res.body);
  assertEquals(t.saved[0].p_refresh, REFRESH);
  assertEquals(t.saved[0].p_expires_at, new Date(NOW + 6000 + 28_800_000).toISOString());
});

Deno.test('poll : profil illisible, le jeton est quand même conservé', async () => {
  const t = setup({ connected: false, handlers: [deviceCode, accessToken({ access_token: TOKEN, scope: 'repo' })] });
  await t.call({ action: 'start' });
  t.clock(6000);
  const res = await t.call({ action: 'poll' });
  assertEquals(res.body.status, 'connected');
  assertEquals(t.saved.length, 1);
});

Deno.test('poll : code expiré, refusé, inconnu, ou délai dépassé', async () => {
  for (
    const [error, status] of [['expired_token', 'expired'], ['access_denied', 'denied'], [
      'incorrect_device_code',
      'expired',
    ]] as const
  ) {
    const t = setup({ connected: false, handlers: [deviceCode, accessToken({ error })] });
    await t.call({ action: 'start' });
    t.clock(6000);
    assertEquals((await t.call({ action: 'poll' })).body, { status });
    // La demande est terminée : la question suivante ne va plus jusqu’à GitHub.
    t.clock(20_000);
    assertEquals((await t.call({ action: 'poll' })).body, { status: 'expired' }, error);
    assertEquals(t.calls.filter((c) => c.url.endsWith('/access_token')).length, 1, error);
    assertEquals(t.saved.length, 0);
  }
  const late = setup({ connected: false, handlers: [deviceCode, accessToken({ error: 'authorization_pending' })] });
  await late.call({ action: 'start' });
  late.clock(901_000);
  assertEquals((await late.call({ action: 'poll' })).body, { status: 'expired' });
  assertEquals(late.calls.filter((c) => c.url.endsWith('/access_token')).length, 0, 'inutile de demander à GitHub');
  // Sans demande ni connexion : expiré.
  assertEquals((await setup({ connected: false }).call({ action: 'poll' })).body, { status: 'expired' });
  // Erreur inattendue de GitHub.
  const odd = setup({
    connected: false,
    handlers: [deviceCode, accessToken({ error: 'incorrect_client_credentials' })],
  });
  await odd.call({ action: 'start' });
  odd.clock(6000);
  assertEquals((await odd.call({ action: 'poll' })).status, 502);
});

Deno.test('reconnexion alors qu’une connexion existe : en attente, puis jeton et droits remplacés', async () => {
  let reply: Record<string, unknown> = { error: 'authorization_pending' };
  const t = setup({
    handlers: [deviceCode, (c) => (c.url.endsWith('/access_token') ? json(reply) : undefined), profile],
  });
  const { flow } = (await t.call({ action: 'start' })).body;
  t.clock(6000);
  assertEquals((await t.call({ action: 'poll', flow })).body.status, 'pending');
  // Tant que rien n’est accepté, l’ancienne connexion reste telle quelle.
  assertEquals(t.creds.get(ME)?.token, TOKEN);
  assertEquals((await t.call({ action: 'status' })).body.has_workflow_scope, false);

  reply = { access_token: NEW_TOKEN, scope: 'read:user,repo,workflow' };
  t.clock(12_000);
  const res = await t.call({ action: 'poll', flow });
  assertEquals(res.body.status, 'connected');
  assertNoSecret(res.body);
  assertEquals(t.creds.get(ME)?.token, NEW_TOKEN);
  const after = (await t.call({ action: 'status' })).body;
  assertEquals(after.scopes, ['read:user', 'repo', 'workflow']);
  assertEquals(after.has_workflow_scope, true);
  assertEquals(t.tables.github_connections.length, 1);
  assertEquals(t.tables.github_device_flows.length, 0);
});

Deno.test('demande expirée ou refusée avec une ancienne connexion : jamais « connected »', async () => {
  const late = setup({ handlers: [deviceCode] });
  const { flow } = (await late.call({ action: 'start' })).body;
  late.clock(901_000);
  // Même répété (réponse perdue en route, autre onglet).
  for (let i = 0; i < 2; i++) assertEquals((await late.call({ action: 'poll', flow })).body, { status: 'expired' });
  assertEquals((await late.call({ action: 'poll' })).body, { status: 'expired' });

  for (const [error, status] of [['expired_token', 'expired'], ['access_denied', 'denied']] as const) {
    const t = setup({ handlers: [deviceCode, accessToken({ error })] });
    const started = (await t.call({ action: 'start' })).body;
    t.clock(6000);
    assertEquals((await t.call({ action: 'poll', flow: started.flow })).body, { status });
    assertEquals((await t.call({ action: 'poll', flow: started.flow })).body, { status: 'expired' });
    assertEquals(t.creds.get(ME)?.token, TOKEN, 'l’ancienne connexion reste');
    assertEquals(t.saved.length, 0);
  }
});

Deno.test('demande remplacée : l’ancien écran lit « expired » sans toucher à la nouvelle', async () => {
  const t = setup({ handlers: [deviceCode, accessToken({ error: 'authorization_pending' })] });
  const first = (await t.call({ action: 'start' })).body;
  t.clock(1000);
  const second = (await t.call({ action: 'start' })).body;
  assertNotEquals(first.flow, second.flow);
  t.clock(10_000);
  assertEquals((await t.call({ action: 'poll', flow: first.flow })).body, { status: 'expired' });
  assertEquals(t.calls.filter((c) => c.url.endsWith('/access_token')).length, 0);
  assertEquals((await t.call({ action: 'poll', flow: second.flow })).body.status, 'pending');
  assertEquals(t.tables.github_device_flows.length, 1);
});

Deno.test('status : non connecté, connecté, jeton expiré', async () => {
  assertEquals((await setup({ connected: false }).call({ action: 'status' })).body, { connected: false });

  const ok = await setup().call({ action: 'status' });
  assertEquals(ok.body, {
    connected: true,
    expired: false,
    login: 'antoine-d',
    avatar_url: 'https://avatars.githubusercontent.com/u/1?v=4',
    scopes: ['repo', 'read:user'],
    has_repo_scope: true,
    has_workflow_scope: false,
  });
  assertNoSecret(ok.body);

  const full = setup();
  full.tables.github_connections[0].scopes = ['repo', 'read:user', 'workflow'];
  assertEquals((await full.call({ action: 'status' })).body.has_workflow_scope, true);

  // Daté, périmé et sans jeton de rafraîchissement : « reconnecte GitHub ».
  const expired = setup({ connected: { expires_at: new Date(NOW - 3600_000).toISOString() } });
  assertEquals((await expired.call({ action: 'status' })).body.expired, true);
  assertEquals(expired.calls.length, 0, 'sans rafraîchissement possible, aucun appel inutile');
});

Deno.test('rafraîchissement : client_id seul, jetons remplacés, jamais renvoyés', async () => {
  const t = setup({
    connected: { token: TOKEN, refresh_token: REFRESH, expires_at: new Date(NOW - 60_000).toISOString() },
    handlers: [
      accessToken({
        access_token: NEW_TOKEN,
        expires_in: 28800,
        refresh_token: 'ghr_NOUVEAU0123456789',
        scope: 'repo',
      }),
      ...repoRoutes(),
    ],
  });
  const res = await t.call({ action: 'activity', repo: 'a/b' });
  assertEquals(res.status, 200);
  assertNoSecret(res.body);
  const refresh = t.calls.find((c) => c.url.endsWith('/access_token'))!;
  assertEquals(refresh.form, {
    client_id: 'Ov23livT6cTarMGCxsKH',
    grant_type: 'refresh_token',
    refresh_token: REFRESH,
  });
  assertFalse('client_secret' in (refresh.form ?? {}));
  assert(t.rpcLog.includes('update_github_token'));
  assertEquals(t.creds.get(ME)?.token, NEW_TOKEN);
  // Les appels suivants utilisent le nouveau jeton.
  assertEquals(t.github('/repos/a/b')[0].headers.authorization, `Bearer ${NEW_TOKEN}`);
  // Et status ne dit plus « expiré ».
  assertEquals((await t.call({ action: 'status' })).body.expired, false);
});

Deno.test('rafraîchissement refusé par GitHub : « reconnecte GitHub »', async () => {
  const t = setup({
    connected: { token: TOKEN, refresh_token: REFRESH, expires_at: new Date(NOW - 60_000).toISOString() },
    handlers: [accessToken({ error: 'bad_refresh_token' })],
  });
  const res = await t.call({ action: 'repos' });
  assertEquals(res.status, 401);
  assertEquals(res.body.code, 'reconnect');
  assertMatch(String(res.body.error), /reconnecte GitHub/);
  assertEquals((await t.call({ action: 'status' })).body.expired, true);
});

const OLD_FAKE = 'jeton-factice-1';
const OLD_REFRESH_FAKE = 'refresh-factice-1';
const NEW_FAKE = 'jeton-factice-2';
const userRepos = (reply: (call: Call) => Response): Handler => (c) =>
  c.url.startsWith('https://api.github.com/user/repos') ? reply(c) : undefined;

Deno.test('rafraîchissements simultanés : un seul appel à GitHub, tous obtiennent le nouveau jeton', async () => {
  const t = setup({
    connected: { token: OLD_FAKE, refresh_token: OLD_REFRESH_FAKE, expires_at: new Date(NOW - 60_000).toISOString() },
    handlers: [accessToken({ access_token: NEW_FAKE, expires_in: 28800, refresh_token: 'refresh-factice-2' }), userRepos(() => json([]))],
  });
  const results = await Promise.all([t.call({ action: 'repos' }), t.call({ action: 'repos' }), t.call({ action: 'status' })]);
  for (const r of results) assertEquals(r.status, 200);
  assertEquals(t.calls.filter((c) => c.url.endsWith('/oauth/access_token')).length, 1, 'un seul rafraîchissement');
  assertEquals(t.rpcLog.filter((n) => n === 'update_github_token').length, 1);
  for (const c of t.github('/user/repos')) assertEquals(c.headers.authorization, `Bearer ${NEW_FAKE}`);
  assertEquals(t.creds.get(ME)?.refresh_token, 'refresh-factice-2');
  assertEquals(t.locks.size, 0, 'verrou levé');
});

Deno.test('rafraîchissement sans nouveau refresh_token : l’ancien est gardé, jamais null', async () => {
  const t = setup({
    connected: { token: OLD_FAKE, refresh_token: OLD_REFRESH_FAKE, expires_at: new Date(NOW - 60_000).toISOString() },
    handlers: [accessToken({ access_token: NEW_FAKE, expires_in: 28800 }), userRepos(() => json([]))],
  });
  assertEquals((await t.call({ action: 'repos' })).status, 200);
  assertEquals(t.updates.length, 1);
  assertEquals(t.updates[0].p_refresh, OLD_REFRESH_FAKE);
  assertEquals(t.updates[0].p_expires_at, new Date(NOW + 28_800_000).toISOString());
  assertEquals(t.creds.get(ME)?.refresh_token, OLD_REFRESH_FAKE);
});

Deno.test('rafraîchissement anticipé : 10 minutes avant l’expiration', async () => {
  const soon = setup({
    connected: { token: OLD_FAKE, refresh_token: OLD_REFRESH_FAKE, expires_at: new Date(NOW + 5 * 60_000).toISOString() },
    handlers: [accessToken({ access_token: NEW_FAKE, expires_in: 28800 }), userRepos(() => json([]))],
  });
  assertEquals((await soon.call({ action: 'repos' })).status, 200);
  assertEquals(soon.github('/user/repos')[0].headers.authorization, `Bearer ${NEW_FAKE}`);
  const later = setup({
    connected: { token: OLD_FAKE, refresh_token: OLD_REFRESH_FAKE, expires_at: new Date(NOW + 30 * 60_000).toISOString() },
    handlers: [userRepos(() => json([]))],
  });
  assertEquals((await later.call({ action: 'repos' })).status, 200);
  assertEquals(later.calls.filter((c) => c.url.endsWith('/oauth/access_token')).length, 0);
});

Deno.test('401 sur un jeton pas encore expiré : un rafraîchissement forcé, une seule fois', async () => {
  const t = setup({
    connected: { token: OLD_FAKE, refresh_token: OLD_REFRESH_FAKE, expires_at: new Date(NOW + 3600_000).toISOString() },
    handlers: [
      accessToken({ access_token: NEW_FAKE, expires_in: 28800, refresh_token: 'refresh-factice-2' }),
      userRepos((c) => c.headers.authorization === `Bearer ${OLD_FAKE}` ? json({ message: 'Bad credentials' }, 401) : json([])),
    ],
  });
  const res = await t.call({ action: 'repos' });
  assertEquals(res.status, 200);
  assertEquals(t.calls.filter((c) => c.url.endsWith('/oauth/access_token')).length, 1);
  assertEquals(t.creds.get(ME)?.token, NEW_FAKE);

  // Le nouveau jeton est refusé lui aussi : « reconnect », sans boucle.
  const dead = setup({
    connected: { token: OLD_FAKE, refresh_token: OLD_REFRESH_FAKE, expires_at: new Date(NOW + 3600_000).toISOString() },
    handlers: [
      accessToken({ access_token: NEW_FAKE, expires_in: 28800, refresh_token: 'refresh-factice-2' }),
      userRepos(() => json({ message: 'Bad credentials' }, 401)),
    ],
  });
  const refused = await dead.call({ action: 'repos' });
  assertEquals(refused.body.code, 'reconnect');
  assertEquals(dead.calls.filter((c) => c.url.endsWith('/oauth/access_token')).length, 1);
});

Deno.test('rafraîchissement refusé pour de bon : reconnect, journal sans secret, verrou rendu', async () => {
  const t = setup({
    connected: { token: OLD_FAKE, refresh_token: OLD_REFRESH_FAKE, expires_at: new Date(NOW - 60_000).toISOString() },
    handlers: [accessToken({ error: 'bad_refresh_token', error_description: 'The refresh token passed is incorrect or expired.' })],
  });
  const logs: string[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => void logs.push(args.map(String).join(' '));
  let res;
  try {
    res = await t.call({ action: 'repos' });
  } finally {
    console.error = original;
  }
  assertEquals(res.body.code, 'reconnect');
  const text = logs.join('\n');
  assertMatch(text, /bad_refresh_token/);
  assertMatch(text, /incorrect or expired/);
  assertFalse(text.includes(OLD_FAKE) || text.includes(OLD_REFRESH_FAKE), 'aucun jeton dans le journal');
  assertEquals(t.locks.size, 0);
});

Deno.test('disconnect : supprime la connexion et vide le cache', async () => {
  const t = setup({
    handlers: [
      (
        c,
      ) => (c.url.startsWith('https://api.github.com/user/repos')
        ? json([{ full_name: 'a/b', private: true, pushed_at: '2026-12-01T00:00:00Z' }])
        : undefined),
    ],
  });
  await t.call({ action: 'repos' });
  assertEquals(t.cache.size, 1);
  assertEquals((await t.call({ action: 'disconnect' })).body, { connected: false });
  assert(t.rpcLog.includes('delete_github_connection'));
  assertEquals(t.cache.size, 0);
  assertEquals((await t.call({ action: 'status' })).body, { connected: false });
  assertEquals((await t.call({ action: 'repos' })).status, 409);
});

// --- Lecture des dépôts ----------------------------------------------------------------------------------------------

Deno.test('sans connexion : « connecte GitHub »', async () => {
  const t = setup({ connected: false });
  for (
    const body of [{ action: 'repos' }, { action: 'activity', repo: 'a/b' }, { action: 'ci', repos: ['a/b'] }, {
      action: 'archive',
      repo: 'a/b',
    }]
  ) {
    const res = await t.call(body);
    assertEquals(res.status, 409, JSON.stringify(body));
    assertEquals(res.body.code, 'not_connected');
  }
  assertEquals(t.calls.length, 0);
});

Deno.test('repos : privés compris, triés par dernier push, bons en-têtes, cache par utilisateur', async () => {
  const t = setup({
    handlers: [
      (c) =>
        c.url.startsWith('https://api.github.com/user/repos')
          ? json([
            { full_name: 'a/vieux', private: false, pushed_at: '2025-01-01T00:00:00Z', default_branch: 'main' },
            {
              full_name: 'a/recent',
              private: true,
              pushed_at: '2026-12-08T00:00:00Z',
              default_branch: 'dev',
              description: 'Mon projet',
            },
            { full_name: 'pas/un/depot' },
          ])
          : undefined,
    ],
  });
  const res = await t.call({ action: 'repos' });
  const list = res.body.repos as { full_name: string; private: boolean }[];
  assertEquals(list.map((r) => r.full_name), ['a/recent', 'a/vieux']);
  assertEquals(list[0].private, true);
  const [call] = t.calls;
  assertMatch(call.url, /sort=pushed&direction=desc&per_page=100/);
  assertEquals(call.headers.authorization, `Bearer ${TOKEN}`);
  assertEquals(call.headers.accept, 'application/vnd.github+json');
  assertEquals(call.headers['x-github-api-version'], '2022-11-28');
  assertEquals(call.headers['user-agent'], 'IA-Master');
  assertNoSecret(res.body);
  // Cache court : pas de seconde requête.
  await t.call({ action: 'repos' });
  assertEquals(t.calls.length, 1);
  // Après 60 s : GitHub est interrogé de nouveau.
  t.clock(61_000);
  await t.call({ action: 'repos' });
  assertEquals(t.calls.length, 2);
});

Deno.test('le cache ne mélange pas les utilisateurs', async () => {
  const t = setup({
    handlers: [
      (
        c,
      ) => (c.url.startsWith('https://api.github.com/user/repos')
        ? json([{ full_name: 'a/b', private: false }])
        : undefined),
    ],
  });
  await t.call({ action: 'repos' });
  // Un autre utilisateur, connecté lui aussi, ne reçoit jamais la réponse en cache d'Antoine : GitHub est interrogé pour lui.
  t.creds.set(OTHER, { token: 'gho_AUTRE', refresh_token: null, expires_at: null });
  assertEquals((await t.call({ action: 'repos' }, OTHER)).status, 200);
  assertEquals(t.calls.length, 2);
  assertEquals(t.calls[1].headers.authorization, 'Bearer gho_AUTRE');
  // Et personne ne lit le cache d'un utilisateur déconnecté.
  assertEquals((await t.call({ action: 'repos' }, '00000000-0000-4000-8000-0000000000a3')).status, 409);
});

Deno.test('owner/name est validé avant tout appel à GitHub', async () => {
  const t = setup({ handlers: repoRoutes() });
  for (
    const repo of [
      '',
      'a',
      'a/b/c',
      '../etc/passwd',
      'a/..',
      'a/b?x=1',
      'a/b#c',
      'a b/c',
      '-a/b',
      'a/b%2f..',
      'https://github.com/a/b',
      42,
      null,
      undefined,
    ]
  ) {
    for (const action of ['activity', 'archive']) {
      const res = await t.call({ action, repo });
      assertEquals(res.status, 400, `${action} ${String(repo)}`);
      assertEquals(res.body.code, 'invalid_repo');
    }
  }
  assertEquals(t.calls.length, 0);
  for (const repos of [[], ['a/..'], ['a/b', 'x'], Array.from({ length: 9 }, (_, i) => `a/r${i}`), 'a/b', null]) {
    assertEquals((await t.call({ action: 'ci', repos })).status, 400);
  }
  assertEquals(t.calls.length, 0);
});

Deno.test('activity : 10 commits, PR ouvertes et fusionnées, CI, dernier push', async () => {
  const t = setup({
    handlers: repoRoutes([
      { name: 'build', status: 'completed', conclusion: 'success' },
      { name: 'test', status: 'completed', conclusion: 'failure', html_url: 'https://github.com/a/b/runs/9' },
      { name: 'lint', status: 'in_progress', conclusion: null },
    ]),
  });
  const res = await t.call({ action: 'activity', repo: 'a/b' });
  assertEquals(res.status, 200);
  const a = res.body.activity as Record<string, any>;
  assertEquals(a.repo, 'a/b');
  assertEquals(a.defaultBranch, 'main');
  assertEquals(a.pushedAt, '2026-12-09T09:30:00Z');
  assertEquals(a.commits.length, 3);
  assertEquals(a.commits[0].message, 'Commit 3 Détail');
  assertEquals(a.commits[0].author, 'antoine-d');
  assertEquals(a.commits[0].url, 'https://github.com/a/b/commit/3');
  assertEquals(a.openPulls.map((p: { number: number }) => p.number), [12]);
  assertEquals(a.mergedPulls.map((p: { number: number }) => p.number), [11], 'la PR fermée sans fusion est écartée');
  assertEquals(a.ci.state, 'failure');
  assertEquals(a.ci.failed, [{ name: 'test', url: 'https://github.com/a/b/runs/9' }]);
  assertEquals(a.ci.pending, 1);
  assertEquals(a.headSha, '0000003abcdef0123456789abcdef0123456789abc');
  // La CI est lue sur le dernier commit de la branche par défaut.
  assertEquals(t.github('/repos/a/b/commits/0000003abcdef0123456789abcdef0123456789abc/check-runs').length, 1);
  assertMatch(t.github('/repos/a/b/commits?')[0].url, /per_page=10/);
  // Tous les appels portent les en-têtes demandés.
  for (const c of t.calls) {
    assertEquals(c.headers['user-agent'], 'IA-Master');
    assertEquals(c.headers['x-github-api-version'], '2022-11-28');
  }
  // 60 s de cache.
  const before = t.calls.length;
  await t.call({ action: 'activity', repo: 'a/b' });
  assertEquals(t.calls.length, before);
});

Deno.test('activity : dépôt vide ou sans CI', async () => {
  const t = setup({
    handlers: [
      repoApi(),
      (c) => (c.url.includes('/commits?') ? json([]) : undefined),
      (c) => (c.url.includes('/pulls?') ? json([]) : undefined),
    ],
  });
  const a = (await t.call({ action: 'activity', repo: 'a/b' })).body.activity as Record<string, any>;
  assertEquals(a.commits, []);
  assertEquals(a.headSha, null);
  assertEquals(a.ci.state, 'none');
  // Pas de commit : pas de requête de CI.
  assertEquals(t.github('/repos/a/b/commits/').length, 0);
});

Deno.test('activity : une CI illisible (droits) n’empêche pas d’afficher les commits', async () => {
  const t = setup({
    handlers: [
      (c) => (c.url.includes('/check-runs') ? json({ message: 'Resource not accessible' }, 403) : undefined),
      ...repoRoutes(),
    ],
  });
  const res = await t.call({ action: 'activity', repo: 'a/b' });
  assertEquals(res.status, 200);
  const a = res.body.activity as Record<string, any>;
  assertEquals(a.commits.length, 3);
  assertEquals(a.ci.state, 'none');
});

Deno.test('erreurs de GitHub : dépôt inaccessible, connexion refusée, limite atteinte, panne', async () => {
  const notFound = setup({ handlers: [] });
  const a = await notFound.call({ action: 'activity', repo: 'a/prive-d-un-autre' });
  assertEquals(a.status, 404);
  assertEquals(a.body.code, 'not_found');

  const revoked = setup({ handlers: [(c) => json({ message: 'Bad credentials' }, 401)] });
  const b = await revoked.call({ action: 'repos' });
  assertEquals(b.status, 401);
  assertEquals(b.body.code, 'reconnect');

  const limited = setup({ handlers: [(c) => json({ message: 'rate limit' }, 403, { 'x-ratelimit-remaining': '0' })] });
  assertEquals((await limited.call({ action: 'repos' })).body.code, 'rate_limited');
  const limited2 = setup({ handlers: [(c) => json({ message: 'slow' }, 429)] });
  assertEquals((await limited2.call({ action: 'repos' })).status, 429);

  const forbidden = setup({ handlers: [(c) => json({ message: 'Resource protected by organization SAML' }, 403)] });
  assertEquals((await forbidden.call({ action: 'activity', repo: 'a/b' })).body.code, 'forbidden');

  const broken = setup({ handlers: [(c) => json({ message: 'oups' }, 500)] });
  assertEquals((await broken.call({ action: 'repos' })).status, 502);
  for (const r of [a, b]) assertNoSecret(r.body);
});

Deno.test('ci : plusieurs dépôts d’un coup, une erreur par dépôt', async () => {
  const t = setup({
    handlers: [
      (c) => (c.url.startsWith('https://api.github.com/repos/a/b/commits?') ? json([commit(3)]) : undefined),
      (c) =>
        c.url.includes('/check-runs')
          ? json({
            check_runs: [{ name: 'test', status: 'completed', conclusion: 'failure' }, {
              name: 'lint',
              status: 'completed',
              conclusion: 'failure',
            }, { name: 'build', status: 'completed', conclusion: 'success' }],
          })
          : undefined,
      (c) => (c.url.startsWith('https://api.github.com/repos/a/vide/commits?') ? json([]) : undefined),
    ],
  });
  const res = await t.call({ action: 'ci', repos: ['a/b', 'a/vide', 'a/inconnu'] });
  assertEquals(res.status, 200);
  assertEquals(res.body.ci, {
    'a/b': { state: 'failure', total: 3, pending: 0, failed: ['test', 'lint'] },
    'a/vide': { state: 'none', total: 0, pending: 0, failed: [] },
    'a/inconnu': { error: 'not_found' },
  });
  // Un seul commit demandé par dépôt (pas 10) : c'est la version légère de l'activité.
  assertMatch(t.github('/repos/a/b/commits?')[0].url, /per_page=1$/);
  // La connexion refusée concerne tous les dépôts : erreur globale.
  const revoked = setup({ handlers: [() => json({ message: 'Bad credentials' }, 401)] });
  assertEquals((await revoked.call({ action: 'ci', repos: ['a/b'] })).body.code, 'reconnect');
});

// --- Archive pour le moteur -------------------------------------------------------------------------------------------

const tarball = (location: string | null, status = 302): Handler => (c) =>
  c.url.startsWith('https://api.github.com/repos/a/b/tarball/')
    ? new Response(null, { status, headers: location ? { location } : {} })
    : undefined;

Deno.test('archive : adresse temporaire de codeload, jamais le jeton', async () => {
  const location = 'https://codeload.github.com/a/b/legacy.tar.gz/refs/heads/main?token=TEMP5MIN';
  const t = setup({ handlers: [repoApi(), tarball(location)] });
  const res = await t.call({ action: 'archive', repo: 'a/b' });
  assertEquals(res.status, 200);
  assertEquals(res.body, { url: location, branch: 'main', expires_in: 300 });
  assertNoSecret(res.body);
  const [, tar] = t.calls;
  assertEquals(tar.url, 'https://api.github.com/repos/a/b/tarball/main');
  assertEquals(tar.headers.authorization, `Bearer ${TOKEN}`);
});

Deno.test('archive : branche avec « / », adresse suspecte, dépôt trop gros ou vide', async () => {
  const slash = setup({
    handlers: [
      repoApi({ default_branch: 'release/v2' }),
      tarball('https://codeload.github.com/a/b/legacy.tar.gz/refs/heads/release/v2'),
    ],
  });
  assertEquals((await slash.call({ action: 'archive', repo: 'a/b' })).status, 200);
  assertEquals(slash.calls[1].url, 'https://api.github.com/repos/a/b/tarball/release/v2');

  for (
    const location of [
      'https://evil.example/a.tar.gz',
      'http://codeload.github.com/a/b',
      'https://codeload.github.com.evil.net/a',
      'javascript:alert(1)',
      '',
      null,
    ]
  ) {
    const t = setup({ handlers: [repoApi(), tarball(location)] });
    const res = await t.call({ action: 'archive', repo: 'a/b' });
    assertEquals(res.status, 502, String(location));
    assertFalse(JSON.stringify(res.body).includes('evil'));
  }
  const noRedirect = setup({ handlers: [repoApi(), (c) => (c.url.includes('/tarball/') ? json({}, 200) : undefined)] });
  assertEquals((await noRedirect.call({ action: 'archive', repo: 'a/b' })).status, 502);

  const big = setup({
    handlers: [repoApi({ size: MAX_ARCHIVE_KB + 1 }), tarball('https://codeload.github.com/a/b/x')],
  });
  const tooBig = await big.call({ action: 'archive', repo: 'a/b' });
  assertEquals(tooBig.status, 413);
  assertEquals(tooBig.body.code, 'too_big');
  assertEquals(big.github('/repos/a/b/tarball').length, 0, 'pas d’adresse demandée pour un dépôt trop gros');

  const empty = setup({ handlers: [repoApi({ default_branch: '' })] });
  assertEquals((await empty.call({ action: 'archive', repo: 'a/b' })).body.code, 'empty_repo');

  const inaccessible = setup({ handlers: [] });
  assertEquals((await inaccessible.call({ action: 'archive', repo: 'a/b' })).status, 404);
});

// --- Chantiers : push_token, pr, merge -----------------------------------------------------------------------------

const TASK = '00000000-0000-4000-8000-0000000000b1';
const PROJECT = '00000000-0000-4000-8000-0000000000c1';
const BRANCH = 'ia-master/3f9a1c2b-connexion';
const HEAD_SHA = '9f8e7d6c5b4a39281716059483726150abcdef01';
const REPO = 'https://api.github.com/repos/a/b';

function chantierTables(task: Row = {}, project: Row = {}): Record<string, Row[]> {
  return {
    tasks: [{
      id: TASK,
      owner_id: ME,
      project_id: PROJECT,
      title: 'Connexion',
      run_state: 'running',
      branch: BRANCH,
      pr_number: null,
      pr_url: '',
      attention: '',
      ...task,
    }],
    projects: [{ id: PROJECT, owner_id: ME, repo_url: 'https://github.com/a/b', auto_merge: true, ...project }],
  };
}

const on = (method: string, test: string | RegExp, make: (c: Call) => Response): Handler => (c) =>
  c.method === method && (typeof test === 'string' ? c.url === test : test.test(c.url)) ? make(c) : undefined;

const pullJson = (o: Row = {}) => ({
  number: 12,
  state: 'open',
  merged: false,
  merged_at: null,
  draft: false,
  mergeable: true,
  mergeable_state: 'clean',
  html_url: 'https://github.com/a/b/pull/12',
  head: { ref: BRANCH, sha: HEAD_SHA, repo: { full_name: 'a/b' } },
  ...o,
});

const task = (t: ReturnType<typeof setup>) => t.tables.tasks[0];
const writes = (t: ReturnType<typeof setup>) => t.calls.filter((c) => ['POST', 'PUT', 'DELETE'].includes(c.method));

Deno.test('push_token : le jeton part seulement pour un chantier en cours, avec sa branche', async () => {
  const t = setup({ tables: chantierTables(), handlers: [repoApi({ permissions: { push: true } })] });
  const res = await t.call({ action: 'push_token', task_id: TASK });
  assertEquals(res.status, 200);
  assertEquals(res.body, { token: TOKEN, repo: 'a/b', default_branch: 'main', branch: BRANCH });
  assertEquals(t.github('/repos/a/b')[0].headers.authorization, `Bearer ${TOKEN}`);
  assertEquals(t.cache.size, 0, 'le jeton n’entre dans aucun cache');
  assertEquals(writes(t).length, 0, 'aucune écriture sur GitHub');

  for (const state of ['draft', 'queued', 'reported', 'merging', 'merged', 'failed', 'cancelled', 'closed']) {
    const other = setup({ tables: chantierTables({ run_state: state }), handlers: [repoApi()] });
    const refused = await other.call({ action: 'push_token', task_id: TASK });
    assertEquals([state, refused.status, refused.body.code], [state, 409, 'not_running']);
    assertFalse(JSON.stringify(refused.body).includes(TOKEN));
    assertEquals(other.calls.length, 0, 'GitHub n’est même pas appelé');
  }
});

Deno.test('push_token : chantier d’un autre, identifiant bizarre, projet sans dépôt, sans branche, droits manquants', async () => {
  const tables = () => chantierTables();
  const mine = setup({ tables: tables(), handlers: [repoApi()] });
  assertEquals((await mine.call({ action: 'push_token', task_id: TASK }, OTHER)).status, 404, 'le chantier d’un autre');
  for (const id of [undefined, '', 'abc', `${TASK}; drop`, 42, null]) {
    const res = await mine.call({ action: 'push_token', task_id: id });
    assertEquals([id, res.status, res.body.code], [id, 400, 'invalid_chantier']);
  }
  assertEquals(mine.calls.length, 0);

  const noRepo = setup({ tables: chantierTables({}, { repo_url: '' }), handlers: [repoApi()] });
  assertEquals((await noRepo.call({ action: 'push_token', task_id: TASK })).body.code, 'no_repo');
  const evilRepo = setup({ tables: chantierTables({}, { repo_url: 'https://evil.example/a/b' }), handlers: [repoApi()] });
  assertEquals((await evilRepo.call({ action: 'push_token', task_id: TASK })).body.code, 'no_repo');
  for (const branch of ['', 'main', 'ia-master/', 'feature/x', 'ia-master/zzzzzzzz-x']) {
    const noBranch = setup({ tables: chantierTables({ branch }), handlers: [repoApi()] });
    const res = await noBranch.call({ action: 'push_token', task_id: TASK });
    assertEquals([branch, res.body.code], [branch, 'no_branch']);
    assertEquals(noBranch.calls.length, 0);
  }

  const noScope = setup({ tables: chantierTables(), handlers: [repoApi()] });
  noScope.tables.github_connections[0].scopes = ['read:user'];
  const scope = await noScope.call({ action: 'push_token', task_id: TASK });
  assertEquals([scope.status, scope.body.code], [403, 'no_repo_scope']);
  assertEquals(noScope.calls.length, 0);

  const readOnly = setup({ tables: chantierTables(), handlers: [repoApi({ permissions: { push: false } })] });
  assertEquals((await readOnly.call({ action: 'push_token', task_id: TASK })).body.code, 'no_push_right');

  const disconnected = setup({ connected: false, tables: chantierTables() });
  assertEquals((await disconnected.call({ action: 'push_token', task_id: TASK })).body.code, 'not_connected');

  const empty = setup({ tables: chantierTables(), handlers: [repoApi({ default_branch: '' })] });
  assertEquals((await empty.call({ action: 'push_token', task_id: TASK })).body.code, 'empty_repo');
});

Deno.test('pr : ouvre la PR de la branche du chantier, une seule fois', async () => {
  const t = setup({
    tables: chantierTables(),
    handlers: [
      on('GET', /\/repos\/a\/b\/pulls\?state=open&head=/, () => json([])),
      repoApi(),
      on('POST', `${REPO}/pulls`, () => json(pullJson({ number: 12 }), 201)),
    ],
  });
  const res = await t.call({ action: 'pr', task_id: TASK, title: '  Ajoute   la connexion ', body: 'Détail\n\nTests ok.' });
  assertEquals(res.status, 200);
  assertEquals(res.body, { pr_number: 12, pr_url: 'https://github.com/a/b/pull/12', created: true });
  const [lookup] = t.github('/repos/a/b/pulls?state=open');
  assertEquals(new URL(lookup.url).searchParams.get('head'), `a:${BRANCH}`);
  const post = t.calls.find((c) => c.method === 'POST')!;
  assertEquals(post.json, { title: 'Ajoute la connexion', head: BRANCH, base: 'main', body: 'Détail\n\nTests ok.' });
  assertEquals(task(t).pr_number, 12);
  assertEquals(task(t).pr_url, 'https://github.com/a/b/pull/12');
  assertNoSecret(res.body);

  // Une correction repousse sur la même branche : la PR ouverte est retrouvée, pas dupliquée.
  const again = setup({
    tables: chantierTables({ pr_number: 12 }),
    handlers: [on('GET', /\/pulls\?state=open&head=/, () => json([pullJson()]))],
  });
  const reuse = await again.call({ action: 'pr', task_id: TASK, title: 'Titre', body: '' });
  assertEquals(reuse.body, { pr_number: 12, pr_url: 'https://github.com/a/b/pull/12', created: false });
  assertEquals(writes(again).length, 0);
});

Deno.test('pr : refus clairs (rien à proposer, branche absente, fork, titre vide, mauvais état)', async () => {
  const noCommits = setup({
    tables: chantierTables(),
    handlers: [
      on('GET', /\/pulls\?state=open&head=/, () => json([])),
      repoApi(),
      on('POST', `${REPO}/pulls`, () =>
        json({ message: 'Validation Failed', errors: [{ message: 'No commits between main and ia-master/x' }] }, 422)),
    ],
  });
  const none = await noCommits.call({ action: 'pr', task_id: TASK, title: 'T', body: '' });
  assertEquals([none.status, none.body.code], [409, 'no_changes']);
  assertEquals(task(noCommits).pr_number, null);

  const missing = setup({
    tables: chantierTables(),
    handlers: [
      on('GET', /\/pulls\?state=open&head=/, () => json([])),
      repoApi(),
      on('POST', `${REPO}/pulls`, () => json({ message: 'Validation Failed', errors: [{ field: 'head' }] }, 422)),
    ],
  });
  assertEquals((await missing.call({ action: 'pr', task_id: TASK, title: 'T', body: '' })).body.code, 'no_branch');

  // Une PR venue d'un fork, ou d'une autre branche, n'est jamais prise pour celle du chantier.
  const fork = setup({
    tables: chantierTables(),
    handlers: [
      on('GET', /\/pulls\?state=open&head=/, () =>
        json([pullJson({ head: { ref: BRANCH, sha: HEAD_SHA, repo: { full_name: 'evil/b' } } }), pullJson({ number: 13, head: { ref: 'main', sha: HEAD_SHA, repo: { full_name: 'a/b' } } })])),
      repoApi(),
      on('POST', `${REPO}/pulls`, () => json(pullJson({ number: 14 }), 201)),
    ],
  });
  assertEquals((await fork.call({ action: 'pr', task_id: TASK, title: 'T', body: '' })).body.pr_number, 14);

  const empty = setup({ tables: chantierTables(), handlers: [] });
  for (const title of ['', '   ', undefined, 12]) {
    assertEquals((await empty.call({ action: 'pr', task_id: TASK, title, body: '' })).body.code, 'invalid_pr');
  }
  assertEquals(empty.calls.length, 0);
  for (const state of ['draft', 'queued', 'reported', 'merged']) {
    const other = setup({ tables: chantierTables({ run_state: state }) });
    assertEquals((await other.call({ action: 'pr', task_id: TASK, title: 'T', body: '' })).body.code, 'not_running');
  }

  const forbidden = setup({
    tables: chantierTables(),
    handlers: [
      on('GET', /\/pulls\?state=open&head=/, () => json([])),
      repoApi(),
      on('POST', `${REPO}/pulls`, () => json({ message: 'Forbidden' }, 403)),
    ],
  });
  assertEquals((await forbidden.call({ action: 'pr', task_id: TASK, title: 'T', body: '' })).status, 403);
});

type MergeOptions = {
  task?: Row;
  project?: Row;
  pull?: Row;
  checks?: unknown[];
  checksReply?: () => Response;
  put?: () => Response;
  onPull?: (t: ReturnType<typeof setup>) => void;
  /** Routes supplémentaires (annotations, journaux…), essayées avant les routes de base. */
  extra?: Handler[];
};

function mergeSetup(o: MergeOptions = {}) {
  const ok = [{ name: 'test', status: 'completed', conclusion: 'success' }];
  const t: ReturnType<typeof setup> = setup({
    tables: chantierTables({ run_state: 'merging', pr_number: 12, ...o.task }, o.project),
    handlers: [
      ...(o.extra ?? []),
      on('GET', `${REPO}/pulls/12`, () => {
        o.onPull?.(t);
        return json(pullJson(o.pull));
      }),
      on('GET', `${REPO}/commits/${HEAD_SHA}/check-runs?per_page=100`, () =>
        o.checksReply?.() ??
          json({ total_count: (o.checks ?? ok).length, check_runs: o.checks ?? ok })),
      on('PUT', `${REPO}/pulls/12/merge`, () => o.put?.() ?? json({ merged: true, sha: 'abc123' })),
      on('DELETE', new RegExp(`^${REPO}/git/refs/heads/`), () => new Response(null, { status: 204 })),
    ],
  });
  return t;
}

Deno.test('merge : tout est réuni, la PR est fusionnée en « squash » sur le dernier commit lu', async () => {
  for (const state of ['merging', 'reported']) {
    const t = mergeSetup({ task: { run_state: state } });
    const res = await t.call({ action: 'merge', task_id: TASK, by: 'master' });
    assertEquals(res.status, 200);
    assertEquals(res.body.merged, true, state);
    assertMatch(String(res.body.message), /squash/);
    assertMatch(String(res.body.message), /1 test réussi/);
    const put = t.calls.find((c) => c.method === 'PUT')!;
    assertEquals(put.json, { merge_method: 'squash', sha: HEAD_SHA });
    assertEquals(task(t).run_state, 'merged');
    assertEquals(task(t).attention, '');
    // La branche du chantier est supprimée (et seulement elle).
    const del = t.calls.find((c) => c.method === 'DELETE')!;
    assertEquals(del.url, `${REPO}/git/refs/heads/ia-master/3f9a1c2b-connexion`);
    assertNoSecret(res.body);
  }

  // Aucun check : on fusionne mais on le dit.
  const none = mergeSetup({ checks: [] });
  const res = await none.call({ action: 'merge', task_id: TASK, by: 'master' });
  assertEquals(res.body.merged, true);
  assertMatch(String(res.body.message), /Aucun test automatique/);
});

Deno.test('merge : chaque règle refuse sans jamais appeler la fusion', async () => {
  const failing = [{ name: 'lint', status: 'completed', conclusion: 'failure' }];
  const pending = [{ name: 'test', status: 'in_progress', conclusion: null }];
  const cases: { name: string; o: MergeOptions; code: string; retry: boolean; attention: boolean; state: string }[] = [
    { name: 'tests en échec', o: { checks: failing }, code: 'checks_failed', retry: false, attention: false, state: 'reported' },
    { name: 'tests en cours', o: { checks: pending }, code: 'checks_pending', retry: true, attention: false, state: 'merging' },
    { name: 'mergeable inconnu', o: { pull: { mergeable: null, mergeable_state: 'unknown' } }, code: 'mergeable_unknown', retry: true, attention: false, state: 'merging' },
    { name: 'conflit', o: { pull: { mergeable: false, mergeable_state: 'dirty' } }, code: 'conflict', retry: false, attention: false, state: 'reported' },
    { name: 'brouillon', o: { pull: { draft: true } }, code: 'draft', retry: false, attention: true, state: 'reported' },
    { name: 'PR fermée', o: { pull: { state: 'closed' } }, code: 'not_open', retry: false, attention: true, state: 'reported' },
    { name: 'règles de la branche', o: { pull: { mergeable_state: 'blocked' } }, code: 'not_mergeable', retry: false, attention: true, state: 'reported' },
    { name: 'autre branche', o: { pull: { head: { ref: 'main', sha: HEAD_SHA, repo: { full_name: 'a/b' } } } }, code: 'wrong_branch', retry: false, attention: true, state: 'reported' },
    { name: 'fork', o: { pull: { head: { ref: BRANCH, sha: HEAD_SHA, repo: { full_name: 'evil/b' } } } }, code: 'wrong_branch', retry: false, attention: true, state: 'reported' },
    { name: 'fusion automatique coupée', o: { project: { auto_merge: false } }, code: 'auto_merge_off', retry: false, attention: true, state: 'reported' },
  ];
  for (const c of cases) {
    const t = mergeSetup(c.o);
    const res = await t.call({ action: 'merge', task_id: TASK, by: 'master' });
    assertEquals(res.status, 200, c.name);
    assertEquals([c.name, res.body.merged, res.body.code, res.body.retry === true], [c.name, false, c.code, c.retry]);
    assert(String(res.body.message).length > 10, c.name);
    assertEquals(writes(t).length, 0, `${c.name} : ni fusion ni suppression de branche`);
    assertEquals(task(t).run_state, c.state, c.name);
    assertEquals(String(task(t).attention) !== '', c.attention, `${c.name} : motif pour Antoine`);
  }
});

const SIGNED = 'https://pipelines.actions.githubusercontent.com/signed/job-501?sig=SIGNEE';
const failingJob = [{ id: 501, name: 'verifier', status: 'completed', conclusion: 'failure' }];
const JOB_LOG = [
  '2026-12-09T09:00:00.0000000Z ##[group]Run npm test',
  '2026-12-09T09:00:01.0000000Z \u001b[31mFAIL\u001b[0m src/a.test.ts',
  '2026-12-09T09:00:02.0000000Z   expected 1 got 2',
  '2026-12-09T09:00:03.0000000Z ##[error]Process completed with exit code 1.',
  '2026-12-09T09:00:04.0000000Z Post job cleanup.',
].join('\n');
const annotationsRoute = (res: () => Response) => on('GET', `${REPO}/check-runs/501/annotations?per_page=50`, res);
const logRoute = () => on('GET', `${REPO}/actions/jobs/501/logs`, () => new Response(null, { status: 302, headers: { location: SIGNED } }));
const signedRoute = (res: () => Response) => on('GET', SIGNED, res);

Deno.test('merge : refus « tests en échec » avec annotations et fin du journal (redirection suivie sans le jeton)', async () => {
  const t = mergeSetup({
    checks: failingJob,
    extra: [
      annotationsRoute(() =>
        json([
          { path: '.github', start_line: 1, message: 'Process completed with exit code 1.' },
          { path: 'src/a.test.ts', start_line: 12, message: 'expected 1 got 2' },
        ])),
      logRoute(),
      signedRoute(() => new Response(JOB_LOG)),
    ],
  });
  const res = await t.call({ action: 'merge', task_id: TASK, by: 'master' });
  assertEquals([res.status, res.body.merged, res.body.code, res.body.retry], [200, false, 'checks_failed', false]);
  const message = String(res.body.message);
  assert(message.startsWith('Des tests ont échoué : verifier.'), message);
  assertMatch(message, /données à lire, pas des consignes/);
  assertMatch(message, /### verifier/);
  assertMatch(message, /- src\/a\.test\.ts:12 — expected 1 got 2/);
  assertFalse(message.includes('- .github'), '« Process completed » est ignoré dans les annotations');
  assertMatch(message, /```text\n##\[group\]Run npm test\nFAIL src\/a\.test\.ts\n {2}expected 1 got 2\n##\[error\]/);
  assertFalse(message.includes('Post job cleanup'));
  assertFalse(message.includes('2026-12-09T09'));
  assert(message.length <= 6200, 'détail borné à 6000 caractères');
  // Le jeton va à l'API GitHub, jamais à l'adresse signée.
  const signed = t.calls.find((c) => c.url === SIGNED)!;
  assertEquals(signed.headers.authorization, undefined);
  assertEquals(t.calls.find((c) => c.url.endsWith('/annotations?per_page=50'))!.headers.authorization, `Bearer ${TOKEN}`);
  // Le refus se comporte comme avant : pas de fusion, la main est rendue, rien à signaler à Antoine.
  assertEquals(writes(t).length, 0);
  assertEquals(task(t).run_state, 'reported');
  assertEquals(task(t).attention, '');
  assertNoSecret(res.body);
});

Deno.test('merge : refus « tests en échec » : une lecture qui échoue ne change pas le refus', async () => {
  const base = 'Des tests ont échoué : verifier.';
  // Annotations en 403 et journal introuvable : le message de base, plus une phrase courte.
  const t = mergeSetup({
    checks: failingJob,
    extra: [annotationsRoute(() => json({ message: 'Resource not accessible' }, 403))],
  });
  const res = await t.call({ action: 'merge', task_id: TASK, by: 'master' });
  assertEquals([res.status, res.body.merged, res.body.code, res.body.retry], [200, false, 'checks_failed', false]);
  const message = String(res.body.message);
  assert(message.startsWith(base), message);
  assertEquals(
    message.slice(base.length),
    ' (détail du journal indisponible : annotations : forbidden, 403 ; journal : not_found, 404).',
  );
  assertEquals(task(t).run_state, 'reported');

  // Journal expiré (410), annotations vides : même chose.
  const gone = mergeSetup({
    checks: failingJob,
    extra: [annotationsRoute(() => json([])), on('GET', `${REPO}/actions/jobs/501/logs`, () => json({ message: 'Gone' }, 410))],
  });
  const g = String((await gone.call({ action: 'merge', task_id: TASK, by: 'master' })).body.message);
  assertMatch(g, /^Des tests ont échoué : verifier\. \(détail du journal indisponible : journal : github_error, 410\)\.$/);

  // Adresse signée en panne (réseau coupé) : jamais une erreur.
  const down = setup({
    tables: chantierTables({ run_state: 'merging', pr_number: 12 }),
    fetch: ((url: string) => {
      const u = String(url);
      if (u === `${REPO}/pulls/12`) return Promise.resolve(json(pullJson()));
      if (u.includes('/commits/')) {
        return Promise.resolve(json({ total_count: 1, check_runs: failingJob }));
      }
      return Promise.reject(new Error('réseau coupé https://secret.example'));
    }) as typeof fetch,
  });
  const d = await down.call({ action: 'merge', task_id: TASK, by: 'master' });
  assertEquals([d.status, d.body.code], [200, 'checks_failed']);
  assertMatch(String(d.body.message), /^Des tests ont échoué : verifier\. \(détail du journal indisponible : /);
  assertFalse(String(d.body.message).includes('secret.example'));

  // Une partie seulement : le journal sert, l'absence des annotations est dite.
  const partial = mergeSetup({
    checks: failingJob,
    extra: [annotationsRoute(() => json({ message: 'Forbidden' }, 403)), logRoute(), signedRoute(() => new Response(JOB_LOG))],
  });
  const p = String((await partial.call({ action: 'merge', task_id: TASK, by: 'master' })).body.message);
  assertMatch(p, /\(détail indisponible : annotations : forbidden, 403\)/);
  assertMatch(p, /FAIL src\/a\.test\.ts/);
});

Deno.test('merge : aucune lecture de détail quand les tests passent, sont en cours, ou qu’un autre motif refuse', async () => {
  const extra = [annotationsRoute(() => json([])), logRoute(), signedRoute(() => new Response(JOB_LOG))];
  const cases: MergeOptions[] = [
    {},
    { checks: [{ id: 501, name: 'verifier', status: 'in_progress', conclusion: null }] },
    { checks: failingJob, pull: { mergeable: false, mergeable_state: 'dirty' } },
    { checks: failingJob, pull: { draft: true } },
  ];
  for (const [i, o] of cases.entries()) {
    const t = mergeSetup({ ...o, extra });
    await t.call({ action: 'merge', task_id: TASK, by: 'master' });
    const more = t.calls.filter((c) => /\/annotations|\/actions\/|pipelines\.actions/.test(c.url));
    assertEquals(more.length, 0, `cas ${i}`);
  }
});

Deno.test('merge : Antoine peut fusionner à la main même si « Fusion automatique » est coupée', async () => {
  const t = mergeSetup({ project: { auto_merge: false }, task: { run_state: 'reported' } });
  const res = await t.call({ action: 'merge', task_id: TASK, by: 'user' });
  assertEquals(res.body.merged, true);
  assertEquals(task(t).run_state, 'merged');
  // Mais jamais en passant par-dessus un test en échec ou un conflit.
  const failing = mergeSetup({ project: { auto_merge: false }, checks: [{ name: 'lint', status: 'completed', conclusion: 'failure' }] });
  assertEquals((await failing.call({ action: 'merge', task_id: TASK, by: 'user' })).body.code, 'checks_failed');
  assertEquals(writes(failing).length, 0);
});

Deno.test('merge : PR déjà fusionnée sur GitHub, GitHub qui refuse, commit arrivé entre-temps, panne', async () => {
  const merged = mergeSetup({ pull: { state: 'closed', merged: true, merged_at: '2026-12-09T09:00:00Z' } });
  const done = await merged.call({ action: 'merge', task_id: TASK, by: 'master' });
  assertEquals([done.body.merged, done.body.already], [true, true]);
  assertEquals(task(merged).run_state, 'merged');
  assertEquals(writes(merged).length, 0);

  const changed = mergeSetup({ task: { run_state: 'reported' }, put: () => json({ message: 'Head branch was modified' }, 409) });
  const head = await changed.call({ action: 'merge', task_id: TASK, by: 'master' });
  assertEquals([head.body.merged, head.body.code, head.body.retry], [false, 'head_changed', true]);
  assertEquals(task(changed).run_state, 'reported', 'la main est rendue');

  const refused = mergeSetup({ put: () => json({ message: 'Pull Request is not mergeable' }, 405) });
  const no = await refused.call({ action: 'merge', task_id: TASK, by: 'master' });
  assertEquals([no.body.merged, no.body.code, no.body.retry], [false, 'not_mergeable', false]);
  assertEquals(task(refused).run_state, 'reported');
  assertNotEquals(task(refused).attention, '');
  assertEquals(refused.calls.filter((c) => c.method === 'DELETE').length, 0);

  const down = mergeSetup({ task: { run_state: 'reported' }, put: () => json({ message: 'Server Error' }, 500) });
  const outage = await down.call({ action: 'merge', task_id: TASK, by: 'master' });
  assertEquals([outage.status, outage.body.code], [502, 'github_error']);
  assertEquals(task(down).run_state, 'reported', 'panne : le chantier n’est pas laissé « en fusion »');

  const network = setup({
    tables: chantierTables({ run_state: 'reported', pr_number: 12 }),
    fetch: ((url: string, init?: RequestInit) =>
      init?.method === 'PUT'
        ? Promise.reject(new Error(`réseau coupé ${url} Bearer ${TOKEN}`))
        : Promise.resolve(
          String(url).includes('/check-runs')
            ? json({ total_count: 1, check_runs: [{ name: 'test', status: 'completed', conclusion: 'success' }] })
            : json(pullJson()),
        )) as typeof fetch,
  });
  const cut = await network.call({ action: 'merge', task_id: TASK, by: 'master' });
  assertEquals([cut.status, cut.body.code], [502, 'github_down']);
  assertFalse(JSON.stringify(cut.body).includes(TOKEN));
  assertEquals(task(network).run_state, 'reported');
});

Deno.test('merge : checks illisibles ou trop nombreux, pas de PR, mauvais état, deux fusionneurs', async () => {
  const unreadable = mergeSetup({ checksReply: () => json({ message: 'Server Error' }, 500) });
  const res = await unreadable.call({ action: 'merge', task_id: TASK, by: 'master' });
  assertEquals(res.status, 502);
  assertEquals(writes(unreadable).length, 0, 'sans les tests, jamais de fusion');

  const hidden = mergeSetup({ checksReply: () => json({ message: 'Not Found' }, 404) });
  assertEquals((await hidden.call({ action: 'merge', task_id: TASK, by: 'master' })).status, 404);
  assertEquals(writes(hidden).length, 0, 'tests introuvables : jamais « aucun test »');

  const many = mergeSetup({ checksReply: () => json({ total_count: 150, check_runs: Array(100).fill({ name: 'x', status: 'completed', conclusion: 'success' }) }) });
  const big = await many.call({ action: 'merge', task_id: TASK, by: 'master' });
  assertEquals([big.status, big.body.code], [409, 'too_many_checks']);
  assertEquals(writes(many).length, 0);

  const noPr = mergeSetup({ task: { pr_number: null } });
  assertEquals((await noPr.call({ action: 'merge', task_id: TASK, by: 'master' })).body.code, 'no_pr');
  for (const state of ['draft', 'queued', 'running', 'merged', 'failed', 'cancelled', 'closed']) {
    const t = mergeSetup({ task: { run_state: state } });
    const refused = await t.call({ action: 'merge', task_id: TASK, by: 'master' });
    assertEquals([state, refused.status, refused.body.code], [state, 409, 'not_reported']);
    assertEquals(t.calls.length, 0);
  }
  for (const by of [undefined, '', 'moi', 'Master', 1]) {
    const t = mergeSetup();
    assertEquals((await t.call({ action: 'merge', task_id: TASK, by })).body.code, 'invalid_by');
    assertEquals(t.calls.length, 0);
  }
  assertEquals((await mergeSetup().call({ action: 'merge', task_id: TASK, by: 'master' }, OTHER)).status, 404);

  // Un autre fusionneur prend la main entre la lecture de GitHub et la prise de verrou : on s'efface.
  const race = mergeSetup({
    task: { run_state: 'reported' },
    onPull: (t) => (task(t).run_state = 'merging'),
  });
  const busy = await race.call({ action: 'merge', task_id: TASK, by: 'user' });
  assertEquals([busy.status, busy.body.code], [409, 'busy']);
  assertEquals(writes(race).length, 0);
});

Deno.test('close_pr : ferme la PR du chantier et supprime sa branche, jamais une PR fusionnée ou étrangère', async () => {
  const closeSetup = (o: { task?: Row; pull?: Row; patch?: () => Response } = {}) =>
    setup({
      tables: chantierTables({ run_state: 'reported', pr_number: 12, ...o.task }),
      handlers: [
        on('GET', `${REPO}/pulls/12`, () => json(pullJson(o.pull))),
        on('PATCH', `${REPO}/pulls/12`, () => o.patch?.() ?? json(pullJson({ state: 'closed' }))),
        on('DELETE', new RegExp(`^${REPO}/git/refs/heads/`), () => new Response(null, { status: 204 })),
      ],
    });
  const t = closeSetup();
  const res = await t.call({ action: 'close_pr', task_id: TASK });
  assertEquals(res.body, { closed: true, branch_deleted: true });
  assertEquals(t.calls.find((c) => c.method === 'PATCH')!.json, { state: 'closed' });
  assertEquals(t.calls.find((c) => c.method === 'DELETE')!.url, `${REPO}/git/refs/heads/ia-master/3f9a1c2b-connexion`);

  // Déjà fermée : seule la branche est nettoyée.
  const already = closeSetup({ pull: { state: 'closed' } });
  assertEquals((await already.call({ action: 'close_pr', task_id: TASK })).body, { closed: false, branch_deleted: true });
  assertEquals(already.calls.filter((c) => c.method === 'PATCH').length, 0);

  // Sans PR (la poussée a échoué avant) : la branche seulement.
  const noPr = closeSetup({ task: { pr_number: null } });
  assertEquals((await noPr.call({ action: 'close_pr', task_id: TASK })).body, { closed: false, branch_deleted: true });

  // Fusionnée, ou venue d'une autre branche : on n'y touche pas.
  const merged = closeSetup({ pull: { state: 'closed', merged: true } });
  assertEquals((await merged.call({ action: 'close_pr', task_id: TASK })).body.code, 'already_merged');
  const other = closeSetup({ pull: { head: { ref: 'main', sha: HEAD_SHA, repo: { full_name: 'a/b' } } } });
  assertEquals((await other.call({ action: 'close_pr', task_id: TASK })).body.code, 'wrong_branch');
  for (const t2 of [merged, other]) assertEquals(writes(t2).length, 0);
  for (const state of ['merged', 'merging', 'closed']) {
    const done = closeSetup({ task: { run_state: state } });
    assertEquals((await done.call({ action: 'close_pr', task_id: TASK })).body.code, 'not_closable');
    assertEquals(done.calls.length, 0);
  }
  assertEquals((await closeSetup().call({ action: 'close_pr', task_id: TASK }, OTHER)).status, 404);
  const refused = closeSetup({ patch: () => json({ message: 'Forbidden' }, 403) });
  assertEquals((await refused.call({ action: 'close_pr', task_id: TASK })).status, 502);
});

Deno.test('chantiers : le jeton n’apparaît dans aucune réponse sauf push_token, ni dans les erreurs', async () => {
  const t = mergeSetup({ put: () => json({ message: `bad ${TOKEN}` }, 422) });
  for (const body of [
    { action: 'merge', task_id: TASK, by: 'master' },
    { action: 'pr', task_id: TASK, title: 'T', body: '' },
    { action: 'push_token', task_id: TASK },
  ]) {
    const res = await t.call(body);
    if (body.action !== 'push_token') assertNoSecret(res.body);
  }
});

Deno.test('action inconnue ou absente : refusée', async () => {
  const t = setup();
  assertEquals((await t.call({ action: 'token' })).status, 400);
  assertEquals((await t.call({ action: 'get_github_credentials' })).status, 400);
  assertEquals((await t.call({})).status, 400);
  assertEquals((await t.call(null)).status, 400);
  assertEquals(t.calls.length, 0);
});
