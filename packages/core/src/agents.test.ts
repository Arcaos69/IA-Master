import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  afterLine,
  accountLabel,
  agentPose,
  badgeOf,
  showMasterWhip,
  batterySlots,
  batteryView,
  buildCards,
  stationGroups,
  buildStage,
  buildTimeline,
  columnOf,
  diffStations,
  masterLine,
  shortName,
  tokenTier,
  topSmoker,
  wallTopBrick,
  type WallRow,
  elapsedTextAt,
  formatSpan,
  formatTokens,
  fusionWall,
  fitWall,
  wallCapacity,
  isCorrection,
  modelLabel,
  originalPrompt,
  parseVerdict,
  queueOrder,
  waitingCards,
  queueReasons,
  resumeNowCheck,
  type WaitContext,
  reportSummary,
  sumTokens,
  summarizeCapacity,
  type AgentChat,
  type AgentInput,
  type AgentMessage,
} from './agents.ts';
import { DEFAULT_PARALLEL_CHANTIERS,shortId } from './chantiers.ts';
import type { QuotaReading } from './database.ts';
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
  assert.equal(modelLabel('claude-opus-5-6'), 'Opus');
  assert.equal(modelLabel('claude-sonnet-5-6'), 'Sonnet');
  assert.equal(modelLabel(''), null);
  assert.equal(formatSpan(45_000), '45 s');
  assert.equal(formatSpan(12 * 60_000), '12 min');
  assert.equal(formatSpan(125 * 60_000), '2 h 05');
  assert.equal(formatSpan(28 * 3600_000), '1 j 4 h');
  assert.equal(formatTokens(950), '950');
  assert.equal(formatTokens(12_340), '12 k');
  assert.equal(formatTokens(1_200_000), '1,2 M');
});

test('capacité : places, file et chantiers ouverts sans maximum', () => {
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
  assert.equal(c.maxParallel, DEFAULT_PARALLEL_CHANTIERS);
  assert.equal(c.queued, 1);
  assert.equal(c.open, 5); // 2 en cours + file + rapport + échec ; ni fusionné ni brouillon
  const many = summarizeCapacity(Array.from({ length: 150 }, (_, i) => fixtureTask({ id: `q${i}`, run_state: 'queued' })));
  assert.deepEqual(many, { running: 0, maxParallel: DEFAULT_PARALLEL_CHANTIERS, queued: 150, open: 150 });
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
  assert.equal(columnOf({ run_state: 'merging', attempt: 1 }), 'merging');
  assert.equal(columnOf({ run_state: 'failed', attempt: 1 }), 'review');
  // Terminé : plus de station (brique du mur ou Historique).
  for (const s of ['merged', 'cancelled', 'closed'] as const) assert.equal(columnOf({ run_state: s, attempt: 1 }), null);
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
  assert.equal(c1.workingProfileId, 'claude-2'); // le passage en cours, pas la réponse d'avant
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
  assert.equal(card.column, null); // brique du mur, pas une station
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

test('rangement sur le tableau : une fusion reste 7 jours, fermé et annulé n’y sont plus, un échec reste à relire', () => {
  // Modifié bien après la fusion : seule finished_at compte.
  const tasks = [
    fixtureTask({ id: 'm', run_state: 'merged', attempt: 1, created_at: at(-60), updated_at: at(60 * 24 * 30), finished_at: at(0) }),
    fixtureTask({ id: 'f', run_state: 'failed', updated_at: at(0) }),
    fixtureTask({ id: 'c', run_state: 'closed', updated_at: at(0), finished_at: at(0) }),
    fixtureTask({ id: 'x', run_state: 'cancelled', updated_at: at(0), finished_at: at(0) }),
  ];
  const cards = (hours: number) => buildCards({ tasks, chats: [], messages: [] }, { now: T0 + hours * 3_600_000 });
  const merged = (hours: number) => cards(hours).find((c) => c.id === 'm');
  assert.equal(merged(1)?.elapsedText, 'a duré 1 h 00');
  assert.equal(merged(24 * 7 - 1)?.stateLabel, 'Fusionné');
  assert.equal(merged(24 * 7), undefined);
  assert.deepEqual(cards(1).map((c) => c.id).sort(), ['f', 'm']);
  assert.deepEqual(cards(24 * 90).map((c) => [c.id, c.column]), [['f', 'review']]);
});

test('agentPose : une pose par état, la correction passe avant la file et le travail', () => {
  const pose = (state: Parameters<typeof agentPose>[0]['state'], column: Parameters<typeof agentPose>[0]['column']) =>
    agentPose({ state, column });
  assert.equal(pose('running', 'running'), 'working');
  assert.equal(pose('queued', 'queued'), 'queued');
  assert.equal(pose('reported', 'review'), 'review');
  assert.equal(pose('running', 'correction'), 'fixing');
  assert.equal(pose('queued', 'correction'), 'fixing');
  assert.equal(pose('merging', 'merging'), 'merging');
  assert.equal(pose('merged', null), 'merged');
  assert.equal(pose('closed', null), 'merged');
  assert.equal(pose('failed', 'review'), 'failed');
});

test('showMasterWhip : le fouet seulement en pose « working » avec un chantier réellement en cours', () => {
  assert.equal(showMasterWhip({ pose: 'working', running: 1, workers: 0 }), true);
  assert.equal(showMasterWhip({ pose: 'working', running: 0, workers: 2 }), true);
  assert.equal(showMasterWhip({ pose: 'working', running: 0, workers: 0 }), false);
  assert.equal(showMasterWhip({ pose: 'idle', running: 0, workers: 0 }), false);
  assert.equal(showMasterWhip({ pose: 'idle', running: 2, workers: 2 }), false);
  assert.equal(showMasterWhip({ pose: 'merging', running: 2, workers: 2 }), false);
  assert.equal(showMasterWhip({ pose: 'review', running: 2, workers: 2 }), false);
});

// ---------------------------------------------------------------------------
// Le Plateau
// ---------------------------------------------------------------------------

type FixtureTask = ReturnType<typeof fixtureTask>;
const NOW = T0 + 100 * 60_000;
const cardsOf = (tasks: FixtureTask[]) => buildCards({ tasks, chats: [], messages: [] }, { now: NOW });
const stageOf = (tasks: FixtureTask[]) => buildStage(cardsOf(tasks));

test('elapsedTextAt : la même phrase que des cartes reconstruites à cette heure, sans les reconstruire', () => {
  const tasks = [
    fixtureTask({ id: 'run', run_state: 'running', updated_at: at(20) }),
    fixtureTask({ id: 'wait', run_state: 'queued', queued_at: at(10), updated_at: at(10) }),
    fixtureTask({ id: 'bad', run_state: 'failed', updated_at: at(27) }),
  ];
  const later = NOW + 75 * 60_000;
  const fresh = buildCards({ tasks, chats: [], messages: [] }, { now: later });
  for (const card of cardsOf(tasks)) {
    const expected = card.state === 'failed' ? card.elapsedText : fresh.find((c) => c.id === card.id)!.elapsedText;
    assert.equal(elapsedTextAt(card, NOW, later), expected);
  }
});

test('buildStage : stations, rang dans la file, chantiers qui restent des personnages', () => {
  const stage = stageOf([
    fixtureTask({ id: 'q-new', run_state: 'queued', queued_at: at(30), updated_at: at(30) }),
    fixtureTask({ id: 'q-old', run_state: 'queued', queued_at: at(10), updated_at: at(10) }),
    fixtureTask({ id: 'run', run_state: 'running', updated_at: at(20) }),
    fixtureTask({ id: 'rep', run_state: 'reported', updated_at: at(25) }),
    fixtureTask({ id: 'mrg', run_state: 'merging', updated_at: at(26), pr_number: 64 }),
    fixtureTask({ id: 'bad', run_state: 'failed', updated_at: at(27) }),
    fixtureTask({ id: 'dra', run_state: 'draft' }),
  ]);
  const by = Object.fromEntries(stage.characters.map((c) => [c.id, c]));
  assert.equal(stage.characters.length, 6);
  assert.equal(by['q-old'].rank, 1);
  assert.equal(by['q-new'].rank, 2);
  assert.equal(by.run.station, 'running');
  assert.equal(by.run.rank, null);
  assert.equal(by.rep.station, 'review');
  assert.equal(by.mrg.station, 'merging');
  assert.equal(by.mrg.pose, 'merging');
  assert.equal(by.bad.station, 'review');
  assert.equal(by.bad.pose, 'failed');
});

test('queueOrder : le plus ancien d’abord, un dépendant toujours après sa dépendance', () => {
  const item = (id: string, queuedAt: number, dependsOn: string | null = null) => ({ id, queuedAt: at(queuedAt), dependsOn });
  const ids = (l: { id: string }[]) => l.map((i) => i.id);
  // « a » est le plus ancien mais attend « c », plus récent : c passe avant a ; b (indépendant) garde sa place.
  assert.deepEqual(ids(queueOrder([item('a', 1, 'c'), item('b', 2), item('c', 3)])), ['c', 'a', 'b']);
  // Chaîne : c après b après a, quel que soit l’ordre d’entrée.
  assert.deepEqual(ids(queueOrder([item('c', 1, 'b'), item('b', 2, 'a'), item('a', 3)])), ['a', 'b', 'c']);
  // Dépendance absente de la liste (déjà fusionnée, ou en cours) : l’ordre normal s’applique.
  assert.deepEqual(ids(queueOrder([item('z', 5, 'ailleurs'), item('y', 4)])), ['y', 'z']);
  // Un cycle ne boucle pas et ne perd personne.
  assert.deepEqual(ids(queueOrder([item('a', 1, 'b'), item('b', 2, 'a')])).sort(), ['a', 'b']);
  // Pas de mutation de l’entrée.
  const input = [item('a', 2), item('b', 1)];
  queueOrder(input);
  assert.deepEqual(ids(input), ['a', 'b']);
});

test('buildStage : le rang suit l’ordre réel de passage, dépendants après leur dépendance', () => {
  const stage = stageOf([
    fixtureTask({ id: 'q-1', run_state: 'queued', queued_at: at(10), depends_on: 'q-3' }),
    fixtureTask({ id: 'q-2', run_state: 'queued', queued_at: at(20) }),
    fixtureTask({ id: 'q-3', run_state: 'queued', queued_at: at(30) }),
  ]);
  const rank = Object.fromEntries(stage.characters.map((c) => [c.id, c.rank]));
  assert.deepEqual(rank, { 'q-3': 1, 'q-1': 2, 'q-2': 3 });
});

const waitCtx = (over: Partial<WaitContext> = {}): WaitContext => ({
  now: NOW,
  resumes: [],
  maxParallel: 3,
  running: 0,
  engines: [],
  focusProfileId: null,
  ...over,
});
const reasonsOf = (tasks: FixtureTask[], over: Partial<WaitContext> = {}) => queueReasons(cardsOf(tasks), tasks, waitCtx(over));
const queued = (id: string, min: number, over: Partial<FixtureTask> = {}) =>
  fixtureTask({ id, title: id, run_state: 'queued', queued_at: at(min), ...over });
// NOW = 12 h 40 à Paris ; at(770) = 23 h 50 le même jour.
const resume = (task_id: string, min = 770, profile_id = 'claude-2') => ({ task_id, profile_id, prevue_a: at(min) });

test('queueReasons : dépendance ouverte, fusionnée, abandonnée', () => {
  const tasks = [fixtureTask({ id: 'dep', title: 'Base', run_state: 'running' }), queued('suite', 10, { depends_on: 'dep' })];
  assert.equal(reasonsOf(tasks).get('suite')!.text, 'Attend la fusion de « Base »');
  const merged = [fixtureTask({ id: 'dep', title: 'Base', run_state: 'merged', finished_at: at(90) }), tasks[1]];
  assert.equal(reasonsOf(merged).get('suite')!.cause, 'unknown');
  const lost = [fixtureTask({ id: 'dep', title: 'Base', run_state: 'cancelled' }), tasks[1]];
  assert.deepEqual(reasonsOf(lost).get('suite'), {
    cause: 'abandoned',
    text: 'Attend « Base », qui a été abandonné ou a échoué : le Master doit décider.',
  });
});

test('queueReasons : reprise programmée (heure de Paris, autre jour, heure passée, mode focus)', () => {
  const tasks = [queued('a', 1)];
  const text = (over: Partial<WaitContext>) => reasonsOf(tasks, over).get('a')!.text;
  assert.equal(text({ resumes: [resume('a')] }), 'Reprise prévue à 23 h 50 sur Claude 2');
  assert.equal(text({ resumes: [resume('a', 2000)] }), 'Reprise prévue le 10/12 à 20 h 20 sur Claude 2');
  assert.equal(text({ resumes: [resume('a', 0)] }), 'Reprise prévue dans un instant sur Claude 2');
  assert.equal(text({ resumes: [resume('a')], focusProfileId: 'claude-2' }), 'Reprise prévue à 23 h 50 sur Claude 2 (mode focus)');
});

test('queueReasons : pause d’Antoine, moteur hors ligne, texte d’attention, places, cause inconnue', () => {
  const paused = [queued('a', 1, { paused_at: at(2) })];
  assert.equal(reasonsOf(paused, { resumes: [resume('a')] }).get('a')!.text, 'En pause : tu l’as mis en pause.');

  const server = { id: 'e1', kind: 'server' as const, last_seen_at: new Date(NOW - 10 * 60_000).toISOString() };
  const pc = { id: 'e2', kind: 'pc' as const, last_seen_at: new Date(NOW - 1000).toISOString() };
  const tasks = [queued('lie', 1, { engine_id: 'e1' }), queued('libre', 2)];
  const off = reasonsOf(tasks, { engines: [server, pc] });
  assert.equal(off.get('lie')!.text, 'Serveur hors ligne : il démarrera à son retour.');
  assert.equal(off.get('libre')!.cause, 'unknown');
  assert.equal(reasonsOf(tasks, { engines: [server] }).get('libre')!.cause, 'offline');
  assert.equal(reasonsOf(tasks).get('lie')!.cause, 'unknown'); // moteurs inconnus : rien n’est affirmé

  assert.equal(reasonsOf([queued('a', 1, { attention: 'GitHub est déconnecté.' })]).get('a')!.text, 'GitHub est déconnecté.');
  assert.equal(reasonsOf([queued('a', 1)], { running: 3 }).get('a')!.text, 'Aucune place libre (3 sur 3 occupées)');
  const two = reasonsOf([queued('a', 1), queued('b', 2)], { running: 2 });
  assert.equal(two.get('a')!.text, 'En file, pas encore démarré.');
  assert.equal(two.get('b')!.cause, 'full');
});

test('masterLine : la raison principale de la file remplace « Rien en cours »', () => {
  const say = (tasks: FixtureTask[], over: Partial<WaitContext> = {}) =>
    masterLine(cardsOf(tasks), [], NOW, reasonsOf(tasks, over));
  const four = ['a', 'b', 'c', 'd'].map((id, i) => queued(id, i));
  const resumes = four.map((t) => resume(t.id));
  assert.deepEqual(say(four, { resumes }), { text: '4 chantiers reprennent à 23 h 50 sur Claude 2', idle: true, focus: null });
  assert.equal(say(four, { resumes, focusProfileId: 'claude-2' }).text, '4 chantiers reprennent à 23 h 50 sur Claude 2 : mode focus');
  assert.equal(
    say(four.slice(0, 2), { resumes: [resume('a'), resume('b', 800)] }).text,
    '2 chantiers reprennent à partir de 23 h 50 sur Claude 2',
  );
  assert.equal(say([four[0]], { resumes: [resume('a')] }).text, '1 chantier reprend à 23 h 50 sur Claude 2');
  assert.equal(say(four, { running: 3 }).text, '4 chantiers attendent une place');
  assert.equal(say([queued('a', 1, { paused_at: at(2) })]).text, '1 chantier est en pause (par toi)');
  assert.equal(say([queued('a', 1)]).text, '1 chantier en file');
  assert.equal(say([]).text, 'Rien en cours');
});

test('resumeNowCheck : un bouton seulement s’il aurait un effet', () => {
  const reading = (profile_id: string, window: string, used_pct: number): QuotaReading => ({
    id: `${profile_id}-${window}`, owner_id: 'u', engine_id: 'e', profile_id, tool: 'claude', window, label: window,
    status: 'allowed', used_pct, resets_at: new Date(NOW + 134 * 60_000).toISOString(), source: 'officiel',
    measured_at: new Date(NOW - 60_000).toISOString(),
  });
  const full = reading('claude-2', 'five_hour', 100);
  const free = [reading('claude-1', 'five_hour', 0), reading('claude-1', 'seven_day', 0)];
  const base = { claudeIds: ['claude-1', 'claude-2'], resumeProfileId: 'claude-2', now: NOW, focus: null };
  assert.deepEqual(resumeNowCheck({ ...base, readings: [full, ...free] }), { ok: true });
  assert.deepEqual(resumeNowCheck({ ...base, readings: [full, reading('claude-1', 'five_hour', 100)] }), {
    ok: false,
    reason: 'Aucun compte Claude n’est libre. Claude 2 le sera à 14 h 55.',
  });
  assert.deepEqual(resumeNowCheck({ ...base, readings: [full, ...free], focus: { profileId: 'claude-2', until: null } }), {
    ok: false,
    reason: 'Mode focus : seul Claude 2 est autorisé, et il n’est pas libre. Reprise possible à 14 h 55.',
  });
  assert.equal(resumeNowCheck({ ...base, readings: free, paused: true }).ok, false);
  assert.equal(resumeNowCheck({ ...base, readings: free, offline: true }).ok, false);
});

test('waitingCards : la file dans l’ordre', () => {
  const cards = cardsOf([queued('b', 20), queued('a', 10), fixtureTask({ id: 'fini', run_state: 'reported' })]);
  assert.deepEqual(waitingCards(cards).map((c) => c.id), ['a', 'b']);
  assert.deepEqual(waitingCards([]), []);
});

test('afterLine : « Après : titre (état) » seulement avec une dépendance', () => {
  const tasks = [fixtureTask({ id: 'dep', title: 'Base', run_state: 'running' })];
  assert.equal(afterLine({ depends_on: null }, tasks), null);
  assert.equal(afterLine({ depends_on: 'dep' }, tasks), 'Après : Base (En cours)');
  assert.equal(afterLine({ depends_on: '3f9a1c2b-1111-4222-8333-444455556666' }, tasks), 'Après : chantier 3f9a1c2b');
});

test('buildStage : un chantier en correction s’installe à En correction', () => {
  const stage = stageOf([fixtureTask({ id: ID1, run_state: 'running', attempt: 2, updated_at: at(40) })]);
  // Sans messages connus, `attempt` seul décide : 2e passage = correction.
  assert.equal(stage.characters[0].station, 'correction');
  assert.equal(stage.characters[0].pose, 'fixing');
});

test('buildStage : fermés, annulés et fusions terminées ne sont pas des personnages', () => {
  const stage = stageOf([
    fixtureTask({ id: 'm', run_state: 'merged', finished_at: at(50), updated_at: at(50) }),
    fixtureTask({ id: 'c1', run_state: 'closed', updated_at: at(60), finished_at: at(60) }),
    fixtureTask({ id: 'c2', run_state: 'cancelled', updated_at: at(70), finished_at: at(70) }),
    fixtureTask({ id: 'bad', run_state: 'failed', updated_at: at(1) }),
  ]);
  assert.deepEqual(stage.characters.map((c) => c.id), ['bad']);
  assert.equal(stage.characters[0].station, 'review');
  assert.equal(stage.characters[0].pose, 'failed');
});

test('buildStage : le compte qui travaille vient du passage en cours, pas d’un ancien passage', () => {
  assert.equal(stageOf([fixtureTask({ id: 'a', run_state: 'queued' })]).workingProfileId, null);
  const base = { id: ID1, run_state: 'running' as const, attempt: 2, updated_at: at(40) };
  const old = msg({ id: 'a1', chat_id: 'cw1', role: 'assistant', status: 'done', profile_id: 'claude-1', model: 'claude-opus-5-5', created_at: at(2) });
  const live = msg({ id: 'a2', chat_id: 'cw1', role: 'assistant', status: 'running', profile_id: 'claude-2', model: 'claude-opus-5-5', created_at: at(30) });
  const fix = msg({ id: 'u2', chat_id: 'cw1', role: 'user', content: 'Corrige.', created_at: at(29) });
  const stage = (messages: AgentInput['messages']) => buildStage(buildCards({ tasks: [fixtureTask(base)], chats, messages }, { now: NOW }));
  // Ancien passage sur Claude 1, nouveau sur Claude 2 : Claude 2 s'allume, au poste « En correction ».
  const first = msg({ id: 'u1', chat_id: 'cw1', role: 'user', content: 'Fais l’écran.', created_at: at(1) });
  const s = stage([first, old, fix, live]);
  assert.equal(s.workingProfileId, 'claude-2');
  assert.deepEqual(s.workers, [{ id: ID1, profileId: 'claude-2', station: 'correction' }]);
  // Passage en cours sans compte connu : ni batterie ni câble, même si une ancienne réponse avait un compte.
  const unknown = stage([old, fix, { ...live, profile_id: null }]);
  assert.equal(unknown.workingProfileId, null);
  assert.deepEqual(unknown.workers, []);
  // Rien ne travaille (réponse terminée, chantier à relire) : plus de câble.
  const done = buildStage(buildCards({ tasks: [fixtureTask({ ...base, run_state: 'reported' })], chats, messages: [old, live] }, { now: NOW }));
  assert.equal(done.workingProfileId, null);
  assert.deepEqual(done.workers, []);
});

test('fusionWall : 7 jours, une rangée par projet, briques récentes à gauche, projet le plus récent en haut', () => {
  const day = 24 * 60;
  const merged = (id: string, project: string, minutesAgo: number) =>
    fixtureTask({ id, project_id: project, run_state: 'merged', created_at: at(-20_000), finished_at: at(100 - minutesAgo), updated_at: at(100 - minutesAgo) });
  const cards = cardsOf([
    merged('a-new', 'pa', 120),
    merged('a-old', 'pa', 5 * day),
    merged('b-1', 'pb', 60),
    merged('c-1', 'pc', 3 * day),
    merged('c-2', 'pc', 180),
    merged('vieux', 'pd', 7 * day), // 7 jours pile : parti à l'Historique
    fixtureTask({ id: 'closed', project_id: 'pe', run_state: 'closed', finished_at: at(99), updated_at: at(99) }),
    fixtureTask({ id: 'run', project_id: 'pa', run_state: 'running' }),
  ]);
  const wall = fusionWall(cards, NOW);
  assert.deepEqual(wall.map((r) => r.projectId), ['pb', 'pa', 'pc']);
  assert.deepEqual(wall.map((r) => r.bricks.map((b) => b.id)), [['b-1'], ['a-new', 'a-old'], ['c-2', 'c-1']]);
  // La plus récente est la première brique : lastAt en vient.
  assert.deepEqual(wall.map((r) => r.lastAt), wall.map((r) => r.bricks[0].finishedAt));
  // À date égale : ordre stable par id.
  const tie = fusionWall(cardsOf([merged('t-b', 'pa', 60), merged('t-a', 'pa', 60), merged('t-0', 'pa', 90)]), NOW);
  assert.deepEqual(tie[0].bricks.map((b) => b.id), ['t-a', 't-b', 't-0']);
  // Un seul projet filtré donne une seule rangée.
  assert.equal(fusionWall(cards.filter((c) => c.projectId === 'pc'), NOW).length, 1);
  // Plus de limite à 12 briques.
  const many = cardsOf(Array.from({ length: 30 }, (_, i) => merged(`n${i}`, 'pa', 60 + i)));
  assert.equal(fusionWall(many, NOW)[0].bricks.length, 30);
  assert.deepEqual(fusionWall([], NOW), []);
});

test('wallCapacity : seulement les briques entières, au moins une', () => {
  assert.equal(wallCapacity(null, 44), 1); // pas encore mesuré
  for (const width of [-96, 0, 20, 43]) assert.equal(wallCapacity(width, 44), 1); // trop petit
  assert.equal(wallCapacity(220, 44), 5); // exact
  assert.equal(wallCapacity(219.999, 44), 5); // arrondi de mesure
  assert.equal(wallCapacity(219, 44), 4); // un pixel de moins : la 5e serait coupée
  assert.equal(wallCapacity(263, 44), 5);
  assert.equal(wallCapacity(1200, 44), 27); // grand
});

test('fitWall : les plus anciennes partent d’abord, et la limite de 7 jours reste', () => {
  const merged = (id: string, project_id: string, minutes: number) =>
    fixtureTask({ id, project_id, run_state: 'merged', finished_at: at(minutes) });
  const day = 24 * 60;
  const tokens: Record<string, number> = { 'a-vieux': 5000, a4: 900, a2: 500 };
  const merges = fusionWall(
    cardsOf([
      merged('a3', 'pa', -30),
      merged('a1', 'pa', -10),
      merged('a-vieux', 'pa', -8 * day),
      merged('a4', 'pa', -2 * day),
      merged('a2', 'pa', -20),
      merged('b1', 'pb', -60),
    ]).map((c) => ({ ...c, tokens: tokens[c.id] ?? null })),
    NOW,
  );
  const ids = (capacity: number) =>
    fitWall(merges, capacity).map((r) => [r.projectId, r.bricks.map((c) => c.id), r.hidden]);
  assert.deepEqual(ids(2), [
    ['pa', ['a1', 'a2'], 2],
    ['pb', ['b1'], 0],
  ]);
  // De la place à revendre : la brique de 8 jours ne revient pas pour autant.
  assert.deepEqual(ids(40), [
    ['pa', ['a1', 'a2', 'a3', 'a4'], 0],
    ['pb', ['b1'], 0],
  ]);
  assert.equal(fitWall(merges, 4)[0]!.hidden, 0);
  // Le monument se choisit parmi les briques affichées.
  assert.equal(wallTopBrick(merges), 'a4');
  assert.equal(wallTopBrick(fitWall(merges, 2)), 'a2');
});

test('diffStations : déplacements, arrivées, départs et paquets', () => {
  const before = stageOf([
    fixtureTask({ id: 'a', run_state: 'running' }),
    fixtureTask({ id: 'b', run_state: 'queued' }),
    fixtureTask({ id: 'gone', run_state: 'queued' }),
  ]);
  const after = stageOf([
    fixtureTask({ id: 'a', run_state: 'reported' }),
    fixtureTask({ id: 'b', run_state: 'running', attempt: 2 }),
    fixtureTask({ id: 'new', run_state: 'queued' }),
  ]);
  const d = diffStations(before, after, 5000);
  assert.deepEqual(d.moves.map((m) => [m.id, m.from, m.to]).sort(), [['a', 'running', 'review'], ['b', 'queued', 'correction']]);
  assert.deepEqual(d.arrivals, [{ id: 'new', station: 'queued', at: 5000 }]);
  assert.deepEqual(d.departures, ['gone']);
  const by = Object.fromEntries(d.packets.map((p) => [p.id, p]));
  assert.equal(by.new.reason, 'launch');
  assert.equal(by.new.color, 'vermillon');
  assert.equal(by.new.direction, 'to-chantier');
  assert.equal(by.b.reason, 'fix');
  assert.equal(by.a.reason, 'report');
  assert.equal(by.a.color, 'creme');
  assert.equal(by.a.direction, 'to-master');
});

test('diffStations : le passage en fusion est un ordre du Master (paquet vermillon)', () => {
  const before = stageOf([fixtureTask({ id: 'a', run_state: 'reported' })]);
  const after = stageOf([fixtureTask({ id: 'a', run_state: 'merging' })]);
  const d = diffStations(before, after, 1);
  assert.deepEqual(d.packets, [{ id: 'a', reason: 'merge', color: 'vermillon', direction: 'to-chantier' }]);
});

test('diffStations : rien ne change, rien dans les listes', () => {
  const s = stageOf([fixtureTask({ id: 'a', run_state: 'running' }), fixtureTask({ id: 'b', run_state: 'queued' })]);
  assert.deepEqual(diffStations(s, s), { moves: [], arrivals: [], departures: [], packets: [] });
});

test('masterLine : priorités et repos', () => {
  const line = (tasks: FixtureTask[], recent: { id: string; at: number }[] = []) => masterLine(cardsOf(tasks), recent, NOW);
  const mrg = fixtureTask({ id: ID1, run_state: 'merging', pr_number: 64 });
  const rep = fixtureTask({ id: ID2, run_state: 'reported' });
  const run = fixtureTask({ id: 'run-0001-aaaa', run_state: 'running' });
  const que = fixtureTask({ id: 'que-0001-bbbb', run_state: 'queued' });
  assert.equal(line([run, rep, mrg]).text, 'Fusion de la PR n° 64');
  assert.equal(line([fixtureTask({ id: ID1, run_state: 'merging', pr_number: null })]).text, 'Fusion en cours');
  assert.equal(line([run, rep]).text, 'Je relis « Écran connexion »');
  assert.equal(line([run, que], [{ id: que.id, at: NOW - 3000 }]).text, 'Je lance « Écran connexion »');
  assert.equal(line([run, que], [{ id: que.id, at: NOW - 9000 }]).text, 'J\'attends le rapport de « Écran connexion »');
  assert.equal(line([fixtureTask({ id: ID1, run_state: 'failed' })]).text, '« Écran connexion » a échoué');
  // Un échec est à « À relire » : le Master le dit, même s'il reste un chantier en file.
  assert.equal(line([fixtureTask({ id: ID1, run_state: 'failed' }), que]).text, '« Écran connexion » a échoué');
  assert.equal(line([que]).text, 'Rien en cours');
  assert.equal(line([run, rep]).focus, ID2);
  const idle = line([]);
  assert.equal(idle.text, 'Rien en cours');
  assert.equal(idle.idle, true);
  assert.equal(idle.focus, null);
});

test('shortName : nom court lisible, jamais vide', () => {
  assert.equal(shortName('Écran de connexion'), 'Écran connexion');
  assert.equal(shortName('Agents : finitions du Plateau (5 étapes, câbles justes)'), 'Finitions Plateau');
  assert.equal(shortName('Ajouter la jauge de tokens sous les personnages'), 'Ajouter jauge tokens');
  assert.equal(shortName('de la'), 'De la');
  assert.equal(shortName(''), 'Chantier');
  assert.ok(shortName('Anticonstitutionnellement anticonstitutionnellement').length <= 24);
  assert.ok(shortName('x'.repeat(60)).length <= 24);
});

test('tokenTier : 0 sans mesure, 1 à 5 en logarithmique', () => {
  assert.equal(tokenTier(null, 1000), 0);
  assert.equal(tokenTier(0, 1000), 0);
  assert.equal(tokenTier(1000, 1000), 5);
  assert.equal(tokenTier(5, 1), 5);
  assert.equal(tokenTier(1, 1_000_000), 1);
  const tiers = [10, 100, 1000, 10_000, 100_000].map((t) => tokenTier(t, 100_000));
  assert.deepEqual([...tiers].sort((a, b) => a - b), tiers);
  assert.ok(tiers[0] >= 1 && tiers[4] === 5);
});

test('topSmoker : le plus gourmand qui travaille, pas En file, le plus ancien en cas d’égalité', () => {
  const cards = cardsOf([
    fixtureTask({ id: 'a-queued', run_state: 'queued' }),
    fixtureTask({ id: 'b-run', run_state: 'running' }),
    fixtureTask({ id: 'c-rep', run_state: 'reported' }),
  ]);
  const withTokens = (t: Record<string, { tokens: number | null; elapsedMs?: number }>) =>
    cards.map((c) => ({ ...c, tokens: t[c.id]?.tokens ?? null, elapsedMs: t[c.id]?.elapsedMs ?? c.elapsedMs }));
  assert.equal(topSmoker(withTokens({})), null);
  assert.equal(topSmoker(withTokens({ 'a-queued': { tokens: 9000 } })), null);
  assert.equal(topSmoker(withTokens({ 'a-queued': { tokens: 9000 }, 'b-run': { tokens: 10 } })), 'b-run');
  assert.equal(topSmoker(withTokens({ 'b-run': { tokens: 0 } })), null);
  assert.equal(topSmoker(withTokens({ 'b-run': { tokens: 500, elapsedMs: 1000 }, 'c-rep': { tokens: 500, elapsedMs: 9000 } })), 'c-rep');
});

test('wallTopBrick : une seule brique dorée, tokens > 0', () => {
  const base = cardsOf([fixtureTask({ id: 'm1', run_state: 'running' }), fixtureTask({ id: 'm2', run_state: 'running' }), fixtureTask({ id: 'm3', run_state: 'running' })]);
  const brick = (id: string, tokens: number | null, finishedAt: string) => ({ ...base.find((c) => c.id === id)!, tokens, finishedAt });
  const rows = (...bricks: ReturnType<typeof brick>[][]): WallRow[] => bricks.map((b, i) => ({ projectId: `p${i}`, lastAt: b[0].finishedAt ?? '', bricks: b }));
  assert.equal(wallTopBrick([]), null);
  assert.equal(wallTopBrick(rows([brick('m1', null, at(1))])), null);
  assert.equal(wallTopBrick(rows([brick('m1', 0, at(1))])), null);
  assert.equal(wallTopBrick(rows([brick('m1', 100, at(1)), brick('m2', 300, at(2))], [brick('m3', 200, at(3))])), 'm2');
  assert.equal(wallTopBrick(rows([brick('m1', 300, at(5))], [brick('m3', 300, at(3))])), 'm3');
});

test('badgeOf : compte et modèle, jamais inventés', () => {
  assert.deepEqual(badgeOf({ account: 'Claude 2', model: 'Opus' }), { digit: '2', letter: 'O' });
  assert.deepEqual(badgeOf({ account: 'Claude 1', model: 'Sonnet' }), { digit: '1', letter: 'S' });
  assert.deepEqual(badgeOf({ account: null, model: 'Haiku' }), { digit: null, letter: 'H' });
  assert.deepEqual(badgeOf({ account: 'Gemini', model: null }), { digit: null, letter: null });
});

test('batteryView : segments, ton, remise à zéro, rien d’inventé', () => {
  const r = (over: Partial<QuotaReading>): QuotaReading => ({
    id: 'q', owner_id: 'u', engine_id: 'e', profile_id: 'claude-1', tool: 'claude', window: 'five_hour', label: '5 heures',
    status: 'allowed', used_pct: null, resets_at: new Date(NOW + 134 * 60_000).toISOString(), source: 'officiel',
    measured_at: new Date(NOW - 60_000).toISOString(), ...over,
  });
  const ok = batteryView([r({ used_pct: 62 }), r({ window: 'seven_day', used_pct: 18 })], 'claude-1', NOW);
  assert.deepEqual(ok, { segments: 7, fivePct: 62, weekPct: 18, tone: 'normal', resetText: 'remise à zéro dans 2 h 14' });
  assert.equal(batteryView([r({ used_pct: 80 })], 'claude-1', NOW).tone, 'normal');
  assert.equal(batteryView([r({ used_pct: 85 })], 'claude-1', NOW).tone, 'warning');
  const full = batteryView([r({ used_pct: 100, status: 'rejected' })], 'claude-1', NOW);
  assert.equal(full.tone, 'danger');
  assert.equal(full.segments, 10);
  const none = batteryView([r({ used_pct: 50 })], 'claude-2', NOW);
  assert.deepEqual(none, { segments: null, fivePct: null, weekPct: null, tone: 'normal', resetText: 'inconnu' });
});

test('batterySlots : Claude 1 et Claude 2, un compte inconnu reste sans mesure', () => {
  const both = batterySlots(
    [{ id: 'p2', label: 'Claude (compte 2) · b@x.fr' }, { id: 'p1', label: 'Claude (compte 1)' }, { id: 'g', label: 'Gemini' }],
    [],
  );
  assert.deepEqual(both, [{ profileId: 'p1', label: 'Claude 1' }, { profileId: 'p2', label: 'Claude 2' }]);
  const one = batterySlots([{ id: 'p1', label: 'Claude (compte 1)' }], []);
  assert.deepEqual(one[1], { profileId: null, label: 'Claude 2' });
  const none = batterySlots([], []);
  assert.deepEqual(none.map((s) => s.profileId), [null, null]);
  // Sans réglages, les mesures donnent les comptes dans l'ordre où elles arrivent.
  const fromReadings = batterySlots([], [{ profile_id: 'zz', tool: 'claude' }, { profile_id: 'yy', tool: 'codex' as never }]);
  assert.equal(fromReadings[0].profileId, 'zz');
  assert.equal(fromReadings[1].profileId, null);
});

test('stationGroups : cinq stations, la file par rang', () => {
  const stage = stageOf([
    fixtureTask({ id: 'q-new', run_state: 'queued', queued_at: at(30), updated_at: at(30) }),
    fixtureTask({ id: 'q-old', run_state: 'queued', queued_at: at(10), updated_at: at(10) }),
    fixtureTask({ id: 'run', run_state: 'running', updated_at: at(20) }),
  ]);
  const groups = stationGroups(stage.characters);
  assert.deepEqual(Object.keys(groups), ['queued', 'running', 'review', 'correction', 'merging']);
  assert.deepEqual(groups.queued.map((c) => c.id), ['q-old', 'q-new']);
  assert.equal(groups.running.length, 1);
  assert.equal(groups.merging.length, 0);
});
