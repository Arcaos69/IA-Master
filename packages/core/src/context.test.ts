import assert from 'node:assert/strict';
import { test } from 'node:test';

import { buildProjectContext, buildTaskPrompt } from './context.ts';
import type { Note, Project, Task } from './database.ts';

const base = { owner_id: 'u', created_at: '2026-12-07T10:00:00Z', updated_at: '2026-12-07T10:00:00Z' };

const project: Project = {
  ...base,
  id: 'p1',
  name: 'Site vitrine',
  goal: 'Lancer le site avant janvier.',
  context_summary: '',
  status: 'active',
  color: 'ocre',
  repo_url: '',
  claude_kit: true,
};

function task(id: string, title: string, status: Task['status'], kind: Task['kind'] = 'other'): Task {
  return {
    ...base,
    id,
    project_id: 'p1',
    title,
    description: '',
    kind,
    status,
    position: 0,
    recommended_model_id: null,
    chosen_model_id: null,
    channel: null,
  };
}

test('regroupe les tâches par statut dans l’ordre du flux', () => {
  const text = buildProjectContext({
    project,
    tasks: [task('t2', 'Publier', 'done'), task('t1', 'Rédiger l’accueil', 'todo', 'writing')],
  });
  assert.match(text, /# Projet : Site vitrine/);
  assert.match(text, /_Non renseigné\._/);
  assert.ok(text.indexOf('### À faire') < text.indexOf('### Fini'));
  assert.match(text, /- Rédiger l’accueil \(Rédaction\) \[id: t1\]/);
});

test('n’inclut que les notes les plus récentes, tronquées', () => {
  const notes: Note[] = [1, 2, 3].map((i) => ({
    ...base,
    id: `n${i}`,
    project_id: 'p1',
    task_id: null,
    title: `Note ${i}`,
    body: 'x'.repeat(1000),
    created_at: `2026-12-0${i}T00:00:00Z`,
  }));
  const text = buildProjectContext({ project, tasks: [], notes, maxNotes: 2 });
  assert.match(text, /_Aucune tâche\._/);
  assert.ok(text.includes('### Note 3') && text.includes('### Note 2'));
  assert.ok(!text.includes('### Note 1'));
  assert.ok(text.includes('x'.repeat(600) + '…'));
});

test('la consigne de tâche reprend le contexte et la tâche', () => {
  const t = task('t1', 'Rédiger l’accueil', 'todo', 'writing');
  const text = buildTaskPrompt({ project, tasks: [t], task: t });
  assert.match(text, /# Ta tâche : Rédiger l’accueil/);
  assert.match(text, /Type : Rédaction/);
  assert.match(text, /Réponds en français/);
});
