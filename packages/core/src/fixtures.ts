// Données de test partagées par les tests du paquet (jamais importé par l'app ni par les fonctions).
import type { Note, Project, Task } from './database.ts';

const base = { owner_id: 'u', created_at: '2026-12-09T10:00:00Z', updated_at: '2026-12-09T10:00:00Z' };

export function fixtureProject(over: Partial<Project> = {}): Project {
  return {
    ...base,
    id: 'p1',
    name: 'Appli de recettes',
    goal: 'Gérer mes recettes',
    context_summary: 'PWA Expo',
    status: 'active',
    color: 'ocre',
    repo_url: 'https://github.com/antoine/recettes',
    claude_kit: true,
    auto_merge: true,
    ...over,
  };
}

export function fixtureTask(over: Partial<Task> = {}): Task {
  return {
    ...base,
    id: 't1',
    project_id: 'p1',
    title: 'Écran de connexion',
    description: '',
    kind: 'code',
    status: 'todo',
    position: 0,
    recommended_model_id: null,
    chosen_model_id: null,
    channel: null,
    prompt: '',
    run_state: 'draft',
    attempt: 0,
    branch: '',
    pr_number: null,
    pr_url: '',
    worker_chat_id: null,
    last_report: '',
    attention: '',
    engine_id: null,
    queued_at: null,
    depends_on: null,
    finished_at: null,
    paused_at: null,
    ...over,
  };
}

export function fixtureNote(over: Partial<Note> = {}): Note {
  return { ...base, id: 'n1', project_id: 'p1', task_id: null, title: '', body: 'Brancher les notifications', kind: 'step', ...over };
}
