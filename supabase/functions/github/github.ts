// Fonction « github » : connexion à GitHub (Device Flow, sans aucun secret) et lecture des dépôts d'Antoine.
//
// Pourquoi une fonction : github.com/login/* n'a pas de CORS (le navigateur ne peut pas l'appeler), et le jeton ne doit
// jamais quitter le serveur. Il est rangé dans Vault (save_github_connection) et seule cette fonction (service_role)
// le relit, pour parler à GitHub à la place d'Antoine. Ni l'app ni le moteur ne le reçoivent jamais :
//   - start / poll / status / disconnect : connexion ;
//   - repos / activity / ci : lecture des dépôts (jamais d'écriture sur GitHub) ;
//   - archive : adresse TEMPORAIRE (5 minutes, un seul dépôt) d'une copie du code, pour le moteur.
// La logique pure (lecture des réponses de GitHub, résumé de la CI) est dans packages/core.
import {
  buildActivity,
  type CheckRun,
  checkRunFromApi,
  type CiSummary,
  type Database,
  GITHUB_API_VERSION,
  GITHUB_CLIENT_ID,
  GITHUB_CONNECTION_COLUMNS,
  GITHUB_DEVICE_PAGE,
  GITHUB_SCOPE,
  GITHUB_USER_AGENT,
  type GithubRepo,
  parseRepoFullName,
  repoFromApi,
  repoFullName,
  type RepoRef,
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
};

export type GithubRequest = { userId: string; body: unknown };
export type GithubResponse = { status: number; body: Record<string, unknown> };

/** Erreur prévue : elle part telle quelle vers l'app, avec un code lisible par le programme et un message en français. */
class GhError extends Error {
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
  if (res.status === 401) {
    throw new GhError(401, 'reconnect', 'GitHub a refusé la connexion : reconnecte GitHub dans Réglages.');
  }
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

/**
 * Jeton valide de l'utilisateur. S'il a une date d'expiration dépassée, on tente le rafraîchissement
 * (grant_type=refresh_token avec le seul client_id : la doc GitHub n'exige pas de client_secret pour un jeton
 * obtenu par Device Flow) ; sinon, ou si GitHub refuse, l'utilisateur doit se reconnecter.
 */
async function accessToken(deps: GithubDeps, userId: string): Promise<string> {
  const cred = await readCredentials(deps, userId);
  if (!cred) throw notConnected();
  const now = clock(deps);
  const expired = (c: Credentials) => c.expires_at !== null && Date.parse(c.expires_at) - 60_000 <= now;
  if (!expired(cred)) return cred.token;
  if (!cred.refresh_token) throw reconnect();

  const json = await oauthPost(deps, '/oauth/access_token', {
    client_id: GITHUB_CLIENT_ID,
    grant_type: 'refresh_token',
    refresh_token: cred.refresh_token,
  });
  const token = str(json.access_token, 500);
  if (!token) {
    // Un autre appel vient peut-être de rafraîchir (les jetons de rafraîchissement ne servent qu'une fois).
    const again = await readCredentials(deps, userId);
    if (again && again.token !== cred.token && !expired(again)) return again.token;
    throw reconnect();
  }
  const expiresIn = typeof json.expires_in === 'number' ? json.expires_in : 0;
  const { error } = await deps.db.rpc('update_github_token', {
    p_owner: userId,
    p_token: token,
    p_refresh: str(json.refresh_token, 500) || null,
    p_expires_at: expiresIn > 0 ? new Date(now + expiresIn * 1000).toISOString() : null,
  });
  fail(error);
  forget(deps, userId);
  return token;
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

  // Une seule demande à la fois par utilisateur : la nouvelle remplace l'ancienne.
  const removed = await deps.db.from('github_device_flows').delete().eq('owner_id', userId);
  fail(removed.error);
  const { error } = await deps.db.from('github_device_flows').insert({
    owner_id: userId,
    device_code: deviceCode,
    interval_s: interval,
    next_poll_at: new Date(now + interval * 1000).toISOString(),
    expires_at: new Date(now + expiresIn * 1000).toISOString(),
  });
  fail(error);
  const page = str(json.verification_uri, 200);
  return {
    status: 200,
    body: {
      user_code: userCode,
      // Jamais une adresse venue d'ailleurs que github.com.
      verification_uri: /^https:\/\/github\.com\//.test(page) ? page : GITHUB_DEVICE_PAGE,
      interval,
      expires_in: expiresIn,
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

async function poll(deps: GithubDeps, userId: string): Promise<GithubResponse> {
  const { db } = deps;
  const now = clock(deps);
  const { data: flows, error } = await db.from('github_device_flows').select('*').eq('owner_id', userId).limit(1);
  fail(error);
  const flow = flows?.[0];
  const dropFlow = async () => fail((await db.from('github_device_flows').delete().eq('owner_id', userId)).error);

  if (!flow) {
    // Plus de demande : soit la connexion vient d'aboutir (autre onglet), soit elle a expiré.
    const connection = await readConnection(deps, userId);
    return connection
      ? pollBody('connected', { login: connection.login, avatar_url: connection.avatar_url })
      : pollBody('expired');
  }
  if (Date.parse(flow.expires_at) <= now) {
    await dropFlow();
    return pollBody('expired');
  }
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
    await dropFlow();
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
        ).error,
      );
      return pollBody('pending', { interval });
    }
    case 'expired_token':
    case 'incorrect_device_code':
      await dropFlow();
      return pollBody('expired');
    case 'access_denied':
      await dropFlow();
      return pollBody('denied');
    case 'device_flow_disabled':
      await dropFlow();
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
  if (connection.expires_at && Date.parse(connection.expires_at) - 60_000 <= clock(deps)) {
    // Jeton daté et périmé : un rafraîchissement le remet d'aplomb, sinon il faut se reconnecter.
    try {
      await accessToken(deps, userId);
    } catch (e) {
      if (!(e instanceof GhError) || e.code !== 'reconnect') throw e;
      expired = true;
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
// Point d'entrée
// ---------------------------------------------------------------------------

export async function handleGithub(deps: GithubDeps, request: GithubRequest): Promise<GithubResponse> {
  const { userId, body } = request;
  const action = (body as { action?: unknown } | null)?.action;
  try {
    switch (action) {
      case 'start':
        return await start(deps, userId);
      case 'poll':
        return await poll(deps, userId);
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
      default:
        return { status: 400, body: { error: 'Action inconnue.', code: 'unknown_action' } };
    }
  } catch (e) {
    if (e instanceof GhError) return { status: e.status, body: { error: e.message, code: e.code } };
    throw e;
  }
}
