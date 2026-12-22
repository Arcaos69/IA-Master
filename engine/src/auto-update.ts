// Mise à jour automatique du serveur (mode serveur seulement) : quand un moteur plus récent est publié et que
// rien ne tourne, le moteur redémarre ; le service systemd le relance avec la dernière version. Claude Code
// est aussi remis à jour de temps en temps, sans redémarrage. Antoine n'a aucun accès terminal au serveur.
import { dataDir, join } from './config.ts';
import type { Db } from './supabase.ts';

export const FIRST_CHECK_MS = 10 * 60_000;
export const CHECK_EVERY_MS = 30 * 60_000;
export const CLAUDE_EVERY_MS = 6 * 3_600_000;
/** Délai minimal entre deux redémarrages pour la même version publiée (téléchargement raté = pas de boucle). */
export const RETRY_SAME_VERSION_MS = 6 * 3_600_000;

/** « 1.0.42 » → [1, 0, 42] ; null si ce n'est pas un numéro de version. */
export function parseVersion(text: string): number[] | null {
  const t = text.trim();
  return /^\d+(\.\d+){0,3}$/.test(t) ? t.split('.').map(Number) : null;
}

/** Vrai si `published` est strictement plus récent que `current` (comparaison des nombres, pas des chaînes). */
export function isNewer(published: string, current: string): boolean {
  const a = parseVersion(published);
  const b = parseVersion(current);
  if (!a || !b) return false;
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d !== 0) return d > 0;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Dernière tentative de redémarrage, gardée sur le disque (fichier à part, à côté de moteur.json)
// ---------------------------------------------------------------------------

export type AttemptState = { version: string; at: number };
export type AutoUpdateState = { load: () => AttemptState | null; save: (s: AttemptState) => void };

export function fileAutoUpdateState(path: string = join(dataDir(), 'mise-a-jour.json')): AutoUpdateState {
  return {
    load() {
      try {
        const s = JSON.parse(Deno.readTextFileSync(path));
        return typeof s.version === 'string' && typeof s.at === 'number' ? { version: s.version, at: s.at } : null;
      } catch {
        return null;
      }
    },
    save(s) {
      Deno.mkdirSync(dataDir(), { recursive: true });
      const tmp = `${path}.tmp`;
      Deno.writeTextFileSync(tmp, JSON.stringify(s));
      Deno.renameSync(tmp, path);
    },
  };
}

// ---------------------------------------------------------------------------
// « Libre » : rien ne tourne
// ---------------------------------------------------------------------------

/**
 * Le moteur est libre si aucun chantier ne tourne, aucune réponse de chat n'est en cours ou en attente pour lui,
 * et aucune commande (appairage, connexion, ajout d'IA…) n'est en cours. Une fusion qui attend la CI n'empêche pas :
 * recover() la reprend après le redémarrage. Doute ou erreur de lecture = occupé.
 */
export async function engineIsFree(o: { db: Db; engineId: string; runningIds: () => string[]; inFlight?: () => number }): Promise<boolean> {
  try {
    if (o.runningIds().length > 0 || (o.inFlight?.() ?? 0) > 0) return false;
    const [chats, commands] = await Promise.all([
      o.db.from('chat_messages').select('id').eq('engine_id', o.engineId).in('status', ['pending', 'running', 'cancel_requested']).limit(1),
      o.db.from('engine_commands').select('id').eq('engine_id', o.engineId).in('status', ['pending', 'running', 'waiting_code', 'code_sent']).limit(1),
    ]);
    if (chats.error || commands.error) return false;
    return (chats.data?.length ?? 1) === 0 && (commands.data?.length ?? 1) === 0;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Boucle
// ---------------------------------------------------------------------------

export type AutoUpdateDeps = {
  /** Version de ce moteur (BUILD_INFO.version). */
  currentVersion: string;
  /** Texte de version.txt publié ; lève une erreur si illisible. */
  fetchVersion: () => Promise<string>;
  isFree: () => Promise<boolean>;
  restart: () => void;
  /** Met Claude Code à jour ; renvoie vrai si sa version a changé. */
  updateClaude: () => Promise<boolean>;
  /** Relance la détection des profils après un changement de version de Claude Code. */
  redetect: () => Promise<unknown>;
  state: AutoUpdateState;
  log: (msg: string) => void;
  now?: () => number;
};

/** Un passage de vérification. Ne lève jamais d'erreur. `ctx` garde ce qui doit survivre d'un passage à l'autre. */
export type AutoUpdateCtx = { lastClaudeAt: number; fetchFailed: boolean };

export async function autoUpdateTick(d: AutoUpdateDeps, ctx: AutoUpdateCtx): Promise<'restart' | 'none'> {
  const now = d.now ?? Date.now;
  try {
    let published: string | null = null;
    try {
      published = (await d.fetchVersion()).trim();
      ctx.fetchFailed = false;
    } catch (e) {
      if (!ctx.fetchFailed) d.log(`Mise à jour automatique : version publiée illisible (${e instanceof Error ? e.message : e}).`);
      ctx.fetchFailed = true;
    }

    if (published && isNewer(published, d.currentVersion)) {
      const last = d.state.load();
      const tooSoon = last !== null && last.version === published && now() - last.at < RETRY_SAME_VERSION_MS;
      if (!tooSoon && (await d.isFree()) && (await d.isFree())) {
        d.log(`Nouveau moteur ${published} disponible, redémarrage (rien ne tourne).`);
        d.state.save({ version: published, at: now() });
        d.restart();
        return 'restart';
      }
    }

    if (now() - ctx.lastClaudeAt >= CLAUDE_EVERY_MS && (await d.isFree())) {
      ctx.lastClaudeAt = now();
      if (await d.updateClaude()) await d.redetect();
    }
  } catch (e) {
    d.log(`Mise à jour automatique : ${e instanceof Error ? e.message : e}`);
  }
  return 'none';
}

/** Lance la boucle : premier passage 10 min après le démarrage, puis toutes les 30 min. Inactif hors mode serveur. */
export function startAutoUpdate(d: AutoUpdateDeps, mode: 'server' | 'desktop' = 'server'): { stop: () => void } {
  if (mode !== 'server') return { stop: () => {} };
  const ctx: AutoUpdateCtx = { lastClaudeAt: (d.now ?? Date.now)(), fetchFailed: false };
  let busy = false;
  let stopped = false;
  const tick = async () => {
    if (busy || stopped) return;
    busy = true;
    try {
      await autoUpdateTick(d, ctx);
    } finally {
      busy = false;
    }
  };
  let timer: ReturnType<typeof setInterval> | undefined;
  const first = setTimeout(() => {
    tick();
    timer = setInterval(tick, CHECK_EVERY_MS);
  }, FIRST_CHECK_MS);
  return {
    stop() {
      stopped = true;
      clearTimeout(first);
      if (timer !== undefined) clearInterval(timer);
    },
  };
}

/** Lit version.txt dans le stockage public « moteur » de Supabase. */
export async function fetchPublishedVersion(supabaseUrl: string, fetchImpl: typeof fetch = fetch): Promise<string> {
  const res = await fetchImpl(`${supabaseUrl.replace(/\/$/, '')}/storage/v1/object/public/moteur/version.txt`, {
    signal: AbortSignal.timeout(30_000),
    headers: { 'cache-control': 'no-cache' },
  });
  if (!res.ok) {
    await res.body?.cancel();
    throw new Error(`HTTP ${res.status}`);
  }
  return (await res.text()).slice(0, 100);
}
