// Accès aux chantiers (tâches), à leurs sessions de travail et à la conversation du Master.
// Une interface mince : le moteur de chantiers (chantiers.ts, worker.ts, master-actions.ts) ne parle jamais à Supabase
// directement, ce qui permet de le tester avec une base en mémoire (test/fake-store.ts).
import {
  type ActionResult,
  type AiChoice,
  type ChatEffort,
  type ChatMessage,
  type ChatMessageStatus,
  type MessageKind,
  type Note,
  type Project,
  type RunState,
  type Task,
  publishedChantierSlots,
} from '@ia-master/core';

import type { Db } from './supabase.ts';

export type ProjectInfo = Pick<Project, 'id' | 'name' | 'repo_url' | 'claude_kit' | 'auto_merge'>;

export type TaskPatch = Partial<
  Pick<
    Task,
    | 'run_state'
    | 'attempt'
    | 'pr_number'
    | 'pr_url'
    | 'worker_chat_id'
    | 'last_report'
    | 'attention'
    | 'engine_id'
    | 'queued_at'
    | 'depends_on'
    | 'paused_at'
    | 'renfort'
  >
>;

/**
 * Chantier tel que la boucle des chantiers le lit toutes les 10 s : sans le prompt ni le rapport (jusqu'à 100 000
 * caractères chacun). Les relire à chaque tour faisait exploser le trafic sortant de Supabase (quota gratuit dépassé,
 * 15/12/2026). Le chantier complet est relu par `moveTask` au moment de le lancer.
 */
export type TaskSummary = Omit<Task, 'prompt' | 'last_report'>;
export const TASK_SUMMARY_COLUMNS =
  'id, owner_id, project_id, title, description, kind, status, position, recommended_model_id, chosen_model_id, channel, run_state, attempt, branch, pr_number, pr_url, worker_chat_id, attention, engine_id, queued_at, depends_on, finished_at, paused_at, created_at, updated_at';

export type NewTask = { id: string; project_id: string; title: string; prompt: string; branch: string; queued_at: string; depends_on?: string | null; renfort?: boolean };

export type NewMessage = {
  role: 'user' | 'assistant';
  content?: string;
  status?: ChatMessageStatus;
  kind?: MessageKind;
  chantier_id?: string | null;
  profile_id?: string | null;
  model?: string | null;
  engine_id?: string | null;
  /** Message d'erreur visible dans la conversation (réponse en erreur écrite par le moteur). */
  error?: string | null;
};

export type MasterChat = { id: string; profile_id: string | null };

export type NewWorkerChat = {
  project_id: string;
  task_id: string;
  title: string;
  system_context: string;
  model: string;
  effort: ChatEffort;
  engine_id: string;
};

export interface ChantierStore {
  project(id: string): Promise<ProjectInfo | null>;
  task(id: string): Promise<Task | null>;
  /** Tous les chantiers du projet, terminés compris (« apres » et un identifiant peuvent viser n'importe lequel). */
  projectTasks(projectId: string): Promise<Task[]>;
  /** Ces chantiers, sans prompt ni rapport (ceux qu'attend la file). Un identifiant inconnu est absent du résultat. */
  taskSummaries(ids: readonly string[]): Promise<TaskSummary[]>;
  /** Chantiers en file d'attente que ce moteur peut prendre (sans moteur, ou déjà à lui). */
  queuedTasks(): Promise<TaskSummary[]>;
  /** Chantiers de ce moteur dans l'un de ces états (modifiés depuis `updatedSince` s'il est donné). */
  myTasks(states: readonly RunState[], updatedSince?: string): Promise<TaskSummary[]>;
  taskStates(ids: readonly string[]): Promise<Record<string, RunState>>;
  /** Parmi ces chantiers, ceux qu'Antoine a mis en pause à la main (`paused_at`). */
  pausedTaskIds(ids: readonly string[]): Promise<Set<string>>;
  createTask(task: NewTask): Promise<Task>;
  /** Passage conditionnel (compare-and-set) : renvoie la ligne mise à jour, ou null si l'état n'était plus `from`. */
  moveTask(id: string, from: readonly RunState[], patch: TaskPatch): Promise<Task | null>;
  patchTask(id: string, patch: TaskPatch): Promise<void>;
  /** Un autre moteur de type serveur est en ligne (alors les chantiers lui reviennent, pas à un PC). */
  serverOnline(): Promise<boolean>;
  /** Places publiées par le serveur en ligne (null : aucun autre serveur en ligne). */
  serverSlots(): Promise<number | null>;
  createWorkerChat(chat: NewWorkerChat): Promise<string>;
  lastMessage(chatId: string): Promise<ChatMessage | null>;
  /** Les derniers messages, du plus récent au plus ancien. */
  recentMessages(chatId: string, limit: number): Promise<ChatMessage[]>;
  addMessage(chatId: string, message: NewMessage): Promise<ChatMessage>;
  /** Messages « en cours » d'une conversation laissés par un moteur arrêté : ils passent à « arrêté ». */
  abandonRunning(chatId: string): Promise<void>;
  masterChat(projectId: string): Promise<MasterChat | null>;
  /** Crée la réponse en attente du Master (une seule à la fois, jamais après une réponse en erreur). */
  requestMasterReply(chatId: string, engineId: string, profileId: string, model: string): Promise<string | null>;
  setActions(messageId: string, actions: ActionResult[]): Promise<void>;
  notes(projectId: string): Promise<Note[]>;
  addNote(projectId: string, title: string, body: string): Promise<void>;
  /** Supprime une prochaine étape du projet (comme la case à cocher de l'app). */
  deleteNote(projectId: string, noteId: string): Promise<void>;
  /** Chantiers dont une reprise programmée attend : ils restent dans la file jusqu'à l'heure prévue. Absent = aucun. */
  heldTaskIds?(): Promise<Set<string>>;
  /** Choix des IA de l'utilisateur (table ai_choices, sa ligne seulement). Absent ou null = réglage par défaut. */
  aiChoice?(): Promise<AiChoice | null>;
  /** Écrit l'avis « réponse faite avec une autre IA » sur un message. Absent = pas d'avis. */
  setNotice?(messageId: string, notice: string): Promise<void>;
}

const fail = (what: string, error: { message: string } | null): void => {
  if (error) throw new Error(`${what} : ${error.message}`);
};

const SERVER_FRESH_MS = 3 * 60_000;

/** Lignes par requête (Supabase en rend 1000 au plus). Une liste plus courte ne coûte qu'une requête. */
const PAGE = 500;
/** Identifiants par requête : ils voyagent dans l'adresse, dont la longueur est limitée. */
const IDS_PER_QUERY = 200;

/** Lit toutes les lignes, page après page. La requête doit avoir un ordre stable. */
async function readAll<T>(
  what: string,
  page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await page(from, from + PAGE - 1);
    fail(what, error);
    rows.push(...(data ?? []));
    if ((data?.length ?? 0) < PAGE) return rows;
  }
}

export function supabaseChantierStore(db: Db, engineId: string): ChantierStore {
  return {
    async project(id) {
      const { data, error } = await db
        .from('projects')
        .select('id, name, repo_url, claude_kit, auto_merge')
        .eq('id', id)
        .limit(1);
      fail('Projet illisible', error);
      return data?.[0] ?? null;
    },
    async task(id) {
      const { data, error } = await db.from('tasks').select('*').eq('id', id).limit(1);
      fail('Chantier illisible', error);
      return data?.[0] ?? null;
    },
    async projectTasks(projectId) {
      return readAll<Task>('Chantiers illisibles', (from, to) =>
        db.from('tasks').select('*').eq('project_id', projectId).order('created_at').order('id').range(from, to),
      );
    },
    async taskSummaries(ids) {
      const rows: TaskSummary[] = [];
      for (let i = 0; i < ids.length; i += IDS_PER_QUERY) {
        const { data, error } = await db.from('tasks').select(TASK_SUMMARY_COLUMNS).in('id', ids.slice(i, i + IDS_PER_QUERY));
        fail('Chantiers attendus illisibles', error);
        rows.push(...((data ?? []) as TaskSummary[]));
      }
      return rows;
    },
    async queuedTasks() {
      // Toute la file : sinon des chantiers en pause ou en attente, plus anciens, cacheraient un chantier prêt.
      return readAll<TaskSummary>('File des chantiers illisible', (from, to) =>
        db
          .from('tasks')
          .select(TASK_SUMMARY_COLUMNS)
          .eq('run_state', 'queued')
          .or(`engine_id.is.null,engine_id.eq.${engineId}`)
          .order('queued_at')
          .order('id')
          .range(from, to),
      );
    },
    async myTasks(states, updatedSince) {
      let query = db.from('tasks').select(TASK_SUMMARY_COLUMNS).eq('engine_id', engineId).in('run_state', [...states]);
      if (updatedSince) query = query.gte('updated_at', updatedSince);
      const { data, error } = await query;
      fail('Chantiers du moteur illisibles', error);
      return data ?? [];
    },
    async taskStates(ids) {
      if (ids.length === 0) return {};
      const { data, error } = await db.from('tasks').select('id, run_state').in('id', [...ids]);
      fail('États des chantiers illisibles', error);
      return Object.fromEntries((data ?? []).map((t) => [t.id, t.run_state]));
    },
    async pausedTaskIds(ids) {
      if (ids.length === 0) return new Set();
      const { data, error } = await db.from('tasks').select('id').in('id', [...ids]).not('paused_at', 'is', null);
      fail('Pauses des chantiers illisibles', error);
      return new Set((data ?? []).map((t) => t.id as string));
    },
    async createTask(task) {
      const { data, error } = await db
        .from('tasks')
        .insert({ ...task, status: 'in_progress', run_state: 'queued' })
        .select('*')
        .single();
      fail('Chantier non créé', error);
      return data as Task;
    },
    async moveTask(id, from, patch) {
      const { data, error } = await db
        .from('tasks')
        .update(patch)
        .eq('id', id)
        .in('run_state', [...from])
        .select('*');
      fail('Chantier non mis à jour', error);
      return data?.[0] ?? null;
    },
    async patchTask(id, patch) {
      const { error } = await db.from('tasks').update(patch).eq('id', id);
      fail('Chantier non mis à jour', error);
    },
    async serverOnline() {
      const since = new Date(Date.now() - SERVER_FRESH_MS).toISOString();
      const { data, error } = await db
        .from('engines')
        .select('id')
        .eq('kind', 'server')
        .neq('id', engineId)
        .gte('last_seen_at', since)
        .limit(1);
      fail('Moteurs illisibles', error);
      return (data?.length ?? 0) > 0;
    },
    async serverSlots() {
      const since = new Date(Date.now() - SERVER_FRESH_MS).toISOString();
      // select('*') : marche aussi tant que la colonne max_chantiers n'existe pas.
      const { data, error } = await db
        .from('engines')
        .select('*')
        .eq('kind', 'server')
        .neq('id', engineId)
        .gte('last_seen_at', since)
        .limit(1);
      fail('Moteurs illisibles', error);
      return data?.length ? publishedChantierSlots(data) : null;
    },
    async createWorkerChat(chat) {
      const { data, error } = await db
        .from('chats')
        .insert({ ...chat, kind: 'worker' })
        .select('id')
        .single();
      fail('Session de travail non créée', error);
      return (data as { id: string }).id;
    },
    async lastMessage(chatId) {
      const { data, error } = await db
        .from('chat_messages')
        .select('*')
        .eq('chat_id', chatId)
        .order('created_at', { ascending: false })
        .limit(1);
      fail('Messages illisibles', error);
      return data?.[0] ?? null;
    },
    async recentMessages(chatId, limit) {
      const { data, error } = await db
        .from('chat_messages')
        .select('*')
        .eq('chat_id', chatId)
        .order('created_at', { ascending: false })
        .limit(limit);
      fail('Messages illisibles', error);
      return data ?? [];
    },
    async addMessage(chatId, message) {
      const { data, error } = await db
        .from('chat_messages')
        .insert({ status: 'done', ...message, chat_id: chatId })
        .select('*')
        .single();
      fail('Message non enregistré', error);
      return data as ChatMessage;
    },
    async abandonRunning(chatId) {
      const { error } = await db
        .from('chat_messages')
        .update({ status: 'cancelled', error: 'Interrompu : le serveur a redémarré.' })
        .eq('chat_id', chatId)
        .in('status', ['running', 'pending', 'cancel_requested']);
      fail('Messages non mis à jour', error);
    },
    async masterChat(projectId) {
      const { data, error } = await db
        .from('chats')
        .select('id, profile_id')
        .eq('project_id', projectId)
        .eq('kind', 'master')
        .limit(1);
      fail('Master illisible', error);
      return data?.[0] ?? null;
    },
    async requestMasterReply(chatId, engine, profileId, model) {
      const { data, error } = await db.rpc('request_master_reply', {
        p_chat_id: chatId,
        p_engine_id: engine,
        p_profile_id: profileId,
        p_model: model,
      });
      fail('Réponse du Master non demandée', error);
      return (data as string | null) ?? null;
    },
    async setActions(messageId, actions) {
      const { error } = await db.from('chat_messages').update({ actions }).eq('id', messageId);
      fail('Actions non enregistrées', error);
    },
    async notes(projectId) {
      // Étapes et idées sont lues séparément : les idées d'Antoine ne doivent jamais pousser les étapes hors de la liste.
      const read = (kind: 'step' | 'idea') =>
        db.from('notes').select('*').eq('project_id', projectId).eq('kind', kind).order('created_at', { ascending: false }).limit(20);
      const [steps, ideas] = await Promise.all([read('step'), read('idea')]);
      fail('Notes illisibles', steps.error ?? ideas.error);
      return [...(steps.data ?? []), ...(ideas.data ?? [])];
    },
    async addNote(projectId, title, body) {
      // Le Master ne note que des étapes : les idées sont à Antoine.
      const { error } = await db.from('notes').insert({ project_id: projectId, title, body, kind: 'step' });
      fail('Note non enregistrée', error);
    },
    async deleteNote(projectId, noteId) {
      // Défense en profondeur : même si l'appelant se trompe, une idée d'Antoine n'est jamais supprimée par le moteur.
      const { error } = await db.from('notes').delete().eq('project_id', projectId).eq('id', noteId).eq('kind', 'step');
      fail('Note non supprimée', error);
    },
    async heldTaskIds() {
      const { data, error } = await db
        .from('reprises_programmees')
        .select('task_id')
        .eq('etat', 'a_faire')
        .not('task_id', 'is', null)
        .limit(200);
      fail('Reprises programmées illisibles', error);
      return new Set((data ?? []).map((r) => r.task_id as string));
    },
    async aiChoice() {
      // La session du moteur est celle de l'utilisateur : la règle de sécurité ne laisse voir que sa ligne.
      const { data, error } = await db.from('ai_choices').select('*').limit(1);
      fail('Choix des IA illisible', error);
      return data?.[0] ?? null;
    },
    async setNotice(messageId, notice) {
      const { error } = await db.from('chat_messages').update({ notice }).eq('id', messageId);
      fail('Avis non enregistré', error);
    },
  };
}
