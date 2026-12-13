import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  accountLabel,
  agentPose,
  buildBoard,
  buildCards,
  buildTimeline,
  columnOf,
  formatSpan,
  formatTokens,
  isCorrection,
  modelLabel,
  orchestrationGroups,
  originalPrompt,
  parseVerdict,
  reportSummary,
  sumTokens,
  summarizeCapacity,
  type AgentChat,
  type AgentInput,
  type AgentMessage,
} from './agents.ts';
import { MAX_OPEN_CHANTIERS, MAX_PARALLEL_CHANTIERS } from './chantiers.ts';
import { fixtureTask } from './fixtures.ts';
import { WORKER_CONTINUE_PROMPT } from './master.ts';

const T0 = Date.parse('2026-12-09T10:00:00Z');
const at = (min: number) => new Date(T0 + min * 60_000).toISOString();

const ID1 = '3f9a1c2b-0000-4000-8000-000000000001';
const ID2 = '7a7a7a7a-0000-4000-8000-000000000002';

const chats: AgentChat[] = [
  { id: 'cm', kind: 'master', task_id: null, project_id: 'p1' },
  { id: 'cw1', kind: 'worker', task_id: ID1, project_id: 'p1' },
  { id: 'cw2', kind: 'worker', task_id: ID2, project_id: 'p1' },
];

function msg(over: Partial<AgentMessage> & Pick<AgentMessage, 'id' | 'chat_id' | 'role'>): AgentMessage {
  return {
    status: 'done',
    profile_id: null,
    model: null,
    usage: null,
    notice: null,
    kind: 'text',
    chantier_id: null,
    actions: [],
    content: '',
    created_at: at(0),
    updated_at: at(0),
    ...over,
  };
}

test('petits formats', () => {
  assert.equal(accountLabel('claude-2'), 'Claude 2');
  assert.equal(accountLabel('antigravity'), 'Gemini');
  assert.equal(accountLabel(null), null);
  assert.equal(modelLabel('claude-opus-5-5'), 'Opus');
  assert.equal(modelLabel('claude-sonnet-5-5'), 'Sonnet');
  assert.equal(modelLabel(''), null);
  assert.equal(formatSpan(45_000), '45 s');
  assert.equal(formatSpan(12 * 60_000), '12 min');
  assert.equal(formatSpan(125 * 60_000), '2 h 05');
  assert.equal(formatSpan(28 * 3600_000), '1 j 4 h');
  assert.equal(formatTokens(950), '950');
  assert.equal(formatTokens(12_340), '12 k');
  assert.equal(formatTokens(1_200_000), '1,2 M');
});

test('capacité : places, file et plafond de chantiers ouverts', () => {
  const tasks = [
    fixtureTask({ id: 'a', run_state: 'running' }),
    fixtureTask({ id: 'b', run_state: 'running' }),
    fixtureTask({ id: 'c', run_state: 'queued' }),
    fixtureTask({ id: 'd', run_state: 'reported' }),
    fixtureTask({ id: 'e', run_state: 'merged' }),
    fixtureTask({ id: 'f', run_state: 'draft' }),
    fixtureTask({ id: 'g', run_state: 'failed', project_id: 'p2' }),
  ];
  const c = summarizeCapacity(tasks);
  assert.equal(c.running, 2);
  assert.equal(c.maxParallel, MAX_PARALLEL_CHANTIERS);
  assert.equal(c.queued, 1);
  assert.equal(c.open, 5); // 2 en cours + file + rapport + échec ; ni fusionné ni brouillon
  assert.equal(c.busiestProject, 4);
  assert.equal(c.maxOpen, MAX_OPEN_CHANTIERS);
  assert.equal(summarizeCapacity([]).busiestProject, 0);
});

test('sumTokens : somme entrée + sortie, null sans mesure', () => {
  assert.equal(sumTokens([]), null);
  assert.equal(sumTokens([{ usage: null }, { usage: {} }]), null);
  assert.equal(sumTokens([{ usage: { input_tokens: 100, output_tokens: 50 } }, { usage: { output_tokens: 10 } }, { usage: null }]), 160);
});

test('colonnes : correction = nouveau passage demandé par le Master', () => {
  assert.equal(columnOf({ run_state: 'draft', attempt: 0 }), null);
  assert.equal(columnOf({ run_state: 'queued', attempt: 0 }), 'queued');
  assert.equal(columnOf({ run_state: 'running', attempt: 1 }), 'running');
  assert.equal(columnOf({ run_state: 'running', attempt: 2 }, 1), 'correction');
  // Redémarrage du serveur : 2e passage sans prompt de correction.
  assert.equal(columnOf({ run_state: 'running', attempt: 2 }, 0), 'running');
  assert.equal(columnOf({ run_state: 'queued', attempt: 1 }, 1), 'correction');
  assert.equal(columnOf({ run_state: 'queued', attempt: 1 }, 0), 'queued');
  assert.equal(columnOf({ run_state: 'running', attempt: 2 }, null), 'correction');
  assert.equal(columnOf({ run_state: 'reported', attempt: 1 }), 'review');
  assert.equal(columnOf({ run_state: 'merging', attempt: 1 }), 'merged');
  assert.equal(columnOf({ run_state: 'merged', attempt: 1 }), 'merged');
  for (const s of ['failed', 'cancelled', 'closed'] as const) assert.equal(columnOf({ run_state: s, attempt: 1 }), 'closed');
  assert.equal(isCorrection({ run_state: 'reported', attempt: 3 }, 5), false);
});

function sample(): AgentInput {
  const tasks = [
    fixtureTask({ id: ID1, title: 'Écran de connexion', run_state: 'running', attempt: 2, created_at: at(0), updated_at: at(40), queued_at: at(1), prompt: 'Fais l’écran.' }),
    fixtureTask({ id: ID2, title: 'Notifications', run_state: 'queued', attempt: 0, created_at: at(5), updated_at: at(6), queued_at: at(6) }),
    fixtureTask({ id: 'draft-1', title: 'Brouillon', run_state: 'draft' }),
  ];
  const messages = [
    msg({ id: 'u1', chat_id: 'cw1', role: 'user', content: 'Fais l’écran.', created_at: at(1) }),
    msg({ id: 'a1', chat_id: 'cw1', role: 'assistant', profile_id: 'claude-1', model: 'claude-sonnet-5-5', usage: { input_tokens: 1000, output_tokens: 500 }, created_at: at(2), updated_at: at(20) }),
    msg({ id: 'u2', chat_id: 'cw1', role: 'user', content: 'Corrige le titre.', created_at: at(30) }),
    msg({ id: 'a2', chat_id: 'cw1', role: 'assistant', status: 'running', profile_id: 'claude-2', model: 'claude-sonnet-5-5', notice: 'Limite atteinte sur Claude 1 : réponse faite avec Claude 2.', usage: { input_tokens: 200, output_tokens: 100 }, created_at: at(31) }),
  ];
  return { tasks, chats, messages };
}

test('cartes : compte, modèle, tokens, correction, brouillons écartés', () => {
  const cards = buildCards(sample(), { now: T0 + 60 * 60_000 });
  assert.equal(cards.length, 2);
  const c1 = cards.find((c) => c.id === ID1)!;
  assert.equal(c1.shortId, '3f9a1c2b');
  assert.equal(c1.column, 'correction');
  assert.equal(c1.account, 'Claude 2');
  assert.equal(c1.model, 'Sonnet');
  assert.equal(c1.tokens, 1800);
  assert.equal(c1.working, true);
  assert.equal(c1.elapsedText, 'travaille depuis 29 min'); // depuis le passage en cours (31 min)
  const c2 = cards.find((c) => c.id === ID2)!;
  assert.equal(c2.column, 'queued');
  assert.equal(c2.tokens, null);
  assert.equal(c2.account, null);
  assert.equal(c2.working, false);
  assert.equal(c2.elapsedText, 'attend depuis 54 min');
});

test('cartes : un chantier terminé affiche sa durée', () => {
  const task = fixtureTask({ id: ID1, run_state: 'merged', attempt: 1, created_at: at(0), updated_at: at(80) });
  const [card] = buildCards({ tasks: [task], chats, messages: [] }, { now: T0 + 999 * 60_000 });
  assert.equal(card.elapsedText, 'a duré 1 h 20');
  assert.equal(card.column, 'merged');
});

test('tableau : six colonnes, terminées limitées, fusion en cours toujours visible', () => {
  const tasks = [
    ...Array.from({ length: 4 }, (_, i) => fixtureTask({ id: `m${i}`, run_state: 'merged', attempt: 1, updated_at: at(i) })),
    fixtureTask({ id: 'mg', run_state: 'merging', attempt: 1, updated_at: at(-100) }),
    fixtureTask({ id: 'r', run_state: 'reported', attempt: 1 }),
  ];
  const board = buildBoard(buildCards({ tasks, chats: [], messages: [] }, { now: T0 }), 2);
  assert.deepEqual(board.map((c) => c.label), ['En file', 'En cours', 'À relire', 'En correction', 'Fusionné', 'Fermé / échec']);
  const merged = board.find((c) => c.id === 'merged')!;
  assert.deepEqual(merged.cards.map((c) => c.id), ['m3', 'm2', 'mg']);
  assert.equal(merged.hidden, 2);
  assert.equal(board.find((c) => c.id === 'review')!.cards.length, 1);
});

test('schéma : chantiers actifs par projet, ceux qui travaillent d’abord', () => {
  const tasks = [
    fixtureTask({ id: 'q', run_state: 'queued', updated_at: at(1) }),
    fixtureTask({ id: 'r', run_state: 'running', attempt: 1, updated_at: at(2) }),
    fixtureTask({ id: 'm', run_state: 'merged', attempt: 1 }),
    fixtureTask({ id: 'o', run_state: 'running', attempt: 1, project_id: 'p9' }),
  ];
  const cards = buildCards({ tasks, chats: [], messages: [] }, { now: T0 });
  const groups = orchestrationGroups(cards, [
    { id: 'p1', name: 'Recettes', color: 'ocre' },
    { id: 'p2', name: 'Vide' },
  ]);
  assert.equal(groups.length, 1);
  assert.deepEqual(groups[0].nodes.map((n) => n.id), ['r', 'q']);
});

test('résumé de rapport : sans le diff', () => {
  const report = 'Rapport du chantier\n\nRésumé de Claude Code :\nJ’ai fait X.\nEt Y.\n\nFichiers modifiés (git diff --stat) :\n a.ts | 2 +-';
  assert.equal(reportSummary(report), 'J’ai fait X.\nEt Y.');
  assert.equal(reportSummary('  '), '');
  assert.equal(reportSummary('Texte libre'), 'Texte libre');
  assert.ok(reportSummary('x'.repeat(50), 10).endsWith('…'));
});

test('verdict : lu dans la réponse du Master', () => {
  assert.equal(parseVerdict('Relu.\n**Verdict : OK.**'), 'OK');
  assert.equal(parseVerdict('Verdict : à corriger'), 'à corriger');
  assert.equal(parseVerdict('Rien à dire'), null);
});

test('frise : créé, lancé, bascule, rapport, verdict, correction, fusion', () => {
  const task = fixtureTask({ id: ID1, run_state: 'merged', attempt: 2, created_at: at(0), updated_at: at(90), queued_at: at(1) });
  const messages: AgentMessage[] = [
    msg({ id: 'u1', chat_id: 'cw1', role: 'user', content: 'Prompt d’origine', created_at: at(1) }),
    msg({ id: 'a1', chat_id: 'cw1', role: 'assistant', profile_id: 'claude-1', model: 'claude-sonnet-5-5', created_at: at(2) }),
    msg({ id: 'u2', chat_id: 'cw1', role: 'user', content: 'Corrige le titre.', created_at: at(40) }),
    msg({ id: 'a2', chat_id: 'cw1', role: 'assistant', profile_id: 'claude-2', model: 'claude-sonnet-5-5', notice: 'Limite atteinte sur Claude 1.', created_at: at(41) }),
    msg({ id: 'u3', chat_id: 'cw1', role: 'user', content: WORKER_CONTINUE_PROMPT, created_at: at(45) }),
    msg({
      id: 'r1', chat_id: 'cm', role: 'user', kind: 'report', chantier_id: ID1, created_at: at(30),
      content: '[Rapport automatique d’IA Master, ce n’est pas un message d’Antoine]\nRapport du chantier « Écran » [3f9a1c2b], tentative 1.\nPR : #12 https://github.com/a/b/pull/12\nTests : réussis',
    }),
    msg({ id: 'm1', chat_id: 'cm', role: 'assistant', content: 'Relu [3f9a1c2b]. Verdict : à corriger', created_at: at(31), updated_at: at(35) }),
    msg({
      id: 'm2', chat_id: 'cm', role: 'assistant', content: 'Fusion.', created_at: at(80), updated_at: at(85),
      actions: [{ kind: 'fusionner', status: 'done', message: 'PR fusionnée.', chantier_id: ID1 }],
    }),
    msg({
      id: 'e1', chat_id: 'cm', role: 'user', kind: 'event', chantier_id: ID1, created_at: at(88),
      content: '[Information automatique d’IA Master]\nChantier « Écran » [3f9a1c2b] : la PR est fusionnée.',
    }),
  ];
  const events = buildTimeline(task, { tasks: [task], chats, messages });
  const kinds = events.map((e) => e.kind);
  assert.deepEqual(kinds, ['created', 'started', 'report', 'verdict', 'correction', 'started', 'switch', 'resume', 'merge', 'merged']);
  assert.equal(events.find((e) => e.kind === 'correction')!.prompt, 'Corrige le titre.');
  assert.equal(events.find((e) => e.kind === 'switch')!.detail, 'Limite atteinte sur Claude 1.');
  assert.match(events.find((e) => e.kind === 'verdict')!.title, /à corriger/);
  assert.match(events.find((e) => e.kind === 'report')!.detail ?? '', /PR n° 12/);
  assert.equal(events.filter((e) => e.kind === 'merged').length, 1);
});

test('frise : fermeture par le Master avec sa raison, états finaux sans message', () => {
  const closed = fixtureTask({ id: ID2, run_state: 'cancelled', created_at: at(0), updated_at: at(10) });
  const messages = [
    msg({
      id: 'm1', chat_id: 'cm', role: 'assistant', created_at: at(9), updated_at: at(10),
      actions: [{ kind: 'fermer', status: 'done', message: 'Chantier fermé. Raison : doublon', chantier_id: ID2 }],
    }),
  ];
  const ev = buildTimeline(closed, { tasks: [closed], chats, messages });
  const last = ev[ev.length - 1];
  assert.equal(last.kind, 'closed');
  assert.equal(last.detail, 'doublon');

  const failed = fixtureTask({ id: ID1, run_state: 'failed', attention: 'Le moteur a planté', created_at: at(0), updated_at: at(5) });
  const ev2 = buildTimeline(failed, { tasks: [failed], chats, messages: [] });
  assert.equal(ev2[ev2.length - 1].kind, 'failed');
  assert.equal(ev2[ev2.length - 1].detail, 'Le moteur a planté');
});

test('prompt d’origine : champ du chantier, sinon premier message de la session', () => {
  const input = sample();
  assert.equal(originalPrompt(input.tasks[0], input), 'Fais l’écran.');
  assert.equal(originalPrompt({ id: ID1, prompt: '' }, input), 'Fais l’écran.');
  assert.equal(originalPrompt({ id: 'inconnu', prompt: '' }, input), '');
});

test('rangement sur le tableau : « Fusionné », puis « Fermé », puis plus rien (Historique)', () => {
  // Modifié bien après la fusion : seule finished_at compte.
  const tasks = [
    fixtureTask({ id: 'm', run_state: 'merged', attempt: 1, created_at: at(-60), updated_at: at(60 * 24 * 30), finished_at: at(0) }),
    fixtureTask({ id: 'f', run_state: 'failed', updated_at: at(0) }),
  ];
  const cards = (hours: number) => buildCards({ tasks, chats: [], messages: [] }, { now: T0 + hours * 3_600_000 });
  const merged = (hours: number) => cards(hours).find((c) => c.id === 'm');
  assert.equal(merged(1)?.column, 'merged');
  assert.equal(merged(1)?.elapsedText, 'a duré 1 h 00');
  assert.equal(merged(25)?.column, 'closed');
  assert.equal(merged(25)?.stateLabel, 'Fusionné');
  assert.equal(merged(24 * 8), undefined);
  assert.deepEqual(cards(24 * 90).map((c) => [c.id, c.column]), [['f', 'closed']]);
});

test('un échec ancien reste visible sous beaucoup de chantiers fermés', () => {
  const tasks = [
    ...Array.from({ length: 3 }, (_, i) => fixtureTask({ id: `c${i}`, run_state: 'closed', finished_at: at(i) })),
    fixtureTask({ id: 'f', run_state: 'failed', updated_at: at(-10_000) }),
  ];
  const closed = buildBoard(buildCards({ tasks, chats: [], messages: [] }, { now: T0 }), 2).find((c) => c.id === 'closed')!;
  assert.deepEqual(closed.cards.map((c) => c.id), ['c2', 'c1', 'f']);
  assert.equal(closed.hidden, 1);
});

test('agentPose : une pose par état, la correction passe avant la file et le travail', () => {
  const pose = (state: Parameters<typeof agentPose>[0]['state'], column: Parameters<typeof agentPose>[0]['column']) =>
    agentPose({ state, column });
  assert.equal(pose('running', 'running'), 'working');
  assert.equal(pose('queued', 'queued'), 'queued');
  assert.equal(pose('reported', 'review'), 'review');
  assert.equal(pose('running', 'correction'), 'fixing');
  assert.equal(pose('queued', 'correction'), 'fixing');
  assert.equal(pose('merging', 'merged'), 'merging');
  assert.equal(pose('merged', 'merged'), 'merged');
  assert.equal(pose('closed', 'closed'), 'merged');
  assert.equal(pose('failed', 'closed'), 'failed');
});
