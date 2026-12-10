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
//    Code). Jeton expiré ou refusé (401) pendant un relevé périodique : on « réveille » Claude Code (claude-wake.ts)
//    pour qu'il le renouvelle lui-même, puis on relève juste après. Sans réveil possible, ce relevé est sauté ;
//  - tout message d'erreur passe par redactSecrets avant d'être journalisé.
import type { EngineProfile } from '@ia-master/core';

import { claudeConfigDir, join } from './config.ts';
import { parisTime } from './hello.ts';
import { claudeWindowLabel, type QuotaWrite } from './quotas.ts';
import { redactSecrets } from './redact.ts';

export const CLAUDE_USAGE_URL = 'https://api.anthropic.com/api/oauth/usage';
export const CLAUDE_USAGE_EVERY_MS = 5 * 60_000;
/** Pas de nouvel appel pour un même compte avant ce délai (un lancement juste après un relevé réutilise la mesure). */
export const CLAUDE_USAGE_CACHE_MS = 60_000;
const REQUEST_TIMEOUT_MS = 15_000;
/** Au plus un réveil de Claude Code par compte pendant ce délai (chaque réveil coûte une petite demande Haiku). */
export const CLAUDE_WAKE_EVERY_MS = 2 * 60 * 60_000;
/**
 * Réveil anticipé quand le jeton expire dans moins que ça. Volontairement court : Claude Code ne renouvelle un jeton que
 * près de son expiration (environ 5 min, non documenté). Réveillé plus tôt, il ne renouvellerait rien et le délai de 2 h
 * bloquerait le réveil suivant.
 */
export const CLAUDE_WAKE_MARGIN_MS = 4 * 60_000;
/** Fin de la plage sans réveil (06:30, heure de Paris) : la fin de la plage d'envoi du « hello » du matin. */
const WAKE_QUIET_END_MINUTES = 6 * 60 + 30;

/**
 * Pas de réveil du lundi au vendredi de 00:00 à 06:30 (heure de Paris) : un réveil est un vrai message, qui peut démarrer
 * la fenêtre de 5 h. Encore ouverte à 06:00, elle empêcherait le « hello » de la démarrer à cette heure-là.
 */
export function isWakeQuietTime(now: Date): boolean {
  const t = parisTime(now);
  return t.weekday >= 1 && t.weekday <= 5 && t.minutes <= WAKE_QUIET_END_MINUTES;
}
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
  /** Demande à Claude Code de renouveler son jeton ; renvoie un message en cas d'échec. Absent = pas de réveil. */
  wake?: (profile: EngineProfile, signal: AbortSignal) => Promise<string | undefined>;
  /** Un travail Claude tourne-t-il sur ce compte ? Alors pas de réveil : ce travail renouvelle lui-même le jeton. */
  busy?: (profileId: string) => boolean;
};

export type ClaudeUsage = {
  /**
   * Relève un compte (ou tous les comptes Claude prêts). Respecte le cache de 60 s. Ne lève jamais d'erreur. Renvoie le
   * nombre de mesures enregistrées. `wake` autorise le réveil de Claude Code : relevés périodiques seulement (un
   * lancement ne doit pas l'attendre).
   */
  refresh(profileId?: string, options?: { wake?: boolean }): Promise<number>;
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
  const lastWake = new Map<string, number>();
  const waking = new Set<string>();
  /** Dernier échec de réveil journalisé par compte, effacé au relevé réussi suivant. */
  const wakeFailures = new Map<string, string>();
  const stopping = new AbortController();

  /** Une seule ligne de journal par compte tant que le message ne change pas (un relevé toutes les 5 min ne doit pas inonder). */
  const warn = (profile: EngineProfile, message: string) => {
    if (lastLogged.get(profile.id) === message) return;
    lastLogged.set(profile.id, message);
    deps.log(`Quotas Claude (${profile.id}) : ${message} Les mesures de Claude Code restent utilisées.`);
  };

  const canWake = (profileId: string) => {
    const last = lastWake.get(profileId);
    if (!deps.wake || stopping.signal.aborted || deps.busy?.(profileId) || isWakeQuietTime(new Date(now()))) return false;
    return last === undefined || now() - last >= CLAUDE_WAKE_EVERY_MS;
  };

  async function wake(profile: EngineProfile): Promise<string | undefined> {
    lastWake.set(profile.id, now());
    waking.add(profile.id);
    try {
      return await deps.wake!(profile, stopping.signal);
    } catch (e) {
      return e instanceof Error ? e.message : String(e);
    } finally {
      waking.delete(profile.id);
    }
  }

  const wakeFailed = (profile: EngineProfile, error: string | undefined, secrets: string[]) => {
    const detail = error ? ` (${redactSecrets(error, secrets).replace(/\s+/g, ' ').slice(0, 200)})` : '';
    const message = `le réveil de Claude Code n’a pas renouvelé le jeton expiré ou refusé${detail}.`;
    if (wakeFailures.get(profile.id) === message) return;
    wakeFailures.set(profile.id, message);
    deps.log(`Quotas Claude (${profile.id}) : ${message} Les mesures de Claude Code restent utilisées.`);
  };

  const callUsage = (token: string) =>
    (deps.fetch ?? fetch)(CLAUDE_USAGE_URL, {
      headers: {
        authorization: `Bearer ${token}`,
        'anthropic-beta': 'oauth-2025-04-20',
        accept: 'application/json',
        'user-agent': 'ia-master-moteur',
      },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

  async function readOne(profile: EngineProfile, allowWake: boolean): Promise<number> {
    /** Tous les jetons lus pendant ce relevé, à masquer dans les messages. */
    const secrets: string[] = [];
    const read = async () => {
      const c = await (deps.readCredentials ?? readCredentialsFile)(profile.id);
      if (c) secrets.push(c.accessToken);
      return c;
    };
    const expiresWithin = (c: OAuthCredentials, ms: number) => c.expiresAt !== null && c.expiresAt - now() <= ms;
    try {
      let credentials = await read();
      if (!credentials) {
        warn(profile, 'jeton illisible (pas de fichier d’identifiants dans le dossier du compte).');
        return 0;
      }
      let woken = false;
      if (allowWake && expiresWithin(credentials, CLAUDE_WAKE_MARGIN_MS) && canWake(profile.id)) {
        woken = true;
        const error = await wake(profile);
        credentials = (await read()) ?? credentials;
        if (expiresWithin(credentials, CLAUDE_WAKE_MARGIN_MS)) wakeFailed(profile, error, secrets);
      }
      if (expiresWithin(credentials, 0)) {
        // L'échec du réveil est déjà journalisé : pas de seconde ligne.
        if (!wakeFailures.has(profile.id)) warn(profile, 'jeton expiré (Claude Code le renouvelle à sa prochaine utilisation).');
        return 0;
      }
      let res = await callUsage(credentials.accessToken);
      if (res.status === 401 && allowWake && !woken && canWake(profile.id)) {
        await res.body?.cancel().catch(() => {});
        const error = await wake(profile);
        credentials = (await read()) ?? credentials;
        res = await callUsage(credentials.accessToken);
        if (res.status === 401) wakeFailed(profile, error, secrets);
      }
      if (!res.ok) {
        await res.body?.cancel().catch(() => {});
        if (!(res.status === 401 && wakeFailures.has(profile.id))) warn(profile, `l’adresse de relevé a répondu HTTP ${res.status}.`);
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
      wakeFailures.delete(profile.id);
      return saved;
    } catch (e) {
      // Le message peut citer l'en-tête ou l'adresse : le jeton est masqué avant toute écriture.
      warn(profile, `${redactSecrets(e instanceof Error ? e.message : String(e), secrets).slice(0, 200)}.`);
      return 0;
    }
  }

  function refreshOne(profile: EngineProfile, allowWake: boolean): Promise<number> {
    const running = inFlight.get(profile.id);
    // Un lancement n'attend pas la fin d'un réveil.
    if (running) return waking.has(profile.id) && !allowWake ? Promise.resolve(0) : running;
    const last = lastTry.get(profile.id);
    if (last !== undefined && now() - last < CLAUDE_USAGE_CACHE_MS) return Promise.resolve(0);
    lastTry.set(profile.id, now());
    const p = readOne(profile, allowWake).finally(() => inFlight.delete(profile.id));
    inFlight.set(profile.id, p);
    return p;
  }

  const refresh = async (profileId?: string, options: { wake?: boolean } = {}): Promise<number> => {
    const targets = deps.profiles().filter((p) => p.tool === 'claude' && p.ready && (!profileId || p.id === profileId));
    const counts = await Promise.all(targets.map((p) => refreshOne(p, options.wake === true)));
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
      const tick = () => void refresh(undefined, { wake: true });
      tick();
      const timer = setInterval(tick, CLAUDE_USAGE_EVERY_MS);
      return {
        stop: () => {
          clearInterval(timer);
          stopping.abort();
        },
      };
    },
  };
}
