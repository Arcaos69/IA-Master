import assert from 'node:assert/strict';
import { test } from 'node:test';

import { RUN_STATES, type RunState } from './chantiers.ts';
import { canDeleteProject, PROJECT_DELETE_BLOCKED_TEXT } from './project-delete.ts';

const tasks = (...states: RunState[]) => states.map((run_state) => ({ run_state }));

test('un projet sans chantier peut être supprimé', () => {
  assert.deepEqual(canDeleteProject([]), { allowed: true });
});

test('seuls des chantiers terminés (fusionné, abandonné, clos) : suppression permise', () => {
  assert.deepEqual(canDeleteProject(tasks('merged', 'cancelled', 'closed')), { allowed: true });
});

test('un chantier en cours ou en file bloque, avec la phrase prévue', () => {
  for (const state of ['running', 'queued'] as const) {
    const check = canDeleteProject(tasks('merged', state));
    assert.equal(check.allowed, false);
    if (!check.allowed) {
      assert.equal(check.reason, PROJECT_DELETE_BLOCKED_TEXT);
      assert.equal(check.blocking, 1);
    }
  }
});

test('tout état non terminé bloque, tout état terminé laisse passer', () => {
  for (const state of RUN_STATES) {
    const finished = state === 'merged' || state === 'cancelled' || state === 'closed';
    assert.equal(canDeleteProject(tasks(state)).allowed, finished, state);
  }
});

test('compte les chantiers qui bloquent', () => {
  const check = canDeleteProject(tasks('running', 'queued', 'merged'));
  assert.equal(!check.allowed && check.blocking, 2);
});
