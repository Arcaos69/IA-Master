// Produire une réponse : préparer le message, lancer l'outil officiel, écrire la réponse au fil de l'eau.
import { attachmentsInstruction, type ChatMessage, type EngineProfile, safeFileName } from '@ia-master/core';

import type { ToolEvent, Usage } from './events.ts';

export type MessagePatch = Partial<Omit<ChatMessage, 'id' | 'owner_id' | 'created_at' | 'updated_at'>>;

export type ChatInfo = {
  id: string;
  project_id: string | null;
  system_context: string;
  sessions: Record<string, string>;
  /** Niveau de réflexion demandé (conversation de pilotage : « high »). Absent sur une base plus ancienne. */
  effort?: string | null;
};

export interface JobStore {
  loadChat(chatId: string): Promise<ChatInfo>;
  /** Messages terminés de la discussion, du plus ancien au plus récent. */
  loadHistory(chatId: string): Promise<ChatMessage[]>;
  updateMessage(id: string, patch: MessagePatch): Promise<void>;
  saveSession(chatId: string, profileId: string, session: string): Promise<void>;
  /** Contenu d'une pièce jointe rangée dans l'espace privé. */
  downloadAttachment(path: string): Promise<Uint8Array>;
}

export type ToolRequest = {
  profile: EngineProfile;
  model: string | null;
  /** Niveau de réflexion (Claude Code : variable CLAUDE_CODE_EFFORT_LEVEL), ou null. */
  effort?: string | null;
  prompt: string;
  /** Contexte du projet ; seulement au début d'une conversation de l'outil. */
  systemContext: string | null;
  resume: string | null;
  cwd: string;
  signal: AbortSignal;
  onEvent: (e: ToolEvent) => void;
};

/** Lance l'outil ; renvoie une erreur lisible si l'outil a échoué sans évènement « final ». */
export type ToolRunner = (req: ToolRequest) => Promise<{ error?: string }>;

export type JobDeps = {
  store: JobStore;
  profiles: () => EngineProfile[];
  runTool: ToolRunner;
  workspace: (chat: ChatInfo) => string;
  /** Écrit un fichier (par défaut sur le disque ; remplaçable dans les tests). */
  writeFile?: (path: string, data: Uint8Array) => Promise<void>;
  flushEveryMs?: number;
  now?: () => number;
};

const MAX_TRANSCRIPT = 60_000;
/** Dossier, relatif au dossier de travail de l'IA, où le moteur dépose les pièces jointes. */
export const ATTACHMENTS_DIR = 'fichiers-joints';

function withAttachmentNames(m: ChatMessage): string {
  const names = (m.attachments ?? []).map((a) => a.name);
  const text = m.content.trim();
  if (names.length === 0) return text;
  return `${text}${text ? ' ' : ''}[fichiers joints : ${names.join(', ')}]`;
}

export function buildPrompt(history: ChatMessage[], hasSession: boolean): string {
  const lastUser = [...history].reverse().find((m) => m.role === 'user');
  const message = lastUser?.content ?? '';
  if (hasSession || !lastUser) return message;
  const earlier = history
    .slice(0, history.lastIndexOf(lastUser))
    .filter((m) => m.content.trim() || (m.attachments ?? []).length);
  if (earlier.length === 0) return message;
  let transcript = '';
  for (let i = earlier.length - 1; i >= 0; i--) {
    const m = earlier[i];
    const block = `${m.role === 'user' ? 'Antoine' : 'IA'} : ${withAttachmentNames(m)}\n\n`;
    if (transcript.length + block.length > MAX_TRANSCRIPT) break;
    transcript = block + transcript;
  }
  return `Voici le début de notre discussion, pour contexte :\n\n${transcript}---\nNouveau message d’Antoine :\n${message}`;
}

export async function processJob(job: ChatMessage, deps: JobDeps, signal: AbortSignal): Promise<void> {
  const { store } = deps;
  const now = deps.now ?? (() => Date.now());
  const profile = deps.profiles().find((p) => p.id === job.profile_id);
  if (!profile || !profile.ready) {
    await store.updateMessage(job.id, {
      status: 'error',
      error: profile
        ? `${profile.label} n’est pas prêt sur ton PC : ${profile.detail ?? 'vérifie le moteur.'}`
        : 'Cette IA n’est pas disponible sur ton PC. Choisis-en une autre.',
    });
    return;
  }

  const chat = await store.loadChat(job.chat_id);
  const history = (await store.loadHistory(job.chat_id)).filter((m) => m.id !== job.id && m.created_at <= job.created_at);
  let session: string | null = chat.sessions[profile.id] ?? null;
  const cwd = deps.workspace(chat);

  // Pièces jointes du dernier message : déposées dans le dossier de travail pour que l'IA les ouvre.
  let instruction = '';
  const lastUser = [...history].reverse().find((m) => m.role === 'user');
  const attachments = lastUser?.attachments ?? [];
  if (attachments.length) {
    const write =
      deps.writeFile ??
      (async (path: string, data: Uint8Array) => {
        await Deno.mkdir(path.slice(0, path.lastIndexOf('/')), { recursive: true });
        await Deno.writeFile(path, data);
      });
    const files: { localPath: string; name: string; type: string }[] = [];
    for (const [i, a] of attachments.entries()) {
      const localPath = `${ATTACHMENTS_DIR}/${lastUser!.id.slice(0, 8)}-${i + 1}-${safeFileName(a.name)}`;
      try {
        await write(`${cwd}/${localPath}`, await store.downloadAttachment(a.path));
      } catch (e) {
        await store.updateMessage(job.id, {
          status: 'error',
          error: `Impossible de récupérer « ${a.name} » : ${e instanceof Error ? e.message : e}`,
        });
        return;
      }
      files.push({ localPath, name: a.name, type: a.type });
    }
    instruction = attachmentsInstruction(files);
  }

  let content = '';
  let finalText: string | null = null;
  let finalError: string | undefined;
  let usage: Usage | undefined;
  let lastFlush = 0;
  let flushed = '';
  let flushing: Promise<void> = Promise.resolve();
  const flushEvery = deps.flushEveryMs ?? 400;

  const flush = (force = false) => {
    if (content === flushed) return;
    if (!force && now() - lastFlush < flushEvery) return;
    lastFlush = now();
    flushed = content;
    const snapshot = content;
    flushing = flushing.then(() => store.updateMessage(job.id, { content: snapshot })).catch(() => {});
  };

  const attempt = async (resume: string | null) => {
    content = '';
    finalText = null;
    finalError = undefined;
    const r = await deps.runTool({
      profile,
      model: job.model,
      effort: chat.effort ?? null,
      prompt: [buildPrompt(history, Boolean(resume)), instruction].filter(Boolean).join('\n\n'),
      systemContext: resume ? null : chat.system_context || null,
      resume,
      cwd,
      signal,
      onEvent: (e) => {
        if (e.kind === 'session') {
          if (e.id !== session) {
            session = e.id;
            store.saveSession(chat.id, profile.id, e.id).catch(() => {});
          }
        } else if (e.kind === 'delta') {
          content += e.text;
          flush();
        } else {
          finalText = e.text;
          finalError = e.error;
          usage = e.usage;
        }
      },
    });
    if (!finalError && finalText === null && r.error) finalError = r.error;
  };

  try {
    await attempt(session);
    // Conversation inconnue de l'outil (autre PC, données effacées) : on repart avec l'historique.
    if (finalError === 'SESSION_INTROUVABLE' && !signal.aborted) {
      session = null;
      await attempt(null);
    }
  } catch (e) {
    finalError = e instanceof Error ? e.message : String(e);
  }

  await flushing;
  if (signal.aborted) {
    await store.updateMessage(job.id, { status: 'cancelled', content: content || '' });
    return;
  }
  if (finalError) {
    await store.updateMessage(job.id, {
      status: 'error',
      content,
      error: finalError === 'SESSION_INTROUVABLE' ? 'La conversation n’a pas pu reprendre.' : finalError,
      usage: usage ?? null,
    });
    return;
  }
  const text = (finalText as string | null) || content;
  await store.updateMessage(job.id, {
    status: 'done',
    content: text || '(réponse vide)',
    error: null,
    usage: usage ?? null,
  });
}
