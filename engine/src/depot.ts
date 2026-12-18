// Code du dépôt GitHub pour la conversation de pilotage : une copie en LECTURE dans le dossier « depot/ » du dossier
// de travail du projet. Claude Code la lit avec Read, Grep et Glob (il n'a ni Bash, ni Edit, ni Write : voir tools/claude.ts).
// Gemini (Antigravity) la lit seulement si le serveur lui impose des options de lecture seule (voir tools/antigravity.ts).
//
// Comment le jeton reste protégé :
//   - le moteur ne reçoit JAMAIS le jeton GitHub d'Antoine. Il reste dans Vault, côté fonction « github » ;
//   - la fonction lui donne seulement l'adresse TEMPORAIRE (5 minutes, ce dépôt, lecture) d'une archive de la branche
//     par défaut, que le moteur télécharge sans en-tête d'autorisation et décompresse dans un dossier à part ;
//   - cette adresse n'est ni écrite sur le disque, ni journalisée, ni donnée à l'IA (tout passe par redact) ;
//   - l'archive n'a pas de dossier .git : aucun jeton, aucune URL de remote à laisser sur le disque.
import {
  buildPilotCodeNote,
  type EngineProfile,
  type GithubActivity,
  parseRepoUrl,
  PILOT_CODE_DIR,
  type PilotCodeState,
  repoFullName,
} from '@ia-master/core';

import { join } from './config.ts';
import type { ChatInfo } from './job.ts';
import { resolveCommand } from './process.ts';
import { antigravityReadOnlyArgs } from './tools/antigravity.ts';
import { redact, safeError } from './redact.ts';
import type { Db } from './supabase.ts';

/** Au-delà, l'archive n'est pas téléchargée (la fonction « github » refuse déjà les très gros dépôts). */
export const MAX_ARCHIVE_BYTES = 150 * 1024 * 1024;
/** Taille maximale du code décompressé (protège le disque du serveur). */
export const MAX_EXTRACTED_BYTES = 1024 * 1024 * 1024;
export const MAX_FILES = 150_000;
/** Une copie plus récente que ça est réutilisée (plusieurs messages de suite = un seul téléchargement). */
export const REFRESH_MS = 10 * 60_000;
const MARKER = '.depot-ia-master.json';
const ARCHIVE_HOST = 'codeload.github.com';

// ---------------------------------------------------------------------------
// Appel de la fonction « github »
// ---------------------------------------------------------------------------

export type GithubReply =
  | { ok: true; data: Record<string, unknown> }
  | { ok: false; code: string; message: string };

/** Appelle la fonction Edge « github » avec la session d'Antoine (la même que celle de l'app). */
export type GithubCall = (body: Record<string, unknown>) => Promise<GithubReply>;

export function githubCaller(db: Db): GithubCall {
  return async (body) => {
    const { data, error } = await db.functions.invoke('github', { body });
    if (!error) return { ok: true, data: (data ?? {}) as Record<string, unknown> };
    const detail = await (error as { context?: Response }).context?.json?.().catch(() => null);
    return {
      ok: false,
      code: typeof detail?.code === 'string' ? detail.code : 'network',
      message: typeof detail?.error === 'string' ? detail.error : 'GitHub est injoignable.',
    };
  };
}

// ---------------------------------------------------------------------------
// Téléchargement et décompression
// ---------------------------------------------------------------------------

/** Arguments de tar, lancé dans le dossier temporaire (chemins relatifs : aucune lettre de lecteur Windows). */
export function buildTarArgs(): string[] {
  return ['-xzf', 'archive.tar.gz', '-C', 'out', '--strip-components=1', '--no-same-owner'];
}

/** Seule l'adresse temporaire de GitHub est acceptée : https, codeload.github.com. */
export function checkArchiveUrl(value: unknown): URL {
  let url: URL;
  try {
    url = new URL(typeof value === 'string' ? value : '');
  } catch {
    throw new Error('adresse d’archive invalide');
  }
  if (url.protocol !== 'https:' || url.hostname !== ARCHIVE_HOST || url.username || url.password) {
    throw new Error('adresse d’archive refusée (ce n’est pas celle de GitHub)');
  }
  return url;
}

async function download(fetcher: typeof fetch, url: URL, file: string, maxBytes: number): Promise<void> {
  // Aucune redirection suivie : l'adresse (qui contient un jeton temporaire) ne doit jamais partir ailleurs.
  const res = await fetcher(url, {
    redirect: 'error',
    headers: { 'User-Agent': 'IA-Master' },
    signal: AbortSignal.timeout(180_000),
  });
  if (!res.ok || !res.body) {
    await res.body?.cancel();
    throw new Error(`GitHub a refusé le téléchargement (${res.status})`);
  }
  const length = Number(res.headers.get('content-length') ?? 0);
  if (length > maxBytes) {
    await res.body.cancel();
    throw new Error(`archive trop grosse (${Math.round(length / 1024 / 1024)} Mo)`);
  }
  const out = await Deno.open(file, { write: true, create: true, truncate: true });
  let total = 0;
  try {
    for await (const chunk of res.body) {
      total += chunk.length;
      if (total > maxBytes) throw new Error(`archive trop grosse (plus de ${Math.round(maxBytes / 1024 / 1024)} Mo)`);
      let written = 0;
      while (written < chunk.length) written += await out.write(chunk.subarray(written));
    }
  } finally {
    out.close();
  }
}

/** Décompresse l'archive (« archive.tar.gz » dans `dir`) dans `dir/out`, sans le dossier de tête. */
export type Extractor = (dir: string) => Promise<void>;

export const tarExtract: Extractor = async (dir) => {
  const tar = resolveCommand('tar')?.path ?? 'tar';
  const env: Record<string, string> = { PATH: Deno.env.get('PATH') ?? Deno.env.get('Path') ?? '' };
  for (const key of ['SystemRoot', 'TEMP', 'TMP']) {
    const v = Deno.env.get(key);
    if (v) env[key] = v;
  }
  const out = await new Deno.Command(tar, {
    args: buildTarArgs(),
    cwd: dir,
    env,
    clearEnv: true,
    stdin: 'null',
    stdout: 'null',
    stderr: 'piped',
    signal: AbortSignal.timeout(120_000),
  }).output();
  if (!out.success) throw new Error(`décompression impossible : ${safeError(new TextDecoder().decode(out.stderr))}`);
};

/**
 * Retire tout ce qui n'est pas un fichier ou un dossier ordinaire (liens symboliques surtout : ils pourraient
 * pointer vers un fichier du serveur), et refuse un dossier démesuré. Renvoie le nombre de fichiers gardés.
 */
export async function sanitizeTree(root: string): Promise<number> {
  let files = 0;
  let bytes = 0;
  const walk = async (dir: string) => {
    for await (const entry of Deno.readDir(dir)) {
      const path = join(dir, entry.name);
      const info = await Deno.lstat(path);
      if (info.isSymlink || (!info.isFile && !info.isDirectory)) {
        await Deno.remove(path);
      } else if (info.isDirectory) {
        await walk(path);
      } else {
        files++;
        bytes += info.size;
        if (files > MAX_FILES || bytes > MAX_EXTRACTED_BYTES) throw new Error('dépôt trop gros pour être décompressé');
      }
    }
  };
  await walk(root);
  return files;
}

// ---------------------------------------------------------------------------
// Mise à jour du dossier depot/
// ---------------------------------------------------------------------------

export type SyncResult =
  | { ok: true; syncedAt: number; reused: boolean }
  | { ok: false; reason: string; staleCopy: boolean };

export type SyncDeps = {
  /** Demande à la fonction « github » l'adresse temporaire de l'archive. */
  archive: () => Promise<{ url: string; branch: string }>;
  fetch?: typeof fetch;
  extract?: Extractor;
  now?: () => number;
  refreshMs?: number;
  maxArchiveBytes?: number;
};

// Un seul téléchargement à la fois par dossier de travail (plusieurs discussions du même projet).
const locks = new Map<string, Promise<unknown>>();

async function exists(path: string): Promise<boolean> {
  try {
    await Deno.stat(path);
    return true;
  } catch {
    return false;
  }
}

async function readMarker(path: string): Promise<{ repo: string; at: number } | null> {
  try {
    const m = JSON.parse(await Deno.readTextFile(path));
    return typeof m?.repo === 'string' && typeof m?.at === 'number' ? m : null;
  } catch {
    return null;
  }
}

/**
 * Met à jour `<workspace>/depot/` avec la branche par défaut du dépôt. La copie est faite dans un dossier temporaire
 * puis échangée d'un coup : un échec laisse l'ancienne copie (signalée comme possiblement périmée).
 */
export function syncDepot(workspace: string, repo: string, deps: SyncDeps): Promise<SyncResult> {
  const run = async (): Promise<SyncResult> => {
    const now = (deps.now ?? Date.now)();
    const depot = join(workspace, PILOT_CODE_DIR);
    const marker = join(workspace, MARKER);
    const known = await readMarker(marker);
    const present = await exists(depot);
    if (present && known?.repo === repo && now - known.at < (deps.refreshMs ?? REFRESH_MS)) {
      return { ok: true, syncedAt: known.at, reused: true };
    }

    const tmp = join(workspace, `.depot-tmp-${crypto.randomUUID()}`);
    try {
      const { url } = await deps.archive();
      const checked = checkArchiveUrl(url);
      await Deno.mkdir(join(tmp, 'out'), { recursive: true });
      await download(deps.fetch ?? fetch, checked, join(tmp, 'archive.tar.gz'), deps.maxArchiveBytes ?? MAX_ARCHIVE_BYTES);
      await (deps.extract ?? tarExtract)(tmp);
      const files = await sanitizeTree(join(tmp, 'out'));
      if (files === 0) throw new Error('le dépôt est vide');
      await Deno.remove(depot, { recursive: true }).catch(() => {});
      await Deno.rename(join(tmp, 'out'), depot);
      await Deno.writeTextFile(marker, JSON.stringify({ v: 1, repo, at: now }));
      return { ok: true, syncedAt: now, reused: false };
    } catch (e) {
      return { ok: false, reason: safeError(e, 200), staleCopy: present };
    } finally {
      await Deno.remove(tmp, { recursive: true }).catch(() => {});
    }
  };
  const previous = locks.get(workspace) ?? Promise.resolve();
  const next = previous.then(run, run);
  locks.set(workspace, next);
  return next.finally(() => {
    if (locks.get(workspace) === next) locks.delete(workspace);
  });
}

// ---------------------------------------------------------------------------
// Note donnée au pilote à chaque message
// ---------------------------------------------------------------------------

export type PilotCodeDeps = {
  chat: ChatInfo;
  profile: EngineProfile;
  /** Dossier de travail de la discussion. */
  cwd: string;
  github: GithubCall;
  loadRepoUrl: (projectId: string) => Promise<string>;
  log: (message: string) => void;
  sync?: (workspace: string, repo: string, deps: SyncDeps) => Promise<SyncResult>;
  syncDeps?: Omit<SyncDeps, 'archive'>;
  now?: () => Date;
};

export const NOT_CONNECTED = new Set(['not_connected', 'reconnect']);

/**
 * Prépare le code du dépôt pour la conversation de pilotage et renvoie la note à joindre au message :
 * où est le code (lecture seule), l'activité récente (commits, PR, CI), ou pourquoi il n'est pas là.
 * Renvoie null quand il n'y a rien à dire (autre discussion, outil autre que Claude Code, projet sans dépôt GitHub).
 */
/** Note du Master quand le projet n'a pas (ou pas encore) de dépôt GitHub relié. */
export const MASTER_NO_REPO_NOTE =
  '## Code du projet\nAucun dépôt GitHub n’est relié à ce projet : le dossier depot/ est vide et aucun chantier ne peut ' +
  'être lancé. Demande à Antoine de choisir le dépôt dans les infos du projet (carte « GitHub »), et de connecter GitHub ' +
  'dans Réglages si ce n’est pas fait.';

/**
 * Note du Master quand son IA ne peut pas lire le dossier du code (Groq, OpenRouter, et Gemini sans options de lecture seule) : il écrit quand même des
 * prompts de chantier complets, à partir de la conversation et de l'état des chantiers. Elle remplace la phrase du
 * contexte qui parle du dossier depot/.
 */
export const MASTER_NO_CODE_ACCESS_NOTE =
  '## Code du projet\nTu ne peux PAS lire le code du projet : ton IA n’a pas accès aux fichiers, et il n’y a pas de dossier ' +
  'depot/ pour toi (ignore la phrase du contexte qui en parle). N’invente jamais le contenu d’un fichier et ne dis pas que ' +
  'tu l’as lu. Écris quand même des prompts de chantier complets, à partir de ce qu’Antoine t’a dit et de l’état des ' +
  'chantiers : l’objectif, le contexte, les contraintes, les critères de fin et les commandes de vérification ; dis à ' +
  'Claude Code de commencer par lire lui-même le code concerné pour trouver les bons fichiers. Si une information sur le ' +
  'code te manque et que ça compte, demande-la à Antoine.';

/**
 * Outils qui lisent le dossier depot/ : Claude Code (Read, Grep, Glob : aucune écriture possible) et Gemini SEULEMENT si
 * le serveur lui impose des options de lecture seule (IA_MASTER_AGY_READONLY_ARGS non vide). Sans elles, Antigravity
 * pourrait écrire ou lancer des commandes à partir de texte venu du dépôt : il garde alors le comportement d'avant.
 */
export function readsPilotCode(tool: string, geminiReadOnlyArgs: string[] = antigravityReadOnlyArgs()): boolean {
  return tool === 'claude' || (tool === 'antigravity' && geminiReadOnlyArgs.length > 0);
}

/** Consigne ajoutée à la note de Gemini : lire pour de vrai, sans rien modifier ni inventer. */
export const GEMINI_CODE_READING_NOTE =
  'Tu lis le code avec tes outils de lecture (lister un dossier, ouvrir un fichier, chercher dans les fichiers), uniquement ' +
  'dans le dossier depot/ du dossier courant. Ouvre le fichier avant d’en parler : n’invente jamais son contenu, et si tu ' +
  'ne l’as pas lu ou ne le trouves pas, dis-le. Tu ne modifies, ne crées et ne supprimes aucun fichier, tu ne lances aucune ' +
  'commande : depot/ est une copie en lecture seule.';

export async function preparePilotCode(o: PilotCodeDeps): Promise<string | null> {
  const master = o.chat.kind === 'master';
  // Claude Code (Read, Grep, Glob) et Gemini (options de lecture seule du lanceur) reçoivent le code. Les autres IA du
  // Master (Groq, OpenRouter) ne le reçoivent pas, et le savent.
  if (master && !readsPilotCode(o.profile.tool)) return MASTER_NO_CODE_ACCESS_NOTE;
  if ((o.chat.kind !== 'pilot' && !master) || !readsPilotCode(o.profile.tool) || !o.chat.project_id) return null;
  const ref = parseRepoUrl(await o.loadRepoUrl(o.chat.project_id).catch(() => ''));
  // Le Master doit savoir pourquoi il n'a pas le code, pour le dire à Antoine au lieu de chercher ailleurs.
  if (!ref) return master ? MASTER_NO_REPO_NOTE : null;
  const repo = repoFullName(ref);
  const now = o.now?.() ?? new Date();
  const gemini = o.profile.tool === 'antigravity';
  const note = (state: PilotCodeState) => {
    const text = buildPilotCodeNote(
      repo,
      state,
      now,
      master ? 'Le code ne se change que par les chantiers que tu lances (bloc « chantier » ou « corriger »), jamais directement.' : undefined,
    );
    // Gemini lit avec ses propres outils : la consigne n'a de sens que s'il y a un dossier depot/ à lire.
    const hasCode = state.kind === 'ready' || (state.kind === 'no_code' && state.staleCopy);
    return gemini && hasCode ? `${text}\n${GEMINI_CODE_READING_NOTE}` : text;
  };

  const reply = await o.github({ action: 'activity', repo });
  if (!reply.ok) {
    if (NOT_CONNECTED.has(reply.code)) return note({ kind: 'not_connected' });
    o.log(`↳ GitHub (${repo}) : ${safeError(reply.message, 160)}`);
    return note({ kind: 'unavailable', reason: reply.message });
  }
  const activity = (reply.data.activity ?? null) as GithubActivity | null;

  const sync = await (o.sync ?? syncDepot)(o.cwd, repo, {
    ...o.syncDeps,
    archive: async () => {
      const archive = await o.github({ action: 'archive', repo });
      if (!archive.ok) throw new Error(archive.message);
      return { url: String(archive.data.url ?? ''), branch: String(archive.data.branch ?? '') };
    },
  });
  if (sync.ok) {
    o.log(`↳ Code de ${repo} ${sync.reused ? 'déjà à jour' : 'récupéré'} dans ${PILOT_CODE_DIR}/`);
    return note({ kind: 'ready', activity, syncedAt: new Date(sync.syncedAt).toISOString() });
  }
  o.log(`↳ Code de ${repo} non récupéré : ${redact(sync.reason)}`);
  return note({ kind: 'no_code', activity, reason: sync.reason, staleCopy: sync.staleCopy });
}
