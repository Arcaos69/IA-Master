// Pourcentage réellement utilisé de chaque compte Claude : relevé toutes les 5 minutes et juste avant un lancement.
//
// Les évènements « rate_limit_event » de Claude Code ne donnent presque jamais de pourcentage tant qu'on est loin de la
// limite. On interroge donc l'adresse que la commande /usage de Claude Code utilise elle-même :
//   GET https://api.anthropic.com/api/oauth/usage   (en-tête « anthropic-beta: oauth-2025-04-20 »)
//   → { five_hour: { utilization, resets_at }, seven_day: { … }, seven_day_opus: { … } … }
// C'est une adresse NON OFFICIELLE (non documentée) : elle peut changer. Tout échec est donc toléré : on garde alors les
// mesures de Claude Code, comme avant.
//
// Le jeton OAuth vient du fichier d'identifiants du dossier de configuration du compte (.credentials.json). Règles :
//  - il ne sert qu'à cet appel, il n'est ni journalisé, ni enregistré, ni envoyé ailleurs ;
//  - on ne le renouvelle JAMAIS nous-mêmes (renouveler fait tourner le jeton de renouvellement et déconnecterait Claude
//    Code) : jeton expiré = on saute ce relevé, Claude Code le renouvelle à sa prochaine utilisation ;
//  - tout message d'erreur passe par redactSecrets avant d'être journalisé.
import type { EngineProfile } from '@ia-master/core';

import { claudeConfigDir, join } from './config.ts';
import { claudeWindowLabel, type QuotaWrite } from './quotas.ts';
import { redactSecrets } from './redact.ts';

export const CLAUDE_USAGE_URL = 'https://api.anthropic.com/api/oauth/usage';
export const CLAUDE_USAGE_EVERY_MS = 5 * 60_000;
/** Pas de nouvel appel pour un même compte avant ce délai (un lancement juste après un relevé réutilise la mesure). */
export const CLAUDE_USAGE_CACHE_MS = 60_000;
const REQUEST_TIMEOUT_MS = 15_000;
/** Une mesure du pourcentage reste utilisable pour compléter un évènement « limit » sans pourcentage pendant ce délai. */
const MERGE_MAX_AGE_MS = 15 * 60_000;

export type OAuthCredentials = { accessToken: string; /** Date d'expiration en millisecondes, ou null si inconnue. */ expiresAt: number | null };
export type CredentialsReader = (profileId: string) => Promise<OAuthCredentials | null>;

/** Lit le jeton dans le dossier du compte. Null si le fichier n'existe pas (trousseau du système) ou n'a pas le format attendu. */
export const readCredentialsFile: CredentialsReader = async (profileId) => {
  try {
    const raw = JSON.parse(await Deno.readTextFile(join(claudeConfigDir(profileId), '.credentials.json')));
    const oauth = raw?.claudeAiOauth;
    if (!oauth || typeof oauth.accessToken !== 'string' || oauth.accessToken.length < 10) return null;
    return { accessToken: oauth.accessToken, expiresAt: typeof oauth.expiresAt === 'number' ? oauth.expiresAt : null };
  } catch {
    return null;
  }
};

export type UsageWindow = { window: string; usedPct: number; resetsAt: string | null };

/**
 * Fenêtres lues dans la réponse : five_hour, seven_day, seven_day_opus… Format attendu non officiel : `utilization` est
 * un pourcentage de 0 à 100 (37.5 = 37,5 %). Tout ce qui n'est pas lisible est ignoré, jamais deviné.
 */
export function parseClaudeUsage(body: unknown): UsageWindow[] {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return [];
  const out: UsageWindow[] = [];
  for (const [window, value] of Object.entries(body as Record<string, unknown>)) {
    if (!/^(five_hour|seven_day(_[a-z0-9_]+)?)$/.test(window)) continue;
    if (!value || typeof value !== 'object') continue;
    const w = value as Record<string, unknown>;
    if (typeof w.utilization !== 'number' || !Number.isFinite(w.utilization)) continue;
    const reset = typeof w.resets_at === 'string' ? Date.parse(w.resets_at) : NaN;
    out.push({
      window,
      usedPct: Math.round(Math.max(0, Math.min(100, w.utilization)) * 10) / 10,
      resetsAt: Number.isFinite(reset) ? new Date(reset).toISOString() : null,
    });
  }
  return out;
}

export type ClaudeUsageDeps = {
  profiles: () => EngineProfile[];
  save: (q: QuotaWrite) => Promise<void>;
  log: (msg: string) => void;
  readCredentials?: CredentialsReader;
  fetch?: typeof fetch;
  now?: () => number;
};

export type ClaudeUsage = {
  /** Relève un compte (ou tous les comptes Claude prêts). Respecte le cache de 60 s. Ne lève jamais d'erreur. Renvoie le nombre de mesures enregistrées. */
  refresh(profileId?: string): Promise<number>;
  /** Complète un évènement « limit » sans pourcentage avec le dernier pourcentage relevé de la même fenêtre. */
  merge(q: QuotaWrite): QuotaWrite;
  start(): { stop: () => void };
};

export function createClaudeUsage(deps: ClaudeUsageDeps): ClaudeUsage {
  const now = deps.now ?? Date.now;
  const lastTry = new Map<string, number>();
  const inFlight = new Map<string, Promise<number>>();
  const lastLogged = new Map<string, string>();
  const known = new Map<string, { usedPct: number; resetsAt: string | null; at: number }>();

  /** Une seule ligne de journal par compte tant que le message ne change pas (un relevé toutes les 5 min ne doit pas inonder). */
  const warn = (profile: EngineProfile, message: string) => {
    if (lastLogged.get(profile.id) === message) return;
    lastLogged.set(profile.id, message);
    deps.log(`Quotas Claude (${profile.id}) : ${message} Les mesures de Claude Code restent utilisées.`);
  };

  async function readOne(profile: EngineProfile): Promise<number> {
    let token = '';
    try {
      const credentials = await (deps.readCredentials ?? readCredentialsFile)(profile.id);
      if (!credentials) {
        warn(profile, 'jeton illisible (pas de fichier d’identifiants dans le dossier du compte).');
        return 0;
      }
      token = credentials.accessToken;
      if (credentials.expiresAt !== null && credentials.expiresAt <= now()) {
        warn(profile, 'jeton expiré (Claude Code le renouvelle à sa prochaine utilisation).');
        return 0;
      }
      const res = await (deps.fetch ?? fetch)(CLAUDE_USAGE_URL, {
        headers: {
          authorization: `Bearer ${token}`,
          'anthropic-beta': 'oauth-2025-04-20',
          accept: 'application/json',
          'user-agent': 'ia-master-moteur',
        },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (!res.ok) {
        await res.body?.cancel().catch(() => {});
        warn(profile, `l’adresse de relevé a répondu HTTP ${res.status}.`);
        return 0;
      }
      const body: unknown = await res.json().catch(() => null);
      const windows = parseClaudeUsage(body);
      if (windows.length === 0) {
        warn(profile, 'réponse de l’adresse de relevé illisible (format inconnu).');
        return 0;
      }
      let saved = 0;
      for (const w of windows) {
        known.set(`${profile.id}|${w.window}`, { usedPct: w.usedPct, resetsAt: w.resetsAt, at: now() });
        await deps.save({
          profile_id: profile.id,
          tool: 'claude',
          window: w.window,
          label: claudeWindowLabel(w.window),
          status: null,
          used_pct: w.usedPct,
          resets_at: w.resetsAt,
        });
        saved++;
      }
      lastLogged.delete(profile.id);
      return saved;
    } catch (e) {
      // Le message peut citer l'en-tête ou l'adresse : le jeton est masqué avant toute écriture.
      warn(profile, `${redactSecrets(e instanceof Error ? e.message : String(e), token ? [token] : []).slice(0, 200)}.`);
      return 0;
    }
  }

  function refreshOne(profile: EngineProfile): Promise<number> {
    const running = inFlight.get(profile.id);
    if (running) return running;
    const last = lastTry.get(profile.id);
    if (last !== undefined && now() - last < CLAUDE_USAGE_CACHE_MS) return Promise.resolve(0);
    lastTry.set(profile.id, now());
    const p = readOne(profile).finally(() => inFlight.delete(profile.id));
    inFlight.set(profile.id, p);
    return p;
  }

  const refresh = async (profileId?: string): Promise<number> => {
    const targets = deps.profiles().filter((p) => p.tool === 'claude' && p.ready && (!profileId || p.id === profileId));
    const counts = await Promise.all(targets.map(refreshOne));
    return counts.reduce((a, b) => a + b, 0);
  };

  return {
    refresh,
    merge(q) {
      if (q.tool !== 'claude' || q.used_pct !== null) return q;
      const k = known.get(`${q.profile_id}|${q.window}`);
      if (!k || now() - k.at > MERGE_MAX_AGE_MS) return q;
      // Même fenêtre seulement : une remise à zéro différente veut dire que la fenêtre a changé depuis la mesure.
      if (q.resets_at !== null && k.resetsAt !== null && Math.abs(Date.parse(q.resets_at) - Date.parse(k.resetsAt)) > 60_000) return q;
      return { ...q, used_pct: k.usedPct, resets_at: q.resets_at ?? k.resetsAt };
    },
    start() {
      void refresh();
      const timer = setInterval(() => void refresh(), CLAUDE_USAGE_EVERY_MS);
      return { stop: () => clearInterval(timer) };
    },
  };
}
