import {
  TASK_STATUSES,
  type AiProvider,
  type Note,
  type Project,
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

export type ProjectWithCounts = Project & { openTasks: number; totalTasks: number };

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
    };
  });
}

export async function createProject(input: { name: string; goal: string }): Promise<Project> {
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
  patch: Partial<Pick<Project, 'name' | 'goal' | 'context_summary' | 'status'>>,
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

export async function createTask(input: { projectId: string; title: string; kind: TaskKind }): Promise<Task> {
  const { data, error } = await client()
    .from('tasks')
    .insert({ project_id: input.projectId, title: input.title, kind: input.kind })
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

/** Statut suivant quand on touche la pastille d'une tâche (revient à « À faire » après « Terminée »). */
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

/** Canal C : enregistre une réponse collée depuis une app officielle et passe la tâche « À valider ». */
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
