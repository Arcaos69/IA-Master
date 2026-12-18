// Ce qu'Antoine peut faire à la main sur un chantier. Le Master fait la même chose seul (moteur) ; ici la base garde
// la main : un passage interdit ou un état qui a changé entre-temps est refusé (compare-and-set).
import { RUN_STATE_LABELS, type RunState, type Task } from '@ia-master/core';

import { closePullRequest, GithubError, mergePullRequest, type MergeResult } from '@/lib/github';
import { supabase } from '@/lib/supabase';

function client() {
  if (!supabase) throw new Error('Supabase n’est pas configuré');
  return supabase;
}

/** Change l'état d'un chantier seulement s'il est encore dans l'un des états attendus. */
async function move(id: string, from: RunState[], patch: { run_state: RunState; attention?: string }): Promise<void> {
  const { data, error } = await client()
    .from('tasks')
    .update({ attention: '', ...patch })
    .eq('id', id)
    .in('run_state', from)
    .select('id');
  if (error) throw error;
  if (!data?.length) throw new Error('Le chantier a changé d’état entre-temps : l’écran se met à jour, réessaie.');
}

/** Ancienne partie sans PR : on la clôt (« Terminé »). */
export const finishChantier = (task: Pick<Task, 'id'>) => move(task.id, ['draft'], { run_state: 'closed' });

/** Chantier en échec : il repart dans la file, avec la même session Claude Code et le même dossier. */
export const retryChantier = (task: Pick<Task, 'id'>) => move(task.id, ['failed'], { run_state: 'queued' });

/**
 * Pause manuelle : seulement un chantier en file ou en cours. Le moteur arrête alors la session en quelques secondes
 * (travail gardé) ; la base refuse tout autre état et le contrôle « a changé d'état » vaut pour un clic tardif.
 */
export async function pauseChantier(task: Pick<Task, 'id'>): Promise<void> {
  await setPaused(task.id, new Date().toISOString(), 'Le chantier n’est plus en file ni en cours : l’écran se met à jour.');
}

/** Reprise manuelle : le chantier redevient un chantier en file normal (même session, même dossier). */
export async function resumeChantier(task: Pick<Task, 'id'>): Promise<void> {
  await setPaused(task.id, null, 'Le chantier n’est plus en file ni en cours : l’écran se met à jour.');
}

async function setPaused(id: string, pausedAt: string | null, changed: string): Promise<void> {
  const { data, error } = await client().from('tasks').update({ paused_at: pausedAt }).eq('id', id).in('run_state', ['queued', 'running']).select('id');
  if (error) throw error;
  if (!data?.length) throw new Error(changed);
}

/**
 * Abandonne un chantier. S'il a une PR, elle est fermée sur GitHub (et sa branche supprimée) d'abord ; si GitHub ne
 * répond pas, le chantier est quand même abandonné et la phrase renvoyée le dit. Une PR déjà fusionnée, ou qui ne
 * vient pas de la branche du chantier, n'est jamais fermée : dans ce cas rien n'est abandonné.
 */
export async function abandonChantier(task: Pick<Task, 'id' | 'run_state' | 'branch'>): Promise<{ warning: string | null }> {
  let warning: string | null = null;
  if (task.branch && task.run_state !== 'draft' && task.run_state !== 'queued') {
    try {
      await closePullRequest(task.id);
    } catch (e) {
      if (e instanceof GithubError && ['already_merged', 'wrong_branch', 'not_closable'].includes(e.code)) throw e;
      warning = `La PR n’a pas pu être fermée sur GitHub (${e instanceof Error ? e.message : 'erreur inconnue'}) : ferme-la à la main si besoin.`;
    }
  }
  await move(task.id, ['draft', 'queued', 'running', 'reported', 'failed'], { run_state: 'cancelled' });
  return { warning };
}

/** Fusionne la PR du chantier à la demande d'Antoine : le serveur relit tout sur GitHub avant d'accepter. */
export const mergeChantier = (task: Pick<Task, 'id'>): Promise<MergeResult> => mergePullRequest(task.id);

/** Texte court de l'état d'un chantier pour les lecteurs d'écran et les listes. */
export function chantierLabel(task: Pick<Task, 'run_state' | 'attention'>): string {
  return task.attention.trim() ? `${RUN_STATE_LABELS[task.run_state]} : ${task.attention}` : RUN_STATE_LABELS[task.run_state];
}

/** Suit en temps réel les chantiers d'un projet (ou un seul chantier) ; renvoie la fonction d'arrêt. */
export function watchTasks(filter: { projectId: string } | { taskId: string }, onChange: () => void): () => void {
  const db = client();
  const [column, value] = 'projectId' in filter ? (['project_id', filter.projectId] as const) : (['id', filter.taskId] as const);
  const channel = db
    .channel(`chantiers-${value}-${Math.random().toString(36).slice(2)}`)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'tasks', filter: `${column}=eq.${value}` }, () => onChange())
    .subscribe();
  return () => {
    db.removeChannel(channel);
  };
}
