import {
  TASK_STATUSES,
  type AiProvider,
  type Note,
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
  /** Nombre de parties dans chaque colonne. */
  byStatus: Record<TaskStatus, number>;
};

export async function listProjects(): Promise<ProjectWithCounts[]> {
  const db = client();
  const [projects, tasks] = await Promise.all([
    db.from('projects').select('*').neq('status', 'archived').order('updated_at', { ascending: false }),
    db.from('tasks').select('project_id, status'),
  ]);
  if (projects.error) throw projects.error;
  if (tasks.error) throw tasks.error;
  return projects.data.map((project) => {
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
  patch: Partial<Pick<Project, 'name' | 'goal' | 'context_summary' | 'status' | 'color' | 'repo_url' | 'claude_kit'>>,
): Promise<void> {
  const { error } = await client().from('projects').update(patch).eq('id', id);
  if (error) throw error;
}

export async function listTasks(projectId: string): Promise<Task[]> {
  const { data, error } = await client()
    .from('tasks')
    .select('*')
    .eq('project_id', projectId)
    .order('position')
    .order('created_at');
  if (error) throw error;
  return data;
}

export async function createTask(input: {
  projectId: string;
  title: string;
  kind: TaskKind;
  recommendedModelId?: string | null;
}): Promise<Task> {
  const { data, error } = await client()
    .from('tasks')
    .insert({
      project_id: input.projectId,
      title: input.title,
      kind: input.kind,
      recommended_model_id: input.recommendedModelId ?? null,
    })
    .select()
    .single();
  if (error) throw error;
  return data;
}

export async function updateTaskStatus(id: string, status: TaskStatus): Promise<void> {
  const { error } = await client().from('tasks').update({ status }).eq('id', id);
  if (error) throw error;
}

export async function deleteTask(id: string): Promise<void> {
  const { error } = await client().from('tasks').delete().eq('id', id);
  if (error) throw error;
}

/** Statut suivant quand on touche la pastille d'une tâche (revient à « À faire » après « Fini »). */
export function nextStatus(status: TaskStatus): TaskStatus {
  const index = TASK_STATUSES.indexOf(status);
  return TASK_STATUSES[(index + 1) % TASK_STATUSES.length];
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
    .limit(5);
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

/** Canal C : enregistre une réponse collée depuis une app officielle et passe la tâche « À relire ». */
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
  const task = await db
    .from('tasks')
    .update({ status: 'review', chosen_model_id: input.modelId, channel: 'manual' })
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

/** Statut précédent (pour ramener une partie d'une colonne en arrière). */
export function previousStatus(status: TaskStatus): TaskStatus | null {
  const index = TASK_STATUSES.indexOf(status);
  return index > 0 ? TASK_STATUSES[index - 1] : null;
}

/** Note « prochaine étape » d'un projet (le texte seul ; le titre reste vide). */
export async function createNote(projectId: string, body: string): Promise<void> {
  const { error } = await client().from('notes').insert({ project_id: projectId, body });
  if (error) throw error;
}

export async function deleteNote(id: string): Promise<void> {
  const { error } = await client().from('notes').delete().eq('id', id);
  if (error) throw error;
}

export type ReviewTask = Pick<Task, 'id' | 'title' | 'updated_at'> & { projectName: string; projectColor: string };

/** Parties « À relire » de tous les projets, les plus récentes d'abord. */
export async function listReviewTasks(): Promise<ReviewTask[]> {
  const { data, error } = await client()
    .from('tasks')
    .select('id, title, updated_at, projects(name, color)')
    .eq('status', 'review')
    .order('updated_at', { ascending: false })
    .limit(5);
  if (error) throw error;
  type Row = Pick<Task, 'id' | 'title' | 'updated_at'> & { projects: { name: string; color: string } | null };
  return (data as unknown as Row[]).map(({ projects, ...t }) => ({
    ...t,
    projectName: projects?.name ?? '',
    projectColor: projects?.color ?? 'ocre',
  }));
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
