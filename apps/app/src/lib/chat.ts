// Discussions avec les IA via le moteur local (programme IA Master sur le PC d'Antoine).
import {
  ATTACHMENTS_BUCKET,
  attachmentPath,
  attachmentProblem,
  type Attachment,
  buildMasterContext,
  buildProjectContext,
  buildTaskPrompt,
  chatPath,
  chatTitleFrom,
  type Chat,
  type ChatMessage,
  type Engine,
  MASTER_MODEL,
  masterEffortFor,
  masterTitle,
  savedChoice,
} from '@ia-master/core';

import { getAiChoice } from '@/lib/ai-choices';
import { getProject, getTask, listNotes, listTasks } from '@/lib/data';
import { supabase } from '@/lib/supabase';

function client() {
  if (!supabase) throw new Error('Supabase n’est pas configuré');
  return supabase;
}

/** Téléchargement direct du moteur pour Windows (dernière version publiée sur GitHub). */
export const ENGINE_DOWNLOAD_URL = 'https://github.com/Arcaos69/IA-Master/releases/latest/download/ia-master-moteur.exe';

export async function listEngines(): Promise<Engine[]> {
  const { data, error } = await client().from('engines').select('*').order('last_seen_at', { ascending: false });
  if (error) throw error;
  return data;
}

export async function deleteEngine(id: string): Promise<void> {
  const { error } = await client().from('engines').delete().eq('id', id);
  if (error) throw error;
}

export type ChatSummary = Chat & { projectName: string | null };

/** Adresse d'une discussion : le Master s'ouvre sur la page de son projet, une session de travail sur son chantier. */
export function chatHref(chat: Pick<Chat, 'id' | 'kind' | 'task_id' | 'project_id'>): `/${string}` {
  return chatPath(chat);
}

export async function listChats(filter: { projectId?: string; taskId?: string } = {}): Promise<ChatSummary[]> {
  const db = client();
  // Les sessions de travail de Claude Code se lisent dans la page de leur chantier, pas dans la liste des discussions.
  let query = db.from('chats').select('*').neq('kind', 'worker').order('updated_at', { ascending: false }).limit(100);
  if (filter.projectId) query = query.eq('project_id', filter.projectId);
  if (filter.taskId) query = query.eq('task_id', filter.taskId);
  const [chats, projects] = await Promise.all([query, db.from('projects').select('id, name')]);
  if (chats.error) throw chats.error;
  if (projects.error) throw projects.error;
  const names = new Map(projects.data.map((p) => [p.id, p.name]));
  return chats.data.map((chat) => ({ ...chat, projectName: chat.project_id ? (names.get(chat.project_id) ?? null) : null }));
}

export async function getChat(id: string): Promise<Chat> {
  const { data, error } = await client().from('chats').select('*').eq('id', id).single();
  if (error) throw error;
  return data;
}

/** Une tranche de la conversation (du plus ancien au plus récent) et ce qu'il reste de plus ancien sur le serveur. */
export type MessagePage = { messages: ChatMessage[]; older: number };

/**
 * Lit les `limit` derniers messages d'une discussion (ou, avec `upTo`, les `limit` messages qui précèdent cette date
 * incluse). Lus du plus récent au plus ancien puis remis dans l'ordre : à date égale (anciens messages), la question
 * d'Antoine (« user ») avant la réponse (« assistant »). `older` : combien de messages restent avant cette tranche.
 */
export async function listMessages(chatId: string, limit: number, upTo?: string): Promise<MessagePage> {
  let query = client().from('chat_messages').select('*', { count: 'exact' }).eq('chat_id', chatId);
  if (upTo) query = query.lte('created_at', upTo);
  const { data, error, count } = await query
    .order('created_at', { ascending: false })
    .order('role', { ascending: true })
    .limit(limit);
  if (error) throw error;
  return { messages: [...data].reverse(), older: Math.max(0, (count ?? data.length) - data.length) };
}

/** Crée une discussion ; liée à un projet ou une tâche, elle emporte leur contexte pour l'IA. */
export async function createChat(scope: { projectId?: string; taskId?: string } = {}): Promise<Chat> {
  let systemContext = '';
  let projectId = scope.projectId ?? null;
  let title = 'Nouvelle discussion';
  if (scope.taskId) {
    const task = await getTask(scope.taskId);
    projectId = task.project_id;
    const [project, tasks, notes] = await Promise.all([getProject(projectId), listTasks(projectId), listNotes(projectId)]);
    systemContext = `Antoine veut avancer sur une tâche de son projet. Voici la consigne complète :\n\n${buildTaskPrompt({ project, tasks, notes, task })}`;
    title = chatTitleFrom(task.title);
  } else if (projectId) {
    const [project, tasks, notes] = await Promise.all([getProject(projectId), listTasks(projectId), listNotes(projectId)]);
    systemContext = `La discussion porte sur ce projet d’Antoine :\n\n${buildProjectContext({ project, tasks, notes })}`;
    title = chatTitleFrom(project.name);
  }
  const { data, error } = await client()
    .from('chats')
    .insert({ project_id: projectId, task_id: scope.taskId ?? null, title, system_context: systemContext })
    .select('*')
    .single();
  if (error) throw error;
  return data;
}

/**
 * Le Master d'un projet (une seule conversation par projet) : créé au premier passage, contexte remis à jour à chaque
 * ouverture (il ne sert qu'au début d'une session de l'outil). Un nouveau Master prend l'IA choisie dans Réglages ; sans
 * choix : Claude Opus, effort moyen. Un Master déjà créé n'est pas modifié.
 */
export async function getOrCreateMasterChat(projectId: string): Promise<Chat> {
  const db = client();
  const [project, tasks, notes] = await Promise.all([getProject(projectId), listTasks(projectId), listNotes(projectId)]);
  const systemContext = buildMasterContext({ project, tasks, notes });
  const existing = await db.from('chats').select('*').eq('project_id', projectId).eq('kind', 'master').maybeSingle();
  if (existing.error) throw existing.error;
  if (existing.data) {
    if (existing.data.system_context === systemContext) return existing.data;
    const { data, error } = await db
      .from('chats')
      .update({ system_context: systemContext })
      .eq('id', existing.data.id)
      .select('*')
      .single();
    if (error) throw error;
    return data;
  }
  // Choix de l'utilisateur (illisible ou absent : réglage par défaut, jamais un blocage).
  const saved = savedChoice(await getAiChoice().catch(() => null), 'master');
  const model = saved?.model ?? MASTER_MODEL;
  // Le niveau de réflexion n'existe que chez Claude.
  const claude = !saved || saved.tool === 'claude';
  const { data, error } = await db
    .from('chats')
    .insert({
      project_id: projectId,
      kind: 'master',
      effort: claude ? masterEffortFor(model) : null,
      model,
      title: masterTitle(project),
      system_context: systemContext,
    })
    .select('*')
    .single();
  // Ouverture simultanée sur deux appareils : l'autre a gagné, on relit sa conversation.
  if (error?.code === '23505') return getOrCreateMasterChat(projectId);
  if (error) throw error;
  return data;
}

/**
 * Conversation à montrer sur la page d'un chantier : la session Claude Code s'il y en a une, sinon l'ancienne
 * conversation de pilotage d'une partie (conservée en lecture), sinon rien. Ne crée jamais de conversation.
 */
export async function findTaskChat(taskId: string): Promise<Chat | null> {
  const { data, error } = await client().from('chats').select('*').eq('task_id', taskId).in('kind', ['worker', 'pilot']);
  if (error) throw error;
  return data.find((c) => c.kind === 'worker') ?? data.find((c) => c.kind === 'pilot') ?? null;
}

export async function renameChat(id: string, title: string): Promise<void> {
  const { error } = await client().from('chats').update({ title: chatTitleFrom(title, 200) }).eq('id', id);
  if (error) throw error;
}

export async function deleteChat(id: string): Promise<void> {
  const db = client();
  const { error } = await db.from('chats').delete().eq('id', id);
  if (error) throw error;
  // Fichiers joints de la discussion : supprimés aussi (sans bloquer si ça échoue).
  try {
    const { data: user } = await db.auth.getUser();
    if (user.user) {
      const folder = `${user.user.id}/${id}`;
      const { data: files } = await db.storage.from(ATTACHMENTS_BUCKET).list(folder, { limit: 1000 });
      if (files?.length) await db.storage.from(ATTACHMENTS_BUCKET).remove(files.map((f) => `${folder}/${f.name}`));
    }
  } catch {
    // Fichiers orphelins sans conséquence : ils restent privés.
  }
}

/** Fichier choisi par Antoine (sélecteur de fichiers du téléphone, du PC ou du navigateur). */
export type PickedFile = { name: string; type: string; size: number; uri: string; file?: Blob };

/** Range un fichier dans l'espace privé et renvoie sa description pour le message. */
export async function uploadAttachment(chatId: string, f: PickedFile): Promise<Attachment> {
  const problem = attachmentProblem(f.name, f.type, f.size);
  if (problem) throw new Error(problem);
  const db = client();
  const { data: user, error: userError } = await db.auth.getUser();
  if (userError || !user.user) throw new Error('Session expirée : reconnecte-toi.');
  const body = f.file ?? (await (await fetch(f.uri)).arrayBuffer());
  const type = f.type || 'application/octet-stream';
  const path = attachmentPath(user.user.id, chatId, f.name, `${Date.now()}${Math.floor(Math.random() * 1000)}`);
  const { error } = await db.storage.from(ATTACHMENTS_BUCKET).upload(path, body, { contentType: type, upsert: false });
  if (error) throw new Error(`Envoi de « ${f.name} » impossible : ${error.message}`);
  return { path, name: f.name, type, size: f.size };
}

/** Lien temporaire (1 h) pour afficher ou ouvrir une pièce jointe. */
export async function attachmentUrl(path: string): Promise<string> {
  const { data, error } = await client().storage.from(ATTACHMENTS_BUCKET).createSignedUrl(path, 3600);
  if (error || !data) throw new Error(error?.message ?? 'Fichier introuvable');
  return data.signedUrl;
}

export async function sendMessage(input: {
  chat: Chat;
  content: string;
  engineId: string;
  profileId: string;
  model: string;
  isFirst: boolean;
  attachments?: Attachment[];
}): Promise<void> {
  const db = client();
  const { error } = await db.rpc('send_chat_message', {
    p_chat_id: input.chat.id,
    p_content: input.content,
    p_engine_id: input.engineId,
    p_profile_id: input.profileId,
    p_model: input.model,
    p_attachments: input.attachments ?? [],
  });
  if (error) throw error;
  if (input.isFirst && input.chat.title === 'Nouvelle discussion') {
    const title = input.content || input.attachments?.[0]?.name || '';
    if (title) await db.from('chats').update({ title: chatTitleFrom(title) }).eq('id', input.chat.id);
  }
}

/**
 * Modifie un message d'Antoine : le nouveau texte remplace l'ancien, tout ce qui suivait est retiré et l'IA répond de
 * nouveau (même IA et même compte que l'envoi normal : ils sont passés par l'appelant). Les pièces jointes restent.
 */
export async function editMessage(input: {
  messageId: string;
  content: string;
  engineId: string;
  profileId: string;
  model: string;
}): Promise<void> {
  const { error } = await client().rpc('edit_chat_message', {
    p_message_id: input.messageId,
    p_content: input.content,
    p_engine_id: input.engineId,
    p_profile_id: input.profileId,
    p_model: input.model,
  });
  if (error) throw error;
}

/** Arrête une réponse : directement si le moteur ne l'a pas commencée ou s'il est hors ligne. */
export async function stopReply(message: ChatMessage, engineOnline: boolean): Promise<void> {
  const status = message.status === 'running' && engineOnline ? 'cancel_requested' : 'cancelled';
  const { error } = await client()
    .from('chat_messages')
    .update({ status })
    .eq('id', message.id)
    .in('status', ['pending', 'running', 'cancel_requested']);
  if (error) throw error;
}

/** Suit en temps réel une discussion (réponses qui s'écrivent) ; renvoie la fonction d'arrêt. */
export function watchChat(
  chatId: string,
  onChange: (message: ChatMessage) => void,
  /** Message supprimé (modification d'un message plus haut dans la discussion). */
  onDelete?: (messageId: string) => void,
  /** Temps réel (r)établi : le réseau répond. */
  onConnect?: () => void,
): () => void {
  const db = client();
  const channel = db
    .channel(`discussion-${chatId}-${Math.random().toString(36).slice(2)}`)
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'chat_messages', filter: `chat_id=eq.${chatId}` },
      (payload) => {
        if (payload.eventType === 'DELETE') {
          const id = (payload.old as { id?: string } | undefined)?.id;
          if (id) onDelete?.(id);
        } else if (payload.new && 'id' in payload.new) onChange(payload.new as ChatMessage);
      },
    )
    .subscribe((status) => {
      if (status === 'SUBSCRIBED') onConnect?.();
    });
  return () => {
    db.removeChannel(channel);
  };
}

/** Suit la présence des moteurs (en ligne / hors ligne, comptes prêts). */
export function watchEngines(onChange: () => void): () => void {
  const db = client();
  const channel = db
    .channel(`moteurs-${Math.random().toString(36).slice(2)}`)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'engines' }, () => onChange())
    .subscribe();
  return () => {
    db.removeChannel(channel);
  };
}
