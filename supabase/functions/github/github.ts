// Fonction « github » : connexion à GitHub (Device Flow, sans aucun secret) et lecture des dépôts d'Antoine.
//
// Pourquoi une fonction : github.com/login/* n'a pas de CORS (le navigateur ne peut pas l'appeler), et le jeton ne doit
// jamais quitter le serveur. Il est rangé dans Vault (save_github_connection) et seule cette fonction (service_role)
// le relit, pour parler à GitHub à la place d'Antoine. Ni l'app ni le moteur ne le reçoivent jamais :
//   - start / poll / status / disconnect : connexion ;
//   - repos / activity / ci : lecture des dépôts (jamais d'écriture sur GitHub) ;
//   - archive : adresse TEMPORAIRE (5 minutes, un seul dépôt) d'une copie du code, pour le moteur ;
//   - push_token / pr / merge / close_pr : le travail des chantiers (Master). push_token remet le jeton au moteur, pour un seul
//     `git push` de la branche d'un chantier en cours ; pr ouvre la PR ; merge la fusionne après les vérifications
//     (PR ouverte, sans conflit, tests réussis, « Fusion automatique » activée) faites ICI, jamais sur la foi du Master.
// La logique pure (lecture des réponses de GitHub, résumé de la CI) est dans packages/core.
import {
  buildActivity,
  annotationsFromApi,
  type CheckRun,
  checkRunFromApi,
  type CiSummary,
  type Database,
  decideMerge,
  type FailedCheckDetail,
  failedCheckRuns,
  formatFailedChecks,
  GITHUB_API_VERSION,
  GITHUB_CLIENT_ID,
  GITHUB_CONNECTION_COLUMNS,
  GITHUB_DEVICE_PAGE,
  GITHUB_SCOPE,
  GITHUB_USER_AGENT,
  type GithubRepo,
  isChantierBranch,
  jobLogTail,
  type MergeFacts,
  parseRepoFullName,
  parseRepoUrl,
  repoFromApi,
  repoFullName,
  type RepoRef,
  type RunState,
  sortByPush,
  summarizeChecks,
} from '@ia-master/core';
import type { SupabaseClient } from '@supabase/supabase-js';

type Db = SupabaseClient<Database>;

export type GithubDeps = {
  /** Client service_role : seul à pouvoir lire le jeton et les demandes de connexion en cours. */
  db: Db;
  fetch: typeof fetch;
  now?: () => number;
  /** Cache court en mémoire (une instance de la fonction) : il ne contient que des réponses de GitHub, par utilisateur. */
  cache?: Map<string, { at: number; value: unknown }>;
  /** Attente entre deux relectures du jeton (remplaçable dans les tests). */
  sleep?: (ms: number) => Promise<void>;
  /** Interne : jeton que GitHub vient de refuser (401) alors qu'il semblait valable ; force un rafraîchissement. */
  rejectedToken?: string;
};

export type GithubRequest = { userId: string; body: unknown };
export type GithubResponse = { status: number; body: Record<string, unknown> };

/** Erreur prévue : elle part telle quelle vers l'app, avec un code lisible par le programme et un message en français. */
class GhError extends Error {
  /** Jeton refusé par un appel à l'API (401) : sert à retenter une fois après un rafraîchissement. Jamais envoyé ni journalisé. */
  rejected?: string;
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const CACHE_MS = 60_000;
const CACHE_MAX = 300;
const API = 'https://api.github.com';
const OAUTH = 'https://github.com/login';
/** Au-delà (en Ko, taille du dépôt selon GitHub), on ne propose pas l'archive : trop lourd pour le serveur. */
export const MAX_ARCHIVE_KB = 400_000;
const MAX_CI_REPOS = 8;

function fail(error: { message: string } | null): asserts error is null {
  if (error) throw new Error(error.message);
}

function rejectedBy(token: string): GhError {
  const e = new GhError(401, 'reconnect', 'GitHub a refusé la connexion : reconnecte GitHub dans Réglages.');
  e.rejected = token;
  return e;
}

const clock = (deps: GithubDeps) => (deps.now ?? Date.now)();

// ---------------------------------------------------------------------------
// Appels à GitHub
// ---------------------------------------------------------------------------

function apiHeaders(token: string): Record<string, string> {
  return {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': GITHUB_API_VERSION,
    'User-Agent': GITHUB_USER_AGENT,
    Authorization: `Bearer ${token}`,
  };
}

async function send(deps: GithubDeps, url: string, init: RequestInit): Promise<Response> {
  try {
    return await deps.fetch(url, { ...init, signal: AbortSignal.timeout(12_000) });
  } catch {
    // Le message de l'erreur réseau peut contenir l'adresse demandée : on n'en garde rien.
    throw new GhError(502, 'github_down', 'GitHub ne répond pas pour le moment. Réessaie dans un instant.');
  }
}

/** Réponse de l'API GitHub, ou erreur claire. */
async function api(
  deps: GithubDeps,
  token: string,
  path: string,
  init: { redirect?: RequestRedirect } = {},
): Promise<Response> {
  const res = await send(deps, `${API}${path}`, { headers: apiHeaders(token), redirect: init.redirect ?? 'follow' });
  if (res.ok || (init.redirect === 'manual' && res.status >= 300 && res.status < 400)) return res;
  await res.body?.cancel();
  if (res.status === 401) throw rejectedBy(token);
  if (res.status === 429 || (res.status === 403 && res.headers.get('x-ratelimit-remaining') === '0')) {
    throw new GhError(429, 'rate_limited', 'GitHub limite le nombre de demandes. Réessaie dans quelques minutes.');
  }
  if (res.status === 403) {
    throw new GhError(
      403,
      'forbidden',
      'GitHub refuse l’accès à ce dépôt (droits manquants, ou organisation qui n’a pas autorisé IA Master).',
    );
  }
  if (res.status === 404) {
    throw new GhError(404, 'not_found', 'Dépôt introuvable, ou pas accessible avec ta connexion GitHub.');
  }
  throw new GhError(502, 'github_error', `GitHub a répondu une erreur (${res.status}). Réessaie plus tard.`);
}

async function apiJson(deps: GithubDeps, token: string, path: string): Promise<unknown> {
  const res = await api(deps, token, path);
  return res.json().catch(() => {
    throw new GhError(502, 'github_error', 'Réponse illisible de GitHub. Réessaie plus tard.');
  });
}

/** POST de formulaire vers github.com/login/* (jamais de secret : seulement l'identifiant public de l'app). */
async function oauthPost(deps: GithubDeps, path: string, form: Record<string, string>): Promise<Record<string, unknown>> {
  const res = await send(deps, `${OAUTH}${path}`, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/x-www-form-urlencoded',
      'User-Agent': GITHUB_USER_AGENT,
    },
    body: new URLSearchParams(form),
  });
  const json = await res.json().catch(() => null);
  if (typeof json !== 'object' || json === null || Array.isArray(json)) {
    throw new GhError(502, 'github_error', 'Réponse illisible de GitHub. Réessaie plus tard.');
  }
  return json as Record<string, unknown>;
}

const str = (v: unknown, max = 500): string => (typeof v === 'string' ? v.slice(0, max) : '');
const int = (v: unknown, min: number, max: number, fallback: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, Math.round(v))) : fallback;

// ---------------------------------------------------------------------------
// Cache court
// ---------------------------------------------------------------------------

async function cached<T>(deps: GithubDeps, key: string, load: () => Promise<T>): Promise<T> {
  const cache = deps.cache;
  const now = clock(deps);
  const hit = cache?.get(key);
  if (hit && now - hit.at < CACHE_MS) return hit.value as T;
  const value = await load();
  if (cache) {
    if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value as string);
    cache.set(key, { at: now, value });
  }
  return value;
}

/** Oublie le cache d'un utilisateur (connexion ou déconnexion). */
function forget(deps: GithubDeps, userId: string): void {
  for (const key of [...(deps.cache?.keys() ?? [])]) if (key.startsWith(`${userId}:`)) deps.cache!.delete(key);
}

// ---------------------------------------------------------------------------
// Jeton (Vault) : il reste dans cette fonction
// ---------------------------------------------------------------------------

type Credentials = { token: string; refresh_token: string | null; expires_at: string | null };

async function readCredentials(deps: GithubDeps, userId: string): Promise<Credentials | null> {
  const { data, error } = await deps.db.rpc('get_github_credentials', { p_owner: userId });
  fail(error);
  return data?.[0] ?? null;
}

const notConnected = () =>
  new GhError(409, 'not_connected', 'GitHub n’est pas connecté. Connecte-le dans Réglages.');
const reconnect = () =>
  new GhError(401, 'reconnect', 'La connexion à GitHub a expiré : reconnecte GitHub dans Réglages.');

/** On rafraîchit un peu AVANT l'expiration, pour qu'un chantier ne tombe pas pile dessus. */
const REFRESH_MARGIN_MS = 10 * 60_000;
/** Durée du verrou de rafraîchissement (il expire seul si l'appel est interrompu). */
const REFRESH_LOCK_S = 15;
/** Attente d'un rafraîchissement fait par un autre appel : 10 relectures espacées de 500 ms (~5 s). */
const REFRESH_WAITS = 10;
const REFRESH_WAIT_MS = 500;
/** Réponses de GitHub qui sont une panne passagère, pas un jeton de rafraîchissement mort. */
const TRANSIENT_OAUTH_ERRORS = new Set(['temporarily_unavailable', 'server_error']);

/** Date d'expiration proche ou dépassée (jeton sans date : il n'expire pas). */
const nearExpiry = (c: Credentials, now: number) =>
  c.expires_at !== null && Date.parse(c.expires_at) - REFRESH_MARGIN_MS <= now;

/** Journal sans secret : seulement le code d'erreur de GitHub et sa description, jamais un jeton. */
function logRefreshFailure(json: Record<string, unknown>): void {
  const clean = (v: unknown, max: number) => str(v, max).replace(/[^\p{L}\p{N} .,:;'’()_/-]/gu, '?');
  console.error(
    `[github] rafraîchissement du jeton refusé : error=${clean(json.error, 60) || '(aucun)'} ` +
      `description=${clean(json.error_description, 200) || '(aucune)'}`,
  );
}

/**
 * Jeton valide de l'utilisateur. Rafraîchi (grant_type=refresh_token avec le seul client_id : la doc GitHub n'exige pas
 * de client_secret pour un jeton obtenu par Device Flow) quand il expire dans moins de 10 minutes, ou quand GitHub vient
 * de le refuser (deps.rejectedToken). Le jeton de rafraîchissement ne sert qu'une fois : un seul appel à la fois
 * rafraîchit (verrou en base, claim_github_refresh), les autres attendent puis relisent le jeton neuf.
 */
async function accessToken(deps: GithubDeps, userId: string): Promise<string> {
  const rejected = deps.rejectedToken;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const usable = (c: Credentials) => c.token !== rejected && !nearExpiry(c, clock(deps));
  const read = async (): Promise<Credentials> => {
    const cred = await readCredentials(deps, userId);
    if (!cred) throw notConnected();
    return cred;
  };

  let cred = await read();
  for (let waited = 0;; waited++) {
    if (usable(cred)) return cred.token;
    if (!cred.refresh_token) throw reconnect();
    const claim = await deps.db.rpc('claim_github_refresh', { p_owner: userId, p_hold_s: REFRESH_LOCK_S });
    fail(claim.error);
    if (claim.data === true) return await refreshLocked(deps, userId, usable);
    // Un autre appel rafraîchit : on attend son résultat au lieu de brûler le même jeton de rafraîchissement.
    if (waited >= REFRESH_WAITS) {
      throw new GhError(503, 'refresh_busy', 'La connexion à GitHub se renouvelle déjà. Réessaie dans un instant.');
    }
    await sleep(REFRESH_WAIT_MS);
    cred = await read();
  }
}

/** Rafraîchissement proprement dit, verrou pris : il est toujours rendu (update_github_token le lève aussi). */
async function refreshLocked(deps: GithubDeps, userId: string, usable: (c: Credentials) => boolean): Promise<string> {
  const release = async () => {
    await deps.db.rpc('release_github_refresh', { p_owner: userId });
  };
  try {
    // Relecture APRÈS la prise du verrou : un autre appel a pu finir juste avant.
    const cred = await readCredentials(deps, userId);
    if (!cred) throw notConnected();
    if (usable(cred)) {
      await release();
      return cred.token;
    }
    if (!cred.refresh_token) throw reconnect();

    const json = await oauthPost(deps, '/oauth/access_token', {
      client_id: GITHUB_CLIENT_ID,
      grant_type: 'refresh_token',
      refresh_token: cred.refresh_token,
    });
    const token = str(json.access_token, 500);
    if (!token) {
      logRefreshFailure(json);
      const code = str(json.error, 60);
      if (!code || TRANSIENT_OAUTH_ERRORS.has(code)) {
        throw new GhError(502, 'github_error', 'GitHub n’a pas renouvelé la connexion. Réessaie dans un instant.');
      }
      throw reconnect();
    }
    // Un jeton qui expirait continue d'expirer (8 h par défaut) si GitHub ne donne pas expires_in.
    const expiresIn = typeof json.expires_in === 'number' && json.expires_in > 0
      ? json.expires_in
      : cred.expires_at !== null
      ? 28_800
      : 0;
    const { error } = await deps.db.rpc('update_github_token', {
      p_owner: userId,
      p_token: token,
      // Pas de nouveau jeton de rafraîchissement dans la réponse : on garde l'ancien, jamais null.
      p_refresh: str(json.refresh_token, 500) || cred.refresh_token,
      p_expires_at: expiresIn > 0 ? new Date(clock(deps) + expiresIn * 1000).toISOString() : null,
    });
    fail(error);
    forget(deps, userId);
    return token;
  } catch (e) {
    await release().catch(() => undefined);
    throw e;
  }
}

// ---------------------------------------------------------------------------
// Connexion : start, poll, status, disconnect
// ---------------------------------------------------------------------------

async function readConnection(deps: GithubDeps, userId: string) {
  const { data, error } = await deps.db
    .from('github_connections')
    .select(GITHUB_CONNECTION_COLUMNS)
    .eq('owner_id', userId)
    .limit(1);
  fail(error);
  return data?.[0] ?? null;
}

async function start(deps: GithubDeps, userId: string): Promise<GithubResponse> {
  const json = await oauthPost(deps, '/device/code', { client_id: GITHUB_CLIENT_ID, scope: GITHUB_SCOPE });
  if (json.error === 'device_flow_disabled') {
    throw new GhError(
      400,
      'device_flow_disabled',
      'La connexion par code n’est pas activée sur l’application GitHub « IA Master » (Device Flow à cocher dans ses paramètres).',
    );
  }
  const deviceCode = str(json.device_code, 200);
  const userCode = str(json.user_code, 40);
  if (json.error || deviceCode.length < 8 || !/^[A-Za-z0-9-]{4,20}$/.test(userCode)) {
    throw new GhError(502, 'github_error', 'GitHub n’a pas donné de code de connexion. Réessaie dans un instant.');
  }
  const interval = int(json.interval, 1, 60, 5);
  const expiresIn = int(json.expires_in, 60, 1800, 900);
  const now = clock(deps);

  // Une seule demande à la fois par utilisateur : la nouvelle remplace l'ancienne. Remplacée sur place : un « poll »
  // ne doit jamais tomber entre deux, car « aucune demande » avec une ancienne connexion veut dire « connecté ».
  const row = {
    device_code: deviceCode,
    interval_s: interval,
    next_poll_at: new Date(now + interval * 1000).toISOString(),
    expires_at: new Date(now + expiresIn * 1000).toISOString(),
  };
  const replaced = await deps.db.from('github_device_flows').update(row).eq('owner_id', userId).select();
  fail(replaced.error);
  if (!replaced.data?.length) {
    fail((await deps.db.from('github_device_flows').insert({ owner_id: userId, ...row })).error);
  }
  const page = str(json.verification_uri, 200);
  return {
    status: 200,
    body: {
      user_code: userCode,
      // Jamais une adresse venue d'ailleurs que github.com.
      verification_uri: /^https:\/\/github\.com\//.test(page) ? page : GITHUB_DEVICE_PAGE,
      interval,
      expires_in: expiresIn,
      // Repère de cette demande (pas un secret), à rendre à « poll » : une demande remplacée est ainsi reconnue.
      flow: row.expires_at,
    },
  };
}

type PollStatus = 'pending' | 'connected' | 'expired' | 'denied';
const pollBody = (status: PollStatus, extra: Record<string, unknown> = {}): GithubResponse => ({
  status: 200,
  body: { status, ...extra },
});

async function profileOf(deps: GithubDeps, token: string): Promise<{ login: string; avatar_url: string }> {
  try {
    const user = (await apiJson(deps, token, '/user')) as { login?: unknown; avatar_url?: unknown };
    const login = str(user.login, 39);
    if (/^[A-Za-z0-9-]{1,39}$/.test(login)) return { login, avatar_url: str(user.avatar_url, 300) };
  } catch {
    // Le code de connexion ne sert qu'une fois : mieux vaut enregistrer le jeton sans profil que le perdre.
  }
  return { login: 'github', avatar_url: '' };
}

async function poll(deps: GithubDeps, userId: string, body: unknown): Promise<GithubResponse> {
  const { db } = deps;
  const now = clock(deps);
  const { data: flows, error } = await db.from('github_device_flows').select('*').eq('owner_id', userId).limit(1);
  fail(error);
  const flow = flows?.[0];

  if (!flow) {
    // Plus de demande : seule une connexion aboutie (autre onglet) ou une déconnexion l'efface. Une demande expirée ou
    // refusée reste en place (voir endFlow) pour ne pas passer pour une réussite quand une ancienne connexion existe.
    const connection = await readConnection(deps, userId);
    return connection
      ? pollBody('connected', { login: connection.login, avatar_url: connection.avatar_url })
      : pollBody('expired');
  }
  // L'écran attend une demande remplacée depuis (autre appareil) : son code ne sert plus, la nouvelle n'est pas touchée.
  const asked = (body as { flow?: unknown } | null)?.flow;
  if (typeof asked === 'string' && Date.parse(asked) !== Date.parse(flow.expires_at)) return pollBody('expired');
  if (Date.parse(flow.expires_at) <= now) return pollBody('expired');
  // Termine CETTE demande sans réussite (jamais une plus récente) : périmée, mais gardée jusqu'au prochain « start ».
  const endFlow = async () =>
    fail(
      (
        await db
          .from('github_device_flows')
          .update({ expires_at: new Date(0).toISOString() })
          .eq('owner_id', userId)
          .eq('device_code', flow.device_code)
      ).error,
    );
  const wait = Date.parse(flow.next_poll_at) - now;
  if (wait > 0) return pollBody('pending', { interval: flow.interval_s });

  // Un seul appel à la fois interroge GitHub (sinon « slow_down ») : celui qui avance next_poll_at en premier.
  const next = new Date(now + flow.interval_s * 1000).toISOString();
  const claim = await db
    .from('github_device_flows')
    .update({ next_poll_at: next })
    .eq('owner_id', userId)
    .eq('next_poll_at', flow.next_poll_at)
    .select();
  fail(claim.error);
  if (!claim.data?.length) return pollBody('pending', { interval: flow.interval_s });

  const json = await oauthPost(deps, '/oauth/access_token', {
    client_id: GITHUB_CLIENT_ID,
    device_code: flow.device_code,
    grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
  });

  const token = str(json.access_token, 500);
  if (token) {
    const profile = await profileOf(deps, token);
    const expiresIn = typeof json.expires_in === 'number' ? json.expires_in : 0;
    const saved = await db.rpc('save_github_connection', {
      p_owner: userId,
      p_token: token,
      p_refresh: str(json.refresh_token, 500) || null,
      p_login: profile.login,
      p_avatar: profile.avatar_url,
      p_scopes: str(json.scope, 200).split(/[,\s]+/).filter(Boolean),
      p_expires_at: expiresIn > 0 ? new Date(now + expiresIn * 1000).toISOString() : null,
    });
    fail(saved.error);
    const done = await db
      .from('github_device_flows')
      .delete()
      .eq('owner_id', userId)
      .eq('device_code', flow.device_code);
    fail(done.error);
    forget(deps, userId);
    // Le jeton ne sort pas d'ici : seulement le nom et l'avatar.
    return pollBody('connected', profile);
  }

  switch (json.error) {
    case 'authorization_pending':
      return pollBody('pending', { interval: flow.interval_s });
    case 'slow_down': {
      // GitHub demande d'espacer les questions : on ajoute les 5 secondes qu'il impose.
      const interval = int(json.interval, flow.interval_s + 1, 120, flow.interval_s + 5);
      fail(
        (
          await db
            .from('github_device_flows')
            .update({ interval_s: interval, next_poll_at: new Date(now + interval * 1000).toISOString() })
            .eq('owner_id', userId)
            .eq('device_code', flow.device_code)
        ).error,
      );
      return pollBody('pending', { interval });
    }
    case 'expired_token':
    case 'incorrect_device_code':
      await endFlow();
      return pollBody('expired');
    case 'access_denied':
      await endFlow();
      return pollBody('denied');
    case 'device_flow_disabled':
      await endFlow();
      throw new GhError(
        400,
        'device_flow_disabled',
        'La connexion par code n’est pas activée sur l’application GitHub « IA Master » (Device Flow à cocher dans ses paramètres).',
      );
    default:
      throw new GhError(502, 'github_error', 'GitHub a refusé la connexion. Recommence avec « Connecter GitHub ».');
  }
}

async function status(deps: GithubDeps, userId: string): Promise<GithubResponse> {
  const connection = await readConnection(deps, userId);
  if (!connection) return { status: 200, body: { connected: false } };
  let expired = false;
  if (connection.expires_at && Date.parse(connection.expires_at) - REFRESH_MARGIN_MS <= clock(deps)) {
    // Jeton daté et périmé : un rafraîchissement le remet d'aplomb, sinon il faut se reconnecter.
    try {
      await accessToken(deps, userId);
    } catch (e) {
      // Rafraîchissement en cours ailleurs (refresh_busy) : la connexion n'est pas perdue pour autant.
      if (!(e instanceof GhError) || !['reconnect', 'refresh_busy'].includes(e.code)) throw e;
      expired = e.code === 'reconnect';
    }
  }
  return {
    status: 200,
    body: {
      connected: true,
      expired,
      login: connection.login,
      avatar_url: connection.avatar_url,
      scopes: connection.scopes,
      // Sans le droit « repo », les dépôts privés restent invisibles.
      has_repo_scope: connection.scopes.includes('repo'),
      // Sans le droit « workflow », GitHub refuse la poussée d'un fichier de .github/workflows.
      has_workflow_scope: connection.scopes.includes('workflow'),
    },
  };
}

async function disconnect(deps: GithubDeps, userId: string): Promise<GithubResponse> {
  const { error } = await deps.db.rpc('delete_github_connection', { p_owner: userId });
  fail(error);
  forget(deps, userId);
  return { status: 200, body: { connected: false } };
}

// ---------------------------------------------------------------------------
// Lecture des dépôts : repos, activity, ci, archive
// ---------------------------------------------------------------------------

function repoOf(body: unknown, key = 'repo'): RepoRef {
  const ref = parseRepoFullName((body as Record<string, unknown> | null)?.[key]);
  if (!ref) throw new GhError(400, 'invalid_repo', 'Nom de dépôt invalide : il faut « propriétaire/dépôt ».');
  return ref;
}

const repoPath = (r: RepoRef) => `/repos/${encodeURIComponent(r.owner)}/${encodeURIComponent(r.name)}`;

async function repos(deps: GithubDeps, userId: string): Promise<GithubResponse> {
  const list = await cached(deps, `${userId}:repos`, async () => {
    const token = await accessToken(deps, userId);
    const raw = await apiJson(
      deps,
      token,
      '/user/repos?sort=pushed&direction=desc&per_page=100&affiliation=owner,collaborator,organization_member',
    );
    const mapped = (Array.isArray(raw) ? raw : []).map(repoFromApi).filter((r): r is GithubRepo => r !== null);
    return sortByPush(mapped);
  });
  return { status: 200, body: { repos: list } };
}

/** Le dernier commit de la branche par défaut et l'état de sa CI (check-runs). */
async function headChecks(
  deps: GithubDeps,
  token: string,
  ref: RepoRef,
  perPage: number,
): Promise<{ commits: unknown[]; checks: unknown[] }> {
  const commits = await apiJson(deps, token, `${repoPath(ref)}/commits?per_page=${perPage}`);
  const list = Array.isArray(commits) ? commits : [];
  const sha = str((list[0] as { sha?: unknown } | undefined)?.sha, 64);
  if (!/^[0-9a-f]{7,64}$/.test(sha)) return { commits: list, checks: [] };
  try {
    const raw = (await apiJson(deps, token, `${repoPath(ref)}/commits/${sha}/check-runs?per_page=100`)) as {
      check_runs?: unknown;
    };
    return { commits: list, checks: Array.isArray(raw?.check_runs) ? raw.check_runs : [] };
  } catch (e) {
    // La CI est un plus : sans elle (droits, panne), les commits restent affichés.
    if (e instanceof GhError && ['reconnect', 'rate_limited'].includes(e.code)) throw e;
    return { commits: list, checks: [] };
  }
}

async function activity(deps: GithubDeps, userId: string, ref: RepoRef): Promise<GithubResponse> {
  const value = await cached(deps, `${userId}:activity:${repoFullName(ref).toLowerCase()}`, async () => {
    const token = await accessToken(deps, userId);
    const path = repoPath(ref);
    const [info, head, open, closed] = await Promise.all([
      apiJson(deps, token, path),
      headChecks(deps, token, ref, 10),
      apiJson(deps, token, `${path}/pulls?state=open&sort=updated&direction=desc&per_page=10`),
      apiJson(deps, token, `${path}/pulls?state=closed&sort=updated&direction=desc&per_page=30`),
    ]);
    const repo = info as { default_branch?: unknown; pushed_at?: unknown };
    return buildActivity({
      repo: ref,
      defaultBranch: str(repo.default_branch, 100),
      pushedAt: repo.pushed_at,
      commits: head.commits,
      openPulls: open,
      closedPulls: closed,
      checks: head.checks,
      fetchedAt: new Date(clock(deps)).toISOString(),
    });
  });
  return { status: 200, body: { activity: value } };
}

type CiLine = Pick<CiSummary, 'state' | 'total' | 'pending'> & { failed: string[] } | { error: string };

/** État de la CI de plusieurs dépôts d'un coup (pastilles de l'accueil) : 2 appels GitHub par dépôt, en cache 60 s. */
async function ci(deps: GithubDeps, userId: string, body: unknown): Promise<GithubResponse> {
  const raw = (body as { repos?: unknown } | null)?.repos;
  const refs = (Array.isArray(raw) ? raw : []).map((r) => parseRepoFullName(r));
  if (refs.length === 0 || refs.length > MAX_CI_REPOS || refs.some((r) => r === null)) {
    throw new GhError(400, 'invalid_repo', `Donne entre 1 et ${MAX_CI_REPOS} dépôts « propriétaire/dépôt ».`);
  }
  const token = await accessToken(deps, userId);
  const results: Record<string, CiLine> = {};
  await Promise.all(
    (refs as RepoRef[]).map(async (ref) => {
      const name = repoFullName(ref);
      try {
        results[name] = await cached(deps, `${userId}:ci:${name.toLowerCase()}`, async () => {
          const { checks } = await headChecks(deps, token, ref, 1);
          const runs = checks.map(checkRunFromApi).filter((c): c is CheckRun => c !== null);
          const summary = summarizeChecks(runs);
          return {
            state: summary.state,
            total: summary.total,
            pending: summary.pending,
            failed: summary.failed.map((f) => f.name),
          };
        });
      } catch (e) {
        // Une connexion refusée ou une limite atteinte concerne tous les dépôts : on l'annonce une seule fois.
        if (e instanceof GhError && ['reconnect', 'rate_limited'].includes(e.code)) throw e;
        results[name] = { error: e instanceof GhError ? e.code : 'github_error' };
      }
    }),
  );
  return { status: 200, body: { ci: results } };
}

/**
 * Adresse temporaire (GitHub : 5 minutes pour un dépôt privé) d'une copie du code de la branche par défaut.
 * C'est la seule chose qui part vers le moteur : le jeton, lui, ne quitte pas cette fonction, et l'adresse ne
 * donne accès qu'à ce dépôt, en lecture, pour quelques minutes.
 */
async function archive(deps: GithubDeps, userId: string, ref: RepoRef): Promise<GithubResponse> {
  const token = await accessToken(deps, userId);
  const info = (await apiJson(deps, token, repoPath(ref))) as { default_branch?: unknown; size?: unknown };
  const branch = str(info.default_branch, 100);
  if (!branch) throw new GhError(404, 'empty_repo', 'Ce dépôt est vide : il n’y a pas encore de code à lire.');
  const kb = typeof info.size === 'number' ? info.size : 0;
  if (kb > MAX_ARCHIVE_KB) {
    throw new GhError(413, 'too_big', `Ce dépôt est trop gros (${Math.round(kb / 1024)} Mo) pour être donné au pilote.`);
  }
  const ref64 = branch.split('/').map(encodeURIComponent).join('/');
  const res = await api(deps, token, `${repoPath(ref)}/tarball/${ref64}`, { redirect: 'manual' });
  await res.body?.cancel();
  const location = res.headers.get('location') ?? '';
  let url: URL | null = null;
  try {
    url = new URL(location);
  } catch {
    // adresse absente ou illisible
  }
  if (res.status < 300 || res.status >= 400 || !url || url.protocol !== 'https:' || url.hostname !== 'codeload.github.com') {
    throw new GhError(502, 'github_error', 'GitHub n’a pas donné d’adresse de téléchargement. Réessaie plus tard.');
  }
  return { status: 200, body: { url: url.toString(), branch, expires_in: 300 } };
}

// ---------------------------------------------------------------------------
// Chantiers : push_token, pr, merge
// ---------------------------------------------------------------------------
//
// Limite à connaître : le moteur est connecté avec la session d'Antoine, la même que l'app. Rien ne permet donc de
// « réserver » ces actions au moteur par un secret : ce qui les encadre, c'est l'état du chantier (en cours, rapporté),
// le dépôt du projet, la branche `ia-master/…` du chantier, et le fait que le jeton ne sort jamais d'ici ailleurs que
// dans la réponse de push_token (jamais dans un cache, ni dans un journal).

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MAX_PR_TITLE = 200;
const MAX_PR_BODY = 20_000;
/** Refus qui ne se règlent pas par une correction du Master : seul Antoine peut agir, on le lui montre. */
const NEEDS_ANTOINE = new Set(['auto_merge_off', 'not_mergeable', 'draft', 'not_open', 'wrong_branch']);

type Chantier = {
  id: string;
  title: string;
  run_state: string;
  branch: string;
  pr_number: number | null;
  repo: RepoRef;
  autoMerge: boolean;
};

const asObject = (v: unknown): Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

/** Le chantier d'Antoine (jamais celui d'un autre) avec le dépôt de son projet et sa branche. */
async function loadChantier(deps: GithubDeps, userId: string, body: unknown): Promise<Chantier> {
  const id = (body as { task_id?: unknown } | null)?.task_id;
  if (typeof id !== 'string' || !UUID_RE.test(id)) {
    throw new GhError(400, 'invalid_chantier', 'Chantier inconnu : il faut son identifiant.');
  }
  const found = await deps.db
    .from('tasks')
    .select('id, project_id, title, run_state, branch, pr_number')
    .eq('id', id)
    .eq('owner_id', userId)
    .limit(1);
  fail(found.error);
  const task = found.data?.[0];
  if (!task) throw new GhError(404, 'unknown_chantier', 'Chantier introuvable.');
  const projects = await deps.db
    .from('projects')
    .select('repo_url, auto_merge')
    .eq('id', task.project_id)
    .eq('owner_id', userId)
    .limit(1);
  fail(projects.error);
  const project = projects.data?.[0];
  const repo = parseRepoUrl(project?.repo_url);
  if (!project || !repo) {
    throw new GhError(409, 'no_repo', 'Ce projet n’a pas de dépôt GitHub : relie-le dans le projet.');
  }
  if (!isChantierBranch(task.branch)) {
    throw new GhError(409, 'no_branch', 'Ce chantier n’a pas de branche « ia-master/… » : rien à envoyer sur GitHub.');
  }
  return {
    id: task.id,
    title: task.title,
    run_state: task.run_state,
    branch: task.branch,
    pr_number: task.pr_number,
    repo,
    autoMerge: project.auto_merge,
  };
}

const prUrl = (repo: RepoRef, n: number) => `https://github.com/${repo.owner}/${repo.name}/pull/${n}`;

/** Appel d'écriture : seuls les échecs qui concernent tout le monde (connexion, limite, panne) sont des erreurs ici. */
async function apiWrite(
  deps: GithubDeps,
  token: string,
  method: 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  path: string,
  body?: unknown,
): Promise<{ status: number; json: Record<string, unknown> }> {
  const res = await send(deps, `${API}${path}`, {
    method,
    headers: { ...apiHeaders(token), 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = asObject(await res.json().catch(() => null));
  if (res.status === 401) throw rejectedBy(token);
  if (res.status === 429 || (res.status === 403 && res.headers.get('x-ratelimit-remaining') === '0')) {
    throw new GhError(429, 'rate_limited', 'GitHub limite le nombre de demandes. Réessaie dans quelques minutes.');
  }
  if (res.status >= 500) {
    throw new GhError(502, 'github_error', `GitHub a répondu une erreur (${res.status}). Réessaie plus tard.`);
  }
  return { status: res.status, json };
}

/**
 * Le jeton, pour UN `git push` de la branche d'un chantier en cours. Il part dans la réponse (et nulle part ailleurs :
 * ni cache, ni journal) ; le moteur le passe à git le temps de la commande, sans jamais l'écrire sur le disque.
 */
async function pushToken(deps: GithubDeps, userId: string, body: unknown): Promise<GithubResponse> {
  const chantier = await loadChantier(deps, userId, body);
  if (chantier.run_state !== 'running') {
    throw new GhError(409, 'not_running', 'Ce chantier n’est pas en cours : aucun jeton à donner.');
  }
  const connection = await readConnection(deps, userId);
  if (!connection) throw notConnected();
  if (!connection.scopes.includes('repo')) {
    throw new GhError(
      403,
      'no_repo_scope',
      'La connexion GitHub n’a pas le droit « repo » : reconnecte GitHub dans Réglages pour que les chantiers puissent pousser.',
    );
  }
  const token = await accessToken(deps, userId);
  const info = asObject(await apiJson(deps, token, repoPath(chantier.repo)));
  const defaultBranch = str(info.default_branch, 100);
  if (!defaultBranch) throw new GhError(404, 'empty_repo', 'Ce dépôt est vide : il n’y a pas encore de code à modifier.');
  if (asObject(info.permissions).push === false) {
    throw new GhError(403, 'no_push_right', 'Ta connexion GitHub n’a pas le droit d’écrire dans ce dépôt.');
  }
  return {
    status: 200,
    body: {
      token,
      repo: repoFullName(chantier.repo),
      default_branch: defaultBranch,
      branch: chantier.branch,
    },
  };
}

type Pull = { number: number; state: string; merged: boolean; draft: boolean; headRef: string; headSha: string };

function pullFrom(raw: unknown, repo: RepoRef): Pull | null {
  const r = asObject(raw);
  const number = typeof r.number === 'number' && Number.isInteger(r.number) && r.number > 0 ? r.number : 0;
  if (!number) return null;
  const head = asObject(r.head);
  const headRepo = str(asObject(head.repo).full_name, 200).toLowerCase();
  return {
    number,
    state: str(r.state, 20),
    merged: r.merged === true || (typeof r.merged_at === 'string' && r.merged_at !== ''),
    draft: r.draft === true,
    // Une PR venue d'un autre dépôt (fork) ne peut pas être celle du chantier.
    headRef: headRepo === repoFullName(repo).toLowerCase() ? str(head.ref, 200) : '',
    headSha: str(head.sha, 64),
  };
}

async function savePr(deps: GithubDeps, userId: string, chantier: Chantier, number: number): Promise<void> {
  const { error } = await deps.db
    .from('tasks')
    .update({ pr_url: prUrl(chantier.repo, number), pr_number: number })
    .eq('id', chantier.id)
    .eq('owner_id', userId);
  fail(error);
}

/** Ouvre la PR de la branche du chantier (ou retrouve celle qui existe déjà : une correction repousse sur la même). */
async function openPr(deps: GithubDeps, userId: string, body: unknown): Promise<GithubResponse> {
  const chantier = await loadChantier(deps, userId, body);
  if (chantier.run_state !== 'running') {
    throw new GhError(409, 'not_running', 'Ce chantier n’est pas en cours : pas de PR à ouvrir maintenant.');
  }
  const title = str((body as { title?: unknown }).title, MAX_PR_TITLE).replace(/\s+/g, ' ').trim();
  const text = str((body as { body?: unknown }).body, MAX_PR_BODY);
  if (!title) throw new GhError(400, 'invalid_pr', 'Il faut un titre pour la PR.');

  const token = await accessToken(deps, userId);
  const path = repoPath(chantier.repo);
  const existing = async (): Promise<Pull | null> => {
    const list = await apiJson(
      deps,
      token,
      `${path}/pulls?state=open&head=${encodeURIComponent(`${chantier.repo.owner}:${chantier.branch}`)}&per_page=5`,
    );
    for (const raw of Array.isArray(list) ? list : []) {
      const pull = pullFrom(raw, chantier.repo);
      if (pull && pull.headRef === chantier.branch) return pull;
    }
    return null;
  };
  const done = async (pull: Pull, created: boolean): Promise<GithubResponse> => {
    await savePr(deps, userId, chantier, pull.number);
    return {
      status: 200,
      body: { pr_number: pull.number, pr_url: prUrl(chantier.repo, pull.number), created },
    };
  };

  const open = await existing();
  if (open) return done(open, false);

  const info = asObject(await apiJson(deps, token, path));
  const base = str(info.default_branch, 100);
  if (!base) throw new GhError(404, 'empty_repo', 'Ce dépôt est vide : il n’y a pas encore de code à modifier.');
  const created = await apiWrite(deps, token, 'POST', `${path}/pulls`, {
    title,
    head: chantier.branch,
    base,
    body: text,
  });
  if (created.status === 201) {
    const pull = pullFrom(created.json, chantier.repo);
    if (pull) return done(pull, true);
    throw new GhError(502, 'github_error', 'GitHub n’a pas confirmé la PR. Réessaie plus tard.');
  }
  if (created.status === 422) {
    // Une PR vient d'être ouverte entre-temps, ou rien à proposer, ou la branche n'est pas arrivée sur GitHub.
    const again = await existing();
    if (again) return done(again, false);
    const detail = JSON.stringify(created.json);
    if (/No commits between/i.test(detail)) {
      throw new GhError(409, 'no_changes', 'La branche du chantier n’a aucun changement par rapport à la branche par défaut.');
    }
    throw new GhError(409, 'no_branch', 'GitHub ne trouve pas la branche du chantier : le push n’a pas abouti.');
  }
  if (created.status === 403 || created.status === 404) {
    throw new GhError(403, 'forbidden', 'GitHub refuse d’ouvrir la PR (droits manquants sur ce dépôt).');
  }
  throw new GhError(502, 'github_error', `GitHub a répondu une erreur (${created.status}). Réessaie plus tard.`);
}

/** Tous les check-runs du dernier commit de la PR ; une lecture partielle ou en échec n'est jamais « aucun test ». */
async function readAllChecks(deps: GithubDeps, token: string, repo: RepoRef, sha: string): Promise<CheckRun[]> {
  if (!/^[0-9a-f]{7,64}$/.test(sha)) throw new GhError(502, 'github_error', 'GitHub n’a pas donné le dernier commit de la PR.');
  const raw = asObject(await apiJson(deps, token, `${repoPath(repo)}/commits/${sha}/check-runs?per_page=100`));
  const list = Array.isArray(raw.check_runs) ? raw.check_runs : [];
  const total = typeof raw.total_count === 'number' ? raw.total_count : list.length;
  if (total > list.length) {
    throw new GhError(
      409,
      'too_many_checks',
      `Ce commit a plus de ${list.length} tests : je ne les relis pas tous. Antoine doit fusionner lui-même.`,
    );
  }
  return list.map(checkRunFromApi).filter((c): c is CheckRun => c !== null);
}

const MAX_DETAILED_JOBS = 3;
/** On ne garde que la fin du journal : au-delà, on jette le début au fil de la lecture. */
const MAX_LOG_CHARS = 200_000;

/** Motif court, sans rien venu du réseau : code de l'erreur et, quand GitHub l'a dit, son statut (410 = journal expiré). */
function reasonOf(e: unknown): string {
  if (!(e instanceof GhError)) return 'erreur inattendue';
  const upstream = /\((\d{3})\)/.exec(e.message)?.[1];
  return `${e.code}, ${upstream ?? e.status}`;
}

async function readTail(res: Response): Promise<string> {
  const reader = res.body?.getReader();
  if (!reader) return '';
  const decoder = new TextDecoder();
  let out = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    out += decoder.decode(value, { stream: true });
    if (out.length > MAX_LOG_CHARS * 2) out = out.slice(-MAX_LOG_CHARS);
  }
  return out.slice(-MAX_LOG_CHARS);
}

/** Journal d'un job GitHub Actions : l'API répond par une redirection vers une adresse signée, suivie SANS le jeton. */
async function readJobLog(deps: GithubDeps, token: string, repo: RepoRef, jobId: number): Promise<string> {
  const res = await api(deps, token, `${repoPath(repo)}/actions/jobs/${jobId}/logs`, { redirect: 'manual' });
  if (res.status < 300 || res.status >= 400) return await readTail(res);
  await res.body?.cancel();
  let url: URL | null = null;
  try {
    url = new URL(res.headers.get('location') ?? '');
  } catch {
    // adresse absente ou illisible
  }
  if (!url || url.protocol !== 'https:') throw new GhError(502, 'github_error', 'GitHub n’a pas donné l’adresse du journal.');
  const log = await send(deps, url.toString(), { headers: { 'User-Agent': GITHUB_USER_AGENT } });
  if (!log.ok) {
    await log.body?.cancel();
    throw new GhError(502, 'github_error', `Journal illisible (${log.status}).`);
  }
  return await readTail(log);
}

/**
 * Détail des tests en échec (annotations + fin du journal) à ajouter au refus. Ne lève jamais : si GitHub refuse
 * (403, 404, 410 journal expiré, réseau…), on rend une courte phrase et le refus reste celui de decideMerge.
 */
async function failureDetail(deps: GithubDeps, token: string, repo: RepoRef, checks: readonly CheckRun[]): Promise<string> {
  try {
    const jobs = failedCheckRuns(checks).slice(0, MAX_DETAILED_JOBS);
    const details: FailedCheckDetail[] = await Promise.all(
      jobs.map(async (job): Promise<FailedCheckDetail> => {
        const id = job.id;
        if (id === undefined) {
          return { name: job.name, title: job.title, summary: job.summary, annotations: [], log: [], unavailable: 'identifiant du job absent' };
        }
        // Chaque lecture échoue seule : l'autre sert quand même.
        const [annotations, log] = await Promise.all([
          apiJson(deps, token, `${repoPath(repo)}/check-runs/${id}/annotations?per_page=50`).then(
            (raw) => ({ value: annotationsFromApi(raw), problem: '' }),
            (e) => ({ value: [], problem: `annotations : ${reasonOf(e)}` }),
          ),
          readJobLog(deps, token, repo, id).then(
            (raw) => ({ value: jobLogTail(raw), problem: '' }),
            (e) => ({ value: [] as string[], problem: `journal : ${reasonOf(e)}` }),
          ),
        ]);
        const problems = [annotations.problem, log.problem].filter(Boolean);
        return {
          name: job.name,
          title: job.title,
          summary: job.summary,
          annotations: annotations.value,
          log: log.value,
          ...(problems.length ? { unavailable: problems.join(' ; ') } : {}),
        };
      }),
    );
    const useful = details.some((d) => d.annotations.length > 0 || d.log.length > 0);
    if (!useful) {
      return ` (détail du journal indisponible : ${details.find((d) => d.unavailable)?.unavailable ?? 'rien à afficher'}).`;
    }
    return `\n\n${formatFailedChecks(details)}`;
  } catch (e) {
    return ` (détail du journal indisponible : ${reasonOf(e)}).`;
  }
}

type MergeOutcome = {
  merged: boolean;
  code?: string;
  message: string;
  retry?: boolean;
  already?: boolean;
};

/**
 * Fusionne la PR du chantier (squash) si TOUTES les règles de decideMerge sont réunies. Le Master peut demander, il ne
 * décide pas : tout est relu sur GitHub ici. Le chantier passe à « fusionné » ; un refus qui n'attend qu'Antoine laisse
 * un motif visible (« À relire »), les autres reviennent au Master avec leur raison.
 */
async function mergePr(deps: GithubDeps, userId: string, body: unknown): Promise<GithubResponse> {
  const by = (body as { by?: unknown } | null)?.by;
  if (by !== 'master' && by !== 'user') {
    throw new GhError(400, 'invalid_by', 'Il faut dire qui demande la fusion (« master » ou « user »).');
  }
  const chantier = await loadChantier(deps, userId, body);
  if (chantier.run_state !== 'reported' && chantier.run_state !== 'merging') {
    throw new GhError(409, 'not_reported', 'Ce chantier n’a pas de rapport à valider : rien à fusionner pour l’instant.');
  }
  if (!chantier.pr_number) throw new GhError(409, 'no_pr', 'Ce chantier n’a pas de PR.');

  const token = await accessToken(deps, userId);
  const path = repoPath(chantier.repo);
  let raw: unknown;
  try {
    raw = await apiJson(deps, token, `${path}/pulls/${chantier.pr_number}`);
  } catch (e) {
    if (e instanceof GhError && e.code === 'not_found') {
      throw new GhError(404, 'pr_not_found', 'GitHub ne trouve plus cette PR.');
    }
    throw e;
  }
  const pull = pullFrom(raw, chantier.repo);
  if (!pull) throw new GhError(502, 'github_error', 'Réponse illisible de GitHub. Réessaie plus tard.');
  const details = asObject(raw);
  const checks = pull.state === 'open' && !pull.merged ? await readAllChecks(deps, token, chantier.repo, pull.headSha) : [];
  const facts: MergeFacts = {
    by,
    autoMerge: chantier.autoMerge,
    expectedBranch: chantier.branch,
    pull: {
      state: pull.state,
      merged: pull.merged,
      draft: pull.draft,
      mergeable: typeof details.mergeable === 'boolean' ? details.mergeable : null,
      mergeableState: str(details.mergeable_state, 30),
      headRef: pull.headRef,
    },
    checks,
  };
  const decision = decideMerge(facts);

  const setState = async (run_state: 'reported' | 'merged', attention: string, from: RunState[]): Promise<boolean> => {
    const res = await deps.db
      .from('tasks')
      .update({ run_state, attention })
      .eq('id', chantier.id)
      .eq('owner_id', userId)
      .in('run_state', from)
      .select('id');
    fail(res.error);
    return (res.data?.length ?? 0) > 0;
  };
  const reply = (o: MergeOutcome): GithubResponse => ({ status: 200, body: { ...o } });

  if (!decision.ok) {
    if (decision.code === 'already_merged') {
      // Fusionnée à la main sur GitHub : le chantier en prend acte.
      await setState('merged', '', ['reported', 'merging']);
      return reply({ merged: true, already: true, message: 'La PR était déjà fusionnée.' });
    }
    if (decision.retry) return reply({ merged: false, code: decision.code, message: decision.message, retry: true });
    // Pas de reprise possible : on rend la main (merging → reported) avec, si seul Antoine peut agir, le motif.
    await setState('reported', NEEDS_ANTOINE.has(decision.code) ? decision.message : '', ['reported', 'merging']);
    // Tests en échec : on joint le détail (annotations, fin du journal) pour que le Master corrige sans deviner.
    const message =
      decision.code === 'checks_failed'
        ? decision.message + (await failureDetail(deps, token, chantier.repo, checks))
        : decision.message;
    return reply({ merged: false, code: decision.code, message, retry: false });
  }

  // Un seul fusionneur à la fois : reported → merging (sinon un autre s'en occupe déjà).
  let claimed = false;
  if (chantier.run_state === 'reported') {
    const res = await deps.db
      .from('tasks')
      .update({ run_state: 'merging' })
      .eq('id', chantier.id)
      .eq('owner_id', userId)
      .eq('run_state', 'reported')
      .select('id');
    fail(res.error);
    if (!res.data?.length) throw new GhError(409, 'busy', 'Une fusion de ce chantier est déjà en cours.');
    claimed = true;
  }
  try {
    // « sha » : GitHub refuse si un nouveau commit est arrivé depuis la lecture des tests.
    const merge = await apiWrite(deps, token, 'PUT', `${path}/pulls/${chantier.pr_number}/merge`, {
      merge_method: 'squash',
      sha: pull.headSha,
    });
    if (merge.status === 200) {
      await setState('merged', '', ['merging', 'reported']);
      // Ménage : la branche du chantier ne sert plus (jamais une autre branche que « ia-master/… »).
      await deleteBranch(deps, token, chantier);
      return reply({ merged: true, message: `PR fusionnée (squash). ${decision.note}` });
    }
    if (merge.status === 409) {
      if (claimed) await setState('reported', '', ['merging']);
      return reply({
        merged: false,
        code: 'head_changed',
        retry: true,
        message: 'Un nouveau commit est arrivé sur la PR pendant la vérification : les tests sont à relire.',
      });
    }
    await setState('reported', 'GitHub a refusé la fusion (règles de la branche ou droits).', ['merging', 'reported']);
    return reply({
      merged: false,
      code: 'not_mergeable',
      retry: false,
      message: 'GitHub a refusé la fusion (règles de la branche, relecture obligatoire ou droits manquants).',
    });
  } catch (e) {
    // Panne réseau, limite… : si c'est nous qui avions pris la main, on la rend.
    if (claimed) await setState('reported', '', ['merging']).catch(() => false);
    throw e;
  }
}

/** Supprime la branche du chantier sur GitHub (jamais une autre : le nom vient de la base et suit « ia-master/… »). */
async function deleteBranch(deps: GithubDeps, token: string, chantier: Chantier): Promise<boolean> {
  const path = chantier.branch.split('/').map(encodeURIComponent).join('/');
  const res = await apiWrite(deps, token, 'DELETE', `${repoPath(chantier.repo)}/git/refs/heads/${path}`).catch(() => null);
  return res?.status === 204;
}

/**
 * Ferme la PR d'un chantier abandonné et supprime sa branche. Sans PR (le push a échoué avant), seule la branche est
 * retirée, si elle existe. Une PR déjà fusionnée n'est jamais touchée.
 */
async function closePr(deps: GithubDeps, userId: string, body: unknown): Promise<GithubResponse> {
  const chantier = await loadChantier(deps, userId, body);
  if (['merged', 'merging', 'closed'].includes(chantier.run_state)) {
    throw new GhError(409, 'not_closable', 'Ce chantier est déjà fusionné ou en cours de fusion : je ne ferme pas sa PR.');
  }
  const token = await accessToken(deps, userId);
  let closed = false;
  if (chantier.pr_number) {
    const path = `${repoPath(chantier.repo)}/pulls/${chantier.pr_number}`;
    const pull = pullFrom(await apiJson(deps, token, path), chantier.repo);
    if (!pull) throw new GhError(502, 'github_error', 'Réponse illisible de GitHub. Réessaie plus tard.');
    if (pull.merged) throw new GhError(409, 'already_merged', 'La PR de ce chantier est déjà fusionnée.');
    // Une PR qui ne vient pas de la branche du chantier n'est pas la nôtre : on n'y touche pas.
    if (pull.headRef !== chantier.branch) {
      throw new GhError(409, 'wrong_branch', 'Cette PR ne vient pas de la branche du chantier : je ne la ferme pas.');
    }
    if (pull.state === 'open') {
      const res = await apiWrite(deps, token, 'PATCH', path, { state: 'closed' });
      if (res.status !== 200) throw new GhError(502, 'github_error', `GitHub a refusé de fermer la PR (${res.status}).`);
      closed = true;
    }
  }
  const branchDeleted = await deleteBranch(deps, token, chantier);
  return { status: 200, body: { closed, branch_deleted: branchDeleted } };
}

// ---------------------------------------------------------------------------
// Point d'entrée
// ---------------------------------------------------------------------------

export async function handleGithub(deps: GithubDeps, request: GithubRequest): Promise<GithubResponse> {
  try {
    try {
      return await dispatch(deps, request);
    } catch (e) {
      // GitHub a refusé (401) un jeton qui n'était pas encore expiré : on le rafraîchit de force, une seule fois.
      if (!(e instanceof GhError) || !e.rejected) throw e;
      return await dispatch({ ...deps, rejectedToken: e.rejected }, request);
    }
  } catch (e) {
    if (e instanceof GhError) return { status: e.status, body: { error: e.message, code: e.code } };
    throw e;
  }
}

async function dispatch(deps: GithubDeps, request: GithubRequest): Promise<GithubResponse> {
  const { userId, body } = request;
  const action = (body as { action?: unknown } | null)?.action;
  {
    switch (action) {
      case 'start':
        return await start(deps, userId);
      case 'poll':
        return await poll(deps, userId, body);
      case 'status':
        return await status(deps, userId);
      case 'disconnect':
        return await disconnect(deps, userId);
      case 'repos':
        return await repos(deps, userId);
      case 'activity':
        return await activity(deps, userId, repoOf(body));
      case 'ci':
        return await ci(deps, userId, body);
      case 'archive':
        return await archive(deps, userId, repoOf(body));
      case 'push_token':
        return await pushToken(deps, userId, body);
      case 'pr':
        return await openPr(deps, userId, body);
      case 'merge':
        return await mergePr(deps, userId, body);
      case 'close_pr':
        return await closePr(deps, userId, body);
      default:
        return { status: 400, body: { error: 'Action inconnue.', code: 'unknown_action' } };
    }
  }
}
