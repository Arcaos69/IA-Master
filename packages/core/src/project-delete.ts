// Supprimer un projet : la règle « peut-on le supprimer maintenant ? ». Logique pure (sans réseau ni base).
import type { Task } from './database.ts';
import { isFinished } from './chantiers.ts';

export const PROJECT_DELETE_BLOCKED_TEXT =
  'Un chantier de ce projet travaille encore : arrête-le ou attends qu’il finisse avant de supprimer le projet.';

export type ProjectDeleteCheck = { allowed: true } | { allowed: false; reason: string; blocking: number };

/**
 * Un projet ne se supprime pas tant qu'un de ses chantiers n'est pas terminé (en file, en cours, rapport à relire,
 * fusion demandée, en échec ou en attente : tout ce qui n'est pas fusionné, abandonné ou clos). Sinon le moteur
 * continuerait à travailler sur un projet disparu.
 */
export function canDeleteProject(tasks: readonly Pick<Task, 'run_state'>[]): ProjectDeleteCheck {
  const blocking = tasks.filter((t) => !isFinished(t.run_state)).length;
  return blocking === 0 ? { allowed: true } : { allowed: false, reason: PROJECT_DELETE_BLOCKED_TEXT, blocking };
}
