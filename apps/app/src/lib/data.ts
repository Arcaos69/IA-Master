import {
  TASK_STATUSES,
  sortChantiers,
  sortProjectsByLastChat,
  type AiProvider,
  type Note,
  type NoteKind,
  type OpenQuestion,
  type Project,
  type ProviderAccount,
  type Run,
  type Task,
  type TaskKind,
  type TaskStatus,
} from '@ia-master/core';

import { supabase } from '@/lib/supabase';

function client() {
  if (!supabase) throw new Error('Supabase n’est pas configuré');
  return supabase;
}

export type ProjectWithCounts = Project & {
  openTasks: number;
  totalTasks: number;
  /** Nombre de chantiers par statut : à faire (en attente), en cours, à relire (attend Antoine), fini. */
  byStatus: Record<TaskStatus, number>;
};

export async function listProjects(): Promise<ProjectWithCounts[]> {
  const db = client();
  // Une seule requête pour les discussions visibles (hors sessions internes « worker »).
  // chats.updated_at est mis à jour par le trigger à chaque envoi de message (le RPC fait un update sur chats).
  const [projects, tasks, chats] = await Promise.all([
    db.from('projects').select('*').neq('status', 'archived'),
    db.from('tasks').select('project_id, status'),
    db.from('chats').select('project_id, updated_at').neq('kind', 'worker').not('project_id', 'is', null),
  ]);
  if (projects.error) throw projects.error;
  if (tasks.error) throw tasks.error;
  if (chats.error) throw chats.error;
  const lastChat = new Map<string, string>();
  for (const chat of chats.data) {
    if (!chat.project_id) continue;
    const known = lastChat.get(chat.project_id);
    if (!known || Date.parse(chat.updated_at) > Date.parse(known)) lastChat.set(chat.project_id, chat.updated_at);
  }
  return sortProjectsByLastChat(projects.data, lastChat).map((project) => {
    const own = tasks.data.filter((t) => t.project_id === project.id);
    return {
      ...project,
      totalTasks: own.length,
      openTasks: own.filter((t) => t.status !== 'done').length,
      byStatus: Object.fromEntries(
        TASK_STATUSES.map((st) => [st, own.filter((t) => t.status === st).length]),
      ) as Record<TaskStatus, number>,
    };
  });
}

export async function createProject(input: { name: string; goal: string; color?: string }): Promise<Project> {
  const { data, error } = await client().from('projects').insert(input).select().single();
  if (error) throw error;
  return data;
}

export async function getProject(id: string): Promise<Project> {
  const { data, error } = await client().from('projects').select('*').eq('id', id).single();
  if (error) throw error;
  return data;
}

export async function updateProject(
  id: string,
  patch: Partial<
    Pick<Project, 'name' | 'goal' | 'context_summary' | 'status' | 'color' | 'repo_url' | 'claude_kit' | 'auto_merge'>
  >,
): Promise<void> {
  const { error } = await client().from('projects').update(patch).eq('id', id);
  if (error) throw error;
}

/**
 * Supprime le projet. La base efface en cascade ses chantiers, notes (étapes, idées) et la conversation Master ;
 * les discussions libres restent, sans projet. Le dépôt GitHub n'est jamais touché.
 */
export async function deleteProject(id: string): Promise<void> {
  // select() renvoie les lignes supprimées : 0 ligne = rien n'a été effacé (déjà supprimé ou droit refusé par la RLS).
  const { data, error } = await client().from('projects').delete().eq('id', id).select('id');
  if (error) throw new Error(`Le projet n’a pas pu être supprimé : ${error.message}`);
  if (!data || data.length === 0) throw new Error('Le projet n’a pas pu être supprimé : il est introuvable ou déjà supprimé.');
}

/** Nombre d'étapes (écrites par le Master) et d'idées (d'Antoine) d'un projet, pour la confirmation de suppression. */
export async function countProjectNotes(projectId: string): Promise<{ steps: number; ideas: number }> {
  const db = client();
  const count = async (kind: NoteKind) => {
    const { count: n, error } = await db
      .from('notes')
      .select('id', { count: 'exact', head: true })
      .eq('project_id', projectId)
      .eq('kind', kind);
    if (error) throw error;
    return n ?? 0;
  };
  const [steps, ideas] = await Promise.all([count('step'), count('idea')]);
  return { steps, ideas };
}

/** Chantiers d'un projet (la table s'appelle toujours « tasks »), dans l'ordre d'affichage : ce qui attend Antoine d'abord. */
export async function listTasks(projectId: string): Promise<Task[]> {
  const { data, error } = await client()
    .from('tasks')
    .select('*')
    .eq('project_id', projectId)
    .order('position')
    .order('created_at');
  if (error) throw error;
  return sortChantiers(data);
}

export async function deleteTask(id: string): Promise<void> {
  const { error } = await client().from('tasks').delete().eq('id', id);
  if (error) throw error;
}

export async function getTask(id: string): Promise<Task> {
  const { data, error } = await client().from('tasks').select('*').eq('id', id).single();
  if (error) throw error;
  return data;
}

export async function listNotes(projectId: string): Promise<Note[]> {
  const { data, error } = await client()
    .from('notes')
    .select('*')
    .eq('project_id', projectId)
    .order('created_at', { ascending: false })
    .limit(50);
  if (error) throw error;
  return data;
}

export async function listRuns(taskId: string): Promise<Run[]> {
  const { data, error } = await client()
    .from('runs')
    .select('*')
    .eq('task_id', taskId)
    .order('created_at', { ascending: false });
  if (error) throw error;
  return data;
}

/** Canal C (anciennes parties) : enregistre une réponse collée depuis une app officielle. */
export async function saveManualRun(input: {
  task: Task;
  provider: AiProvider;
  modelId: string;
  prompt: string;
  output: string;
}): Promise<void> {
  const db = client();
  const run = await db.from('runs').insert({
    task_id: input.task.id,
    provider: input.provider,
    model_id: input.modelId,
    channel: 'manual',
    prompt: input.prompt,
    output: input.output,
  });
  if (run.error) throw run.error;
  // Le statut du chantier suit son état (colonne run_state) : on ne l'écrit pas à la main.
  const task = await db
    .from('tasks')
    .update({ chosen_model_id: input.modelId, channel: 'manual' })
    .eq('id', input.task.id);
  if (task.error) throw task.error;
}

export async function rateRun(id: string, rating: -1 | 1 | null): Promise<void> {
  const { error } = await client().from('runs').update({ rating }).eq('id', id);
  if (error) throw error;
}

export async function listAccounts(): Promise<ProviderAccount[]> {
  const { data, error } = await client().from('provider_accounts').select('*').order('created_at');
  if (error) throw error;
  return data;
}

/** Déclare un abonnement (aucun identifiant n'est demandé ni stocké). */
export async function addSubscription(provider: AiProvider, label: string): Promise<void> {
  const { error } = await client().from('provider_accounts').insert({ provider, label, kind: 'subscription' });
  if (error) throw error;
}

export async function deleteAccount(id: string): Promise<void> {
  const { error } = await client().from('provider_accounts').delete().eq('id', id);
  if (error) throw error;
}

/** Avis 👍/👎 regroupés par type de tâche puis par modèle. */
export async function loadFeedback(): Promise<
  Partial<Record<TaskKind, Record<string, { up: number; down: number }>>>
> {
  const db = client();
  const [runs, tasks] = await Promise.all([
    db.from('runs').select('task_id, model_id, rating').not('rating', 'is', null),
    db.from('tasks').select('id, kind'),
  ]);
  if (runs.error) throw runs.error;
  if (tasks.error) throw tasks.error;
  const kindOf = new Map(tasks.data.map((t) => [t.id, t.kind]));
  const out: Partial<Record<TaskKind, Record<string, { up: number; down: number }>>> = {};
  for (const run of runs.data) {
    const kind = kindOf.get(run.task_id);
    if (!kind || run.rating === null) continue;
    const byModel = (out[kind] ??= {});
    const entry = (byModel[run.model_id] ??= { up: 0, down: 0 });
    if (run.rating > 0) entry.up += 1;
    else entry.down += 1;
  }
  return out;
}

export async function setRecommendedModel(taskId: string, modelId: string | null): Promise<void> {
  const { error } = await client().from('tasks').update({ recommended_model_id: modelId }).eq('id', taskId);
  if (error) throw error;
}

/** Enregistre une clé API : le compte est créé, puis la clé part chiffrée dans Vault (jamais relue par l'app). */
export async function addApiKey(input: {
  provider: AiProvider;
  label: string;
  apiKey: string;
  monthlyBudgetUsd: number;
}): Promise<void> {
  const db = client();
  const { data, error } = await db
    .from('provider_accounts')
    .insert({ provider: input.provider, label: input.label, kind: 'api_key', monthly_budget_usd: input.monthlyBudgetUsd })
    .select('id')
    .single();
  if (error) throw error;
  const saved = await db.rpc('set_provider_key', { p_account_id: data.id, p_api_key: input.apiKey });
  if (saved.error) {
    await db.from('provider_accounts').delete().eq('id', data.id);
    throw saved.error;
  }
}

/** Canal B : lance la tâche par API, côté serveur (la clé ne transite jamais par l'app). */
export async function runTaskViaApi(taskId: string, modelId: string): Promise<{ cost_usd: number }> {
  const { data, error } = await client().functions.invoke<{ cost_usd: number; error?: string }>('run-task', {
    body: { task_id: taskId, model_id: modelId },
  });
  if (error) {
    const detail = await (error as { context?: Response }).context?.json?.().catch(() => null);
    throw new Error(detail?.error ?? error.message);
  }
  return data!;
}

/** Note d'un projet (le texte seul ; le titre reste vide) : une idée d'Antoine ou une étape. */
export async function createNote(projectId: string, body: string, kind: NoteKind): Promise<void> {
  const { error } = await client().from('notes').insert({ project_id: projectId, body, kind });
  if (error) throw error;
}

export async function deleteNote(id: string): Promise<void> {
  const { error } = await client().from('notes').delete().eq('id', id);
  if (error) throw error;
}

export type ReviewTask = Pick<Task, 'id' | 'title' | 'updated_at' | 'run_state' | 'attention'> & {
  projectName: string;
  projectColor: string;
};

type ChantierRow = Pick<Task, 'id' | 'title' | 'updated_at' | 'run_state' | 'attention'> & {
  projects: { name: string; color: string } | null;
};

function withProject(rows: unknown): ReviewTask[] {
  return (rows as ChantierRow[]).map(({ projects, ...t }) => ({
    ...t,
    projectName: projects?.name ?? '',
    projectColor: projects?.color ?? 'ocre',
  }));
}

/** Chantiers qui attendent Antoine (fusion refusée, échec…), tous projets, les plus récents d'abord. */
export async function listReviewTasks(): Promise<ReviewTask[]> {
  const { data, error } = await client()
    .from('tasks')
    .select('id, title, updated_at, run_state, attention, projects(name, color)')
    .eq('status', 'review')
    .order('updated_at', { ascending: false })
    .limit(5);
  if (error) throw error;
  return withProject(data);
}

/** Chantiers qui avancent tout seuls (en file, en cours, rapport à relire par le Master, fusion), tous projets. */
export async function listActiveChantiers(): Promise<ReviewTask[]> {
  const { data, error } = await client()
    .from('tasks')
    .select('id, title, updated_at, run_state, attention, projects(name, color)')
    .in('run_state', ['queued', 'running', 'reported', 'merging'])
    .eq('status', 'in_progress')
    .order('updated_at', { ascending: false })
    .limit(5);
  if (error) throw error;
  return withProject(data);
}

/** Questions du Master qui attendent Antoine (au plus une par projet), la plus ancienne d'abord. */
export async function listOpenQuestions(): Promise<OpenQuestion[]> {
  const { data, error } = await client().from('open_questions').select('*').order('asked_at');
  if (error) throw error;
  return data;
}

/** Horodatage des messages que tu as envoyés ces 7 derniers jours (pour la bande d'activité). */
export async function listActivityStamps(): Promise<string[]> {
  const since = new Date(Date.now() - 8 * 86_400_000).toISOString();
  const { data, error } = await client()
    .from('chat_messages')
    .select('created_at')
    .eq('role', 'user')
    .gte('created_at', since)
    .limit(2000);
  if (error) throw error;
  return data.map((m) => m.created_at);
}
