// Construit le texte transmis à une IA : contexte d'un projet, et consigne pour une tâche.
// Utilisé par le serveur MCP (canal A) et par la passerelle copier/coller (canal C).
import type { Note, Project, Task } from './database.ts';
import { LABELS, TASK_STATUSES } from './domain.ts';

type ContextInput = {
  project: Project;
  tasks: Task[];
  notes?: Note[];
  /** Nombre maximal de notes récentes incluses (les plus récentes d'abord). */
  maxNotes?: number;
};

const NOTE_EXCERPT = 600;

function excerpt(text: string, max: number): string {
  const clean = text.trim();
  return clean.length <= max ? clean : `${clean.slice(0, max).trimEnd()}…`;
}

/** Contexte complet d'un projet, en Markdown. */
export function buildProjectContext({ project, tasks, notes = [], maxNotes = 5 }: ContextInput): string {
  const lines: string[] = [`# Projet : ${project.name}`, ''];

  lines.push('## Objectif', project.goal.trim() || '_Non renseigné._', '');
  lines.push('## Contexte', project.context_summary.trim() || '_Non renseigné._', '');

  lines.push('## Tâches');
  if (tasks.length === 0) {
    lines.push('_Aucune tâche._');
  }
  for (const status of TASK_STATUSES) {
    const group = tasks.filter((t) => t.status === status);
    if (group.length === 0) continue;
    lines.push('', `### ${LABELS.taskStatus[status]}`);
    for (const task of group) {
      lines.push(`- ${task.title} (${LABELS.taskKind[task.kind]}) [id: ${task.id}]`);
    }
  }
  lines.push('');

  const recent = [...notes].sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, maxNotes);
  if (recent.length > 0) {
    lines.push('## Notes récentes');
    for (const note of recent) {
      lines.push('', `### ${note.title.trim() || 'Sans titre'}`, excerpt(note.body, NOTE_EXCERPT));
    }
    lines.push('');
  }

  return lines.join('\n').trimEnd() + '\n';
}

/** Consigne prête à coller dans une IA pour une tâche précise. */
export function buildTaskPrompt(input: ContextInput & { task: Task }): string {
  const { task } = input;
  return [
    buildProjectContext(input),
    '---',
    '',
    `# Ta tâche : ${task.title}`,
    `Type : ${LABELS.taskKind[task.kind]}`,
    '',
    task.description.trim() || '_Pas de description supplémentaire._',
    '',
    'Réponds en français. Donne directement le livrable, puis, en quelques lignes, ce qui reste à faire ou à vérifier.',
    '',
  ].join('\n');
}
