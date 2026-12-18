import assert from 'node:assert/strict';
import { test } from 'node:test';

import { buildCards, type AgentInput } from './agents.ts';
import { canPause, canResume, chantierActions, chantierTone, isPaused, RUN_STATES, sortChantiers, type RunState } from './chantiers.ts';
import { fixtureProject, fixtureTask } from './fixtures.ts';
import { buildMasterStateNote, isWorkerResumePrompt, WORKER_CONTINUE_PROMPT, WORKER_PAUSE_RESUME_PROMPT } from './master.ts';

const PAUSED = '2026-12-18T10:00:00Z';

test('pause : seulement un chantier en file ou en cours, avec une date de pause', () => {
  for (const run_state of RUN_STATES) {
    const open = run_state === 'queued' || run_state === 'running';
    assert.equal(isPaused({ run_state, paused_at: PAUSED }), open, `${run_state} en pause`);
    assert.equal(isPaused({ run_state, paused_at: null }), false, `${run_state} sans pause`);
    assert.equal(isPaused({ run_state }), false, `${run_state} sans colonne`);
    assert.equal(canPause({ run_state, paused_at: null }), open, `${run_state} : pause possible`);
    assert.equal(canPause({ run_state, paused_at: PAUSED }), false, `${run_state} : déjà en pause`);
    assert.equal(canResume({ run_state, paused_at: PAUSED }), open, `${run_state} : reprise possible`);
    assert.equal(canResume({ run_state, paused_at: null }), false, `${run_state} : rien à reprendre`);
  }
});

test('actions : pause ou reprise en premier, seulement quand paused_at est connu', () => {
  const act = (run_state: RunState, paused_at: string | null) => chantierActions({ run_state, pr_number: null, paused_at });
  assert.deepEqual(act('queued', null), ['pause', 'abandon']);
  assert.deepEqual(act('running', null), ['pause', 'abandon']);
  assert.deepEqual(act('queued', PAUSED), ['resume', 'abandon']);
  assert.deepEqual(act('running', PAUSED), ['resume', 'abandon']);
  // Les autres états ne changent pas.
  assert.deepEqual(act('failed', null), ['retry', 'abandon']);
  assert.deepEqual(act('draft', null), ['finish', 'abandon']);
  assert.deepEqual(act('merged', null), []);
  // Sans paused_at du tout : comme avant.
  assert.deepEqual(chantierActions({ run_state: 'queued', pr_number: null }), ['abandon']);
});

test('pastille : « en pause » pour un chantier en pause, le reste ne change pas', () => {
  assert.equal(chantierTone({ run_state: 'queued', attention: '', paused_at: PAUSED }), 'paused');
  assert.equal(chantierTone({ run_state: 'running', attention: '', paused_at: PAUSED }), 'paused');
  assert.equal(chantierTone({ run_state: 'queued', attention: '', paused_at: null }), 'waiting');
  assert.equal(chantierTone({ run_state: 'running', attention: '', paused_at: null }), 'active');
  // Une date de pause périmée sur un autre état est ignorée.
  assert.equal(chantierTone({ run_state: 'reported', attention: '', paused_at: PAUSED }), 'active');
});

test('liste : les chantiers en pause passent après ceux qui travaillent, avant ceux qui attendent', () => {
  const mk = (id: string, run_state: RunState, paused_at: string | null = null) =>
    fixtureTask({ id, run_state, paused_at, created_at: `2026-12-0${id.length}T10:00:00Z`, updated_at: '2026-12-10T10:00:00Z' });
  const sorted = sortChantiers([mk('attente', 'queued'), mk('pause', 'running', PAUSED), mk('travail', 'running'), mk('fini', 'merged')]);
  assert.deepEqual(
    sorted.map((c) => c.id),
    ['travail', 'pause', 'attente', 'fini'],
  );
});

test('état automatique du Master : « En pause (par Antoine) »', () => {
  const chantiers = [
    fixtureTask({ id: '3f9a1c2b-1111-4222-8333-444455556666', title: 'Connexion', run_state: 'queued', paused_at: PAUSED, created_at: '2026-12-09T10:00:00Z' }),
    fixtureTask({ id: '4a0b2d3c-1111-4222-8333-444455556666', title: 'Accueil', run_state: 'queued', created_at: '2026-12-09T10:05:00Z' }),
  ];
  const note = buildMasterStateNote({ project: fixtureProject(), chantiers });
  assert.match(note, /- \[3f9a1c2b\] « Connexion » : En pause \(par Antoine\)/);
  assert.match(note, /- \[4a0b2d3c\] « Accueil » : En file/);
});

test('message de reprise après pause : reconnu comme une reprise, pas comme une correction', () => {
  assert.match(WORKER_PAUSE_RESUME_PROMPT, /^Reprise après une pause manuelle/);
  assert.equal(isWorkerResumePrompt(WORKER_PAUSE_RESUME_PROMPT), true);
  assert.equal(isWorkerResumePrompt(WORKER_CONTINUE_PROMPT), true);
  assert.equal(isWorkerResumePrompt('Corrige le bouton.'), false);
});

test('carte du Plateau : un chantier en pause le dit', () => {
  const input = {
    tasks: [fixtureTask({ id: 't1', title: 'Connexion', run_state: 'queued', paused_at: PAUSED, branch: '' })],
    chats: [],
    messages: [],
    quotas: [],
  } as unknown as AgentInput;
  const [card] = buildCards(input, { now: Date.parse('2026-12-18T12:00:00Z') });
  assert.equal(card.stateLabel, 'En pause');
  assert.equal(card.tone, 'paused');
});
