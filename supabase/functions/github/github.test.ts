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

type Call = { url: string; method: string; headers: Record<string, string>; form: Record<string, string> | null };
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
      tables.github_connections.push({
        owner_id: a.p_owner,
        login: a.p_login,
        avatar_url: a.p_avatar,
        scopes: a.p_scopes,
        expires_at: a.p_expires_at,
      });
      return null;
    },
    update_github_token: (a: Row) => {
      rpcLog.push('update_github_token');
      const c = creds.get(a.p_owner as string);
      if (!c) return false;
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
  const deps = { db: db as never, fetch: options.fetch ?? fetcher, now: () => now, cache };
  return {
    tables,
    creds,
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
  });
  assertNoSecret(res.body);
  const [call] = t.calls;
  assertEquals(call.method, 'POST');
  assertEquals(call.form, { client_id: 'Ov23livT6cTarMGCxsKH', scope: 'repo read:user' });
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
    assertEquals(t.tables.github_device_flows.length, 0, error);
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
  });
  assertNoSecret(ok.body);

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

Deno.test('action inconnue ou absente : refusée', async () => {
  const t = setup();
  assertEquals((await t.call({ action: 'token' })).status, 400);
  assertEquals((await t.call({ action: 'get_github_credentials' })).status, 400);
  assertEquals((await t.call({})).status, 400);
  assertEquals((await t.call(null)).status, 400);
  assertEquals(t.calls.length, 0);
});
