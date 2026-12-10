// Produire une réponse : préparer le message, lancer l'outil officiel, écrire la réponse au fil de l'eau.
import {
  attachmentsInstruction,
  type ChatMessage,
  type EngineProfile,
  MASTER_SESSION_MAX_TOKENS,
  masterEffortFor,
  safeFileName,
  shortProfileLabel,
} from '@ia-master/core';

import type { ToolEvent, Usage } from './events.ts';
import { type QuotaWrite, quotaFromLimit } from './quotas.ts';
import { isClaudeLimitError } from './tools/claude.ts';

export type MessagePatch = Partial<Omit<ChatMessage, 'id' | 'owner_id' | 'created_at' | 'updated_at'>>;

export type ChatInfo = {
  id: string;
  project_id: string | null;
  system_context: string;
  sessions: Record<string, string>;
  /** Niveau de réflexion demandé (conversation de pilotage : « high »). Absent sur une base plus ancienne. */
  effort?: string | null;
  /**
   * « free » (discussion libre), « pilot » (ancien pilotage d'une partie), « master » (le Master du projet) ou
   * « worker » (session Claude Code d'un chantier). Absent sur une base plus ancienne.
   */
  kind?: string | null;
};

export interface JobStore {
  loadChat(chatId: string): Promise<ChatInfo>;
  /** Messages terminés de la discussion, du plus ancien au plus récent. */
  loadHistory(chatId: string): Promise<ChatMessage[]>;
  updateMessage(id: string, patch: MessagePatch): Promise<void>;
  saveSession(chatId: string, profileId: string, session: string): Promise<void>;
  /** Enregistre la dernière mesure d'une limite d'abonnement (une ligne par compte et par fenêtre). */
  saveQuota(quota: QuotaWrite): Promise<void>;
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
  /** worker : session de travail d'un chantier (permissions d'écriture, environnement propre). Défaut : discussion. */
  mode?: 'chat' | 'worker';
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
  /** Consigne du moteur placée avant le message (chantier : fusion de la branche par défaut). */
  promptPrefix?: string;
  /**
   * Conversation de pilotage : prépare le code du dépôt GitHub (dossier depot/, lecture seule) et renvoie la note
   * à joindre au message, ou null. Un échec ne bloque jamais la réponse.
   */
  pilotCode?: (chat: ChatInfo, profile: EngineProfile, cwd: string) => Promise<string | null>;
  /** Conversation du Master : état automatique des chantiers, joint à chaque message (ils avancent sans lui). */
  masterNote?: (chat: ChatInfo) => Promise<string | null>;
  /**
   * Après une réponse terminée : le Master exécute ses blocs d'action (chantier, corriger, fusionner…).
   * Une erreur ici n'abîme jamais la réponse déjà enregistrée.
   */
  afterReply?: (chat: ChatInfo, job: ChatMessage, text: string) => Promise<void>;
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

/** Autre compte Claude prêt pour reprendre la demande quand la limite du compte choisi est atteinte (jamais Gemini). */
export function pickFallbackProfile(profiles: EngineProfile[], current: EngineProfile): EngineProfile | null {
  if (current.tool !== 'claude') return null;
  return profiles.find((p) => p.tool === 'claude' && p.ready && p.id !== current.id) ?? null;
}

export function failoverNotice(from: EngineProfile, to: EngineProfile): string {
  return `Limite atteinte sur ${shortProfileLabel(from.label)} : réponse faite avec ${shortProfileLabel(to.label)}.`;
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
  const session: string | null = masterSessionTooBig(chat, history) ? null : (chat.sessions[profile.id] ?? null);
  // Master : Opus effort élevé pour les messages d'Antoine, Sonnet effort moyen pour ses réactions automatiques.
  const effort = chat.kind === 'master' ? masterEffortFor(job.model) : (chat.effort ?? null);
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

  // Pilotage : le code du dépôt (si GitHub est connecté) et l'activité récente, mis à jour avant chaque réponse.
  let codeNote = '';
  if (deps.pilotCode && (chat.kind === 'pilot' || chat.kind === 'master')) {
    try {
      codeNote = (await deps.pilotCode(chat, profile, cwd)) ?? '';
    } catch {
      // Le code du dépôt est un plus : sans lui, le pilote répond quand même.
    }
  }
  let stateNote = '';
  if (deps.masterNote && chat.kind === 'master') {
    try {
      stateNote = (await deps.masterNote(chat)) ?? '';
    } catch {
      // Sans l'état, le Master répond quand même (il le relira au prochain message).
    }
  }

  let content = '';
  let newBlock = false;
  let finalText: string | null = null;
  let finalError: string | undefined;
  let usage: Usage | undefined;
  /** Une limite d'abonnement « rejected » a été signalée par l'outil pendant la tentative en cours. */
  let limitRejected = false;
  let lastFlush = 0;
  let flushed = '';
  let flushing: Promise<void> = Promise.resolve();
  const flushEvery = deps.flushEveryMs ?? 250;

  const flush = (force = false) => {
    if (content === flushed) return;
    if (!force && now() - lastFlush < flushEvery) return;
    lastFlush = now();
    flushed = content;
    const snapshot = content;
    flushing = flushing.then(() => store.updateMessage(job.id, { content: snapshot })).catch(() => {});
  };

  const attempt = async (who: EngineProfile, resume: string | null) => {
    content = '';
    newBlock = false;
    finalText = null;
    finalError = undefined;
    usage = undefined;
    limitRejected = false;
    let current = resume;
    const r = await deps.runTool({
      profile: who,
      model: job.model,
      effort,
      prompt: [deps.promptPrefix, buildPrompt(history, Boolean(resume)), instruction, codeNote, stateNote].filter(Boolean).join('\n\n'),
      systemContext: resume ? null : chat.system_context || null,
      resume,
      cwd,
      mode: chat.kind === 'worker' ? 'worker' : 'chat',
      signal,
      onEvent: (e) => {
        if (e.kind === 'session') {
          if (e.id !== current) {
            current = e.id;
            store.saveSession(chat.id, who.id, e.id).catch(() => {});
          }
        } else if (e.kind === 'break') {
          newBlock = content.length > 0;
        } else if (e.kind === 'delta') {
          // Plusieurs blocs de texte (le Master écrit, lit un fichier, puis reprend) : une ligne vide entre eux.
          if (newBlock && e.text) {
            if (!content.endsWith('\n\n')) content += content.endsWith('\n') ? '\n' : '\n\n';
            newBlock = false;
          }
          content += e.text;
          flush();
        } else if (e.kind === 'limit') {
          const quota = quotaFromLimit(who, e);
          if (quota) store.saveQuota(quota).catch(() => {});
          // Le crédit supplémentaire (« overage ») refusé ne bloque pas l'abonnement lui-même.
          if (e.status === 'rejected' && e.window !== 'overage') limitRejected = true;
        } else {
          finalText = e.text;
          finalError = e.error;
          usage = e.usage;
        }
      },
    });
    if (!finalError && finalText === null && r.error) finalError = r.error;
  };

  /**
   * La limite du compte Claude est atteinte : même demande, une seule fois, sur un autre compte Claude prêt.
   * Sans session (l'historique part en transcript) mais avec le même modèle et le même effort.
   * Renvoie le compte qui a répondu, ou null (pas d'autre compte, ou il a échoué aussi) : l'erreur d'origine est alors gardée.
   */
  const failover = async (): Promise<{ profile: EngineProfile; notice: string } | null> => {
    const other = pickFallbackProfile(deps.profiles(), profile);
    if (!other) return null;
    const first = { content, error: finalError, usage };
    const notice = failoverNotice(profile, other);
    await flushing;
    try {
      await store.updateMessage(job.id, { profile_id: other.id, notice, content: '', error: null });
    } catch {
      return null;
    }
    try {
      await attempt(other, null);
    } catch (e) {
      finalError = e instanceof Error ? e.message : String(e);
    }
    if (signal.aborted) return { profile: other, notice };
    if (!finalError) return { profile: other, notice };
    // L'autre compte n'a pas répondu non plus : retour à l'état d'origine.
    await flushing;
    content = first.content;
    finalText = null;
    finalError = first.error;
    usage = first.usage;
    await store.updateMessage(job.id, { profile_id: profile.id, notice: null, content: first.content }).catch(() => {});
    return null;
  };

  let answeredBy: { profile: EngineProfile; notice: string } | null = null;
  try {
    await attempt(profile, session);
    // Conversation inconnue de l'outil (autre PC, données effacées) : on repart avec l'historique.
    if (finalError === 'SESSION_INTROUVABLE' && !signal.aborted) {
      await attempt(profile, null);
    }
    if (finalError && !signal.aborted && (limitRejected || isClaudeLimitError(finalError))) {
      answeredBy = await failover();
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
  const text = finalReply(content, finalText as string | null);
  await store.updateMessage(job.id, {
    status: 'done',
    content: text || '(réponse vide)',
    error: null,
    usage: usage ?? null,
    ...(answeredBy ? { profile_id: answeredBy.profile.id, notice: answeredBy.notice } : {}),
  });
  if (deps.afterReply && chat.kind === 'master' && text) {
    try {
      await deps.afterReply(chat, job, text);
    } catch {
      // Les actions ont leur propre compte rendu (message.actions) : la réponse reste enregistrée quoi qu'il arrive.
    }
  }
}

/**
 * Texte final d'une réponse. Claude Code ne renvoie dans « result » que le DERNIER bloc de texte : quand l'IA a écrit,
 * utilisé un outil (lecture du dépôt…), puis repris, le début disparaissait de la réponse enregistrée (« message coupé »).
 * On garde donc le texte reçu au fil de l'eau s'il contient la réponse finale ; sinon (outil qui ne diffuse pas, ou texte
 * différent), la réponse finale de l'outil.
 */
export function finalReply(streamed: string, final: string | null): string {
  const f = (final ?? '').trim();
  if (!streamed.trim()) return final ?? '';
  if (!f || streamed.includes(f)) return streamed;
  return final ?? '';
}

/**
 * La session du Master a trop grossi : la dernière réponse a relu plus de MASTER_SESSION_MAX_TOKENS jetons (tout
 * l'historique et les fichiers déjà ouverts, à chaque message). On repart sans session : le contexte du projet et la fin
 * de la discussion suffisent, et chaque message coûte de nouveau peu.
 */
export function masterSessionTooBig(chat: Pick<ChatInfo, 'kind'>, history: readonly ChatMessage[]): boolean {
  if (chat.kind !== 'master') return false;
  const last = [...history].reverse().find((m) => m.role === 'assistant' && m.status === 'done' && m.usage);
  return (last?.usage?.input_tokens ?? 0) > MASTER_SESSION_MAX_TOKENS;
}
