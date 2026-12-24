import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  buildChantierEvent,
  buildChantierReport,
  HANDLED_AUTO_MAX,
  HANDLED_DIFF_NOTE,
  trimHandledAutoMessage,
  canTransition,
  chantierActions,
  autoMessageBody,
  chantierBranch,
  chantierTone,
  findChantier,
  isChantierBranch,
  isFinished,
  DEFAULT_PARALLEL_CHANTIERS,
  chantierSlots,
  parallelChantiers,
  publishedChantierSlots,
  parseAutoMessage,
  abandonedDependencyMessage,
  dependencyStatus,
  findStalledQueue,
  hasPendingDecision,
  stalledQueueMessage,
  pickToStart,
  splitByDependency,
  pickWorkerProfile,
  REPORT_DIFF_MAX,
  RUN_STATES,
  type RunState,
  shortId,
  slugify,
  sortChantiers,
  statusFor,
  TRANSITIONS,
  truncateMiddle,
  WALL_MS,
  finishedDate,
  groupByMonth,
  historyFilter,
  isArchived,
  shelfOf,
  titlePattern,
} from './chantiers.ts';
import { fixtureTask } from './fixtures.ts';

// Ce tableau est aussi dans supabase/tests/chantiers.test.sql : les deux côtés doivent dire la même chose.
const ALLOWED: [RunState, RunState][] = [
  ['draft', 'queued'],
  ['draft', 'cancelled'],
  ['draft', 'closed'],
  ['queued', 'running'],
  ['queued', 'cancelled'],
  ['running', 'reported'],
  ['running', 'failed'],
  ['running', 'cancelled'],
  ['running', 'queued'],
  ['reported', 'queued'],
  ['reported', 'merging'],
  ['reported', 'merged'],
  ['reported', 'cancelled'],
  ['merging', 'merged'],
  ['merging', 'reported'],
  ['merging', 'cancelled'],
  ['failed', 'queued'],
  ['failed', 'cancelled'],
  ['cancelled', 'queued'],
];

test('machine d’états : seuls les passages prévus sont permis', () => {
  for (const from of RUN_STATES) {
    for (const to of RUN_STATES) {
      const expected = from === to || ALLOWED.some(([a, b]) => a === from && b === to);
      assert.equal(canTransition(from, to), expected, `${from} → ${to}`);
    }
  }
  assert.equal(ALLOWED.length, Object.values(TRANSITIONS).reduce((n, l) => n + l.length, 0));
});

test('machine d’états : fusionné et terminé sont définitifs, un échec se relance', () => {
  assert.deepEqual(TRANSITIONS.merged, []);
  assert.deepEqual(TRANSITIONS.closed, []);
  assert.ok(canTransition('failed', 'queued'));
  assert.ok(!canTransition('merged', 'queued'));
  assert.ok(!canTransition('queued', 'merged'), 'on ne fusionne pas un chantier jamais travaillé');
  assert.ok(!canTransition('running', 'merged'), 'ni sans rapport');
  assert.ok(!canTransition('draft', 'running'), 'il passe d’abord par la file');
});

test('correspondance avec tasks.status (même tableau que le test SQL)', () => {
  const expected: Record<RunState, [string, string]> = {
    // [sans attention, avec attention]
    draft: ['todo', 'review'],
    queued: ['in_progress', 'review'],
    running: ['in_progress', 'review'],
    reported: ['in_progress', 'review'],
    merging: ['in_progress', 'review'],
    merged: ['done', 'done'],
    failed: ['in_progress', 'review'],
    cancelled: ['done', 'done'],
    closed: ['done', 'done'],
  };
  for (const state of RUN_STATES) {
    assert.equal(statusFor(state, ''), expected[state][0], `${state} sans attention`);
    assert.equal(statusFor(state, 'à toi'), expected[state][1], `${state} avec attention`);
    assert.equal(statusFor(state, '   '), expected[state][0], `${state} : un motif blanc ne compte pas`);
  }
  assert.ok(isFinished('merged') && isFinished('cancelled') && isFinished('closed') && !isFinished('failed'));
});

test('identifiants et noms de branche', () => {
  const id = '3f9a1c2b-1111-4222-8333-444455556666';
  assert.equal(shortId(id), '3f9a1c2b');
  assert.equal(slugify('Écran de connexion (v2) !'), 'ecran-de-connexion-v2');
  assert.equal(slugify('   ///   '), 'chantier');
  assert.equal(slugify('a'.repeat(100)).length, 40);
  assert.equal(chantierBranch(id, 'Écran de connexion'), 'ia-master/3f9a1c2b-ecran-de-connexion');
  assert.ok(isChantierBranch(chantierBranch(id, 'Écran de connexion')));
  for (const bad of ['main', 'ia-master/xyz-x', 'ia-master/3f9a1c2b-', 'ia-master/3f9a1c2b-A', '../etc', 'ia-master/3f9a1c2b-a b', 42, null]) {
    assert.equal(isChantierBranch(bad), false, String(bad));
  }
});

test('le Master désigne un chantier par son identifiant, complet ou court', () => {
  const a = { id: '3f9a1c2b-1111-4222-8333-444455556666' };
  const b = { id: '3f9a1c2c-1111-4222-8333-444455556666' };
  assert.equal(findChantier('3f9a1c2b', [a, b]), a);
  assert.equal(findChantier(' 3F9A1C2B ', [a, b]), a);
  assert.equal(findChantier(a.id, [a, b]), a);
  assert.equal(findChantier('3f9a1c', [a, b]), 'ambigu');
  assert.equal(findChantier('aaaaaaaa', [a, b]), null);
  assert.equal(findChantier('3f9a', [a, b]), null, 'trop court');
  assert.equal(findChantier('pas un id', [a, b]), null);
});

test('maximum selon la machine : 1 sous 3 Go, 2 par défaut, 8 à partir de 4 processeurs et environ 16 Go', () => {
  const GB = 1024 ** 3;
  const of = (memoryGB: number, cpus: number, forced?: string, replies?: string) =>
    parallelChantiers({ memoryBytes: memoryGB * GB, cpus, forced, replies });
  assert.equal(of(1, 1), 1);
  assert.equal(of(2, 8), 1);
  assert.equal(of(8, 8), 2);
  assert.equal(of(32, 2), 2);
  assert.equal(of(15.5, 4), 8, 'un serveur de 16 Go annonce un peu moins');
  assert.equal(of(64, 32), 8, 'jamais plus de 8');
  // Mesure impossible : la valeur par défaut.
  assert.equal(parallelChantiers({}), 2);
  assert.equal(parallelChantiers({ memoryBytes: null, cpus: null }), 2);
  assert.equal(parallelChantiers({ memoryBytes: 32 * GB, cpus: null }), 2);
  // IA_MASTER_PARALLELE=1 limite toujours ; IA_MASTER_CHANTIERS impose le maximum, entre 1 et 8.
  assert.equal(of(32, 8, undefined, '1'), 1);
  assert.equal(of(32, 8, undefined, '4'), 8);
  assert.equal(of(2, 1, '3'), 3);
  assert.equal(of(32, 8, '1'), 1);
  assert.equal(of(8, 2, '9'), 8);
  assert.equal(of(32, 8, '5'), 5);
  for (const unreadable of ['', '0', '-1', 'deux', '1.5']) assert.equal(of(8, 2, unreadable), 2, unreadable);
});

test('places ouvertes : 3 de base, puis une à la fois selon le délai, la mémoire et la charge', () => {
  const GB = 1024 ** 3;
  const free = { availableBytes: 20 * GB, load: 1, cpus: 4 };
  const of = (running: number, load: typeof free | null = free, msSinceLastStart: number | null = 60_000, max = 8) =>
    chantierSlots({ max, running, load, msSinceLastStart });
  assert.deepEqual([0, 1, 2].map((n) => of(n)), [3, 3, 3]);
  assert.deepEqual([3, 4, 5, 6, 7, 8].map((n) => of(n)), [4, 5, 6, 7, 8, 8]);
  assert.equal(of(3, free, null), 4, 'aucun démarrage depuis le lancement du moteur');
  assert.equal(of(3, free, 59_999), 3, 'trop tôt après le dernier démarrage');
  // Réserve de 4 Go et 1,5 Go pour la nouvelle session.
  assert.equal(of(3, { ...free, availableBytes: 5.5 * GB }), 4);
  assert.equal(of(3, { ...free, availableBytes: 5.4 * GB }), 3);
  assert.equal(of(3, { ...free, load: 3 }), 4);
  assert.equal(of(3, { ...free, load: 3.1 }), 3, 'processeurs trop chargés');
  // Mesure impossible : 3 places.
  assert.equal(of(0, null), 3);
  assert.equal(of(3, null), 3);
  for (const broken of [{ availableBytes: NaN }, { availableBytes: 0 }, { load: NaN }, { load: -1 }, { cpus: 0 }]) {
    assert.equal(of(3, { ...free, ...broken }), 3, JSON.stringify(broken));
  }
  // La mesure baisse en cours de route : jamais moins que les chantiers en cours, et aucun de plus.
  assert.equal(of(6, { ...free, availableBytes: GB }), 6);
  assert.equal(of(6, null), 6);
  // Petite machine et maximum imposé : inchangés.
  assert.deepEqual([of(0, free, null, 1), of(1, free, null, 1), of(2, free, null, 2)], [1, 1, 2]);
  assert.equal(of(5, free, null, 5), 5);
});

test('places publiées : le serveur en ligne d’abord ; colonne absente ou vide, la valeur par défaut', () => {
  const now = Date.parse('2026-12-22T10:00:00Z');
  const engine = (kind: 'pc' | 'server', secondsAgo: number, max_chantiers?: number | null) => ({
    kind,
    last_seen_at: new Date(now - secondsAgo * 1000).toISOString(),
    max_chantiers,
  });
  assert.equal(publishedChantierSlots([engine('pc', 1, 1), engine('server', 5, 3)], now), 3);
  assert.equal(publishedChantierSlots([engine('server', 5, 8)], now), 8);
  assert.equal(publishedChantierSlots([engine('pc', 1, 1), engine('server', 3600, 3)], now), 1, 'serveur éteint : le PC');
  assert.equal(publishedChantierSlots([engine('server', 5)], now), DEFAULT_PARALLEL_CHANTIERS, 'colonne absente');
  assert.equal(publishedChantierSlots([engine('server', 5, null)], now), DEFAULT_PARALLEL_CHANTIERS);
  assert.equal(publishedChantierSlots([], now), DEFAULT_PARALLEL_CHANTIERS);
});

test('file d’attente : deux places par défaut, les plus anciens d’abord', () => {
  const q = (id: string, at: string | null) => fixtureTask({ id, run_state: 'queued', queued_at: at, created_at: '2026-12-09T09:00:00Z' });
  const queue = [q('c', '2026-12-09T10:03:00Z'), q('a', '2026-12-09T10:01:00Z'), q('b', '2026-12-09T10:02:00Z')];
  assert.equal(DEFAULT_PARALLEL_CHANTIERS, 2);
  assert.deepEqual(pickToStart(queue, 0).map((t) => t.id), ['a', 'b']);
  assert.deepEqual(pickToStart(queue, 1).map((t) => t.id), ['a']);
  assert.deepEqual(pickToStart(queue, 0, 3).map((t) => t.id), ['a', 'b', 'c']);
  assert.deepEqual(pickToStart(queue, 0, 2).map((t) => t.id), ['a', 'b']);
  assert.deepEqual(pickToStart(queue, 1, 2).map((t) => t.id), ['a']);
  assert.deepEqual(pickToStart(queue, 2, 2), []);
  assert.deepEqual(pickToStart(queue, 5), []);
  assert.deepEqual(pickToStart(queue, 0, 1).map((t) => t.id), ['a']);
  assert.deepEqual(pickToStart([], 0), []);
  // Sans date d'entrée en file, c'est la date de création qui compte.
  assert.deepEqual(
    pickToStart([q('z', null), { ...q('y', null), created_at: '2026-12-09T08:00:00Z' }], 0, 1).map((t) => t.id),
    ['y'],
  );
});

test('compte Claude d’un chantier : celui qui a la session, sinon le moins occupé, jamais Gemini', () => {
  const p = (id: string, tool = 'claude', ready = true) => ({ id, tool, ready });
  const profiles = [p('claude-1'), p('claude-2'), p('antigravity', 'antigravity')];
  assert.equal(pickWorkerProfile(profiles, {}, {})?.id, 'claude-1');
  assert.equal(pickWorkerProfile(profiles, {}, { 'claude-1': 1 })?.id, 'claude-2');
  assert.equal(pickWorkerProfile(profiles, { 'claude-2': 's' }, { 'claude-2': 3 })?.id, 'claude-2');
  assert.equal(pickWorkerProfile([p('claude-1', 'claude', false), p('claude-2')], { 'claude-1': 's' }, {})?.id, 'claude-2');
  assert.equal(pickWorkerProfile([p('antigravity', 'antigravity')], {}, {}), null);
  assert.equal(pickWorkerProfile([], {}, {}), null);
});

test('texte trop long : début et fin gardés, la coupe est dite', () => {
  assert.equal(truncateMiddle('court', 100), 'court');
  const cut = truncateMiddle('a'.repeat(200) + 'b'.repeat(200), 200);
  assert.ok(cut.length <= 260);
  assert.match(cut, /caractères retirés/);
  assert.ok(cut.startsWith('aaa') && cut.endsWith('bbb'));
});

test('rapport d’un chantier : PR, tests, résumé, fichiers et diff tronqué', () => {
  const report = buildChantierReport({
    title: 'Écran de connexion',
    id: '3f9a1c2b-1111-4222-8333-444455556666',
    attempt: 2,
    summary: 'Ce qui a changé : login.tsx.',
    diffStat: ' login.tsx | 12 ++++\n 1 file changed',
    diff: 'x'.repeat(REPORT_DIFF_MAX * 2),
    branch: 'ia-master/3f9a1c2b-ecran',
    pr: { number: 12, url: 'https://github.com/a/b/pull/12' },
    tests: 'en cours (2 jobs)',
    problems: [],
  });
  assert.match(report, /^\[Rapport automatique d’IA Master/);
  assert.match(report, /Rapport du chantier « Écran de connexion » \[3f9a1c2b\], tentative 2\./);
  assert.match(report, /PR : #12 https:\/\/github\.com\/a\/b\/pull\/12/);
  assert.match(report, /Tests : en cours \(2 jobs\)/);
  assert.match(report, /Ce qui a changé : login\.tsx\./);
  assert.match(report, /login\.tsx \| 12/);
  assert.match(report, /caractères retirés/);
  assert.ok(report.length < REPORT_DIFF_MAX + 3000);

  const empty = buildChantierReport({
    title: 'T',
    id: '3f9a1c2b-1111-4222-8333-444455556666',
    attempt: 1,
    summary: '',
    diffStat: '',
    diff: '',
    branch: 'ia-master/3f9a1c2b-t',
    pr: null,
    tests: null,
    problems: ['la poussée a été refusée'],
  });
  assert.match(empty, /PR : aucune/);
  assert.match(empty, /état inconnu/);
  assert.match(empty, /\(aucun changement\)/);
  assert.match(empty, /\(aucun résumé\)/);
  assert.match(empty, /Problème : la poussée a été refusée/);
  assert.doesNotMatch(empty, /````diff/);
});

test('événement automatique pour le Master', () => {
  const text = buildChantierEvent({ id: '3f9a1c2b-1111-4222-8333-444455556666', title: 'Connexion' }, 'fusion refusée.');
  assert.match(text, /^\[Événement automatique d’IA Master/);
  assert.match(text, /Chantier « Connexion » \[3f9a1c2b\] : fusion refusée\./);
});

test('pastille : attention d’abord, puis échec, travail, attente, fini', () => {
  const tone = (run_state: RunState, attention = '') => chantierTone({ run_state, attention });
  assert.equal(tone('reported', 'La fusion est refusée'), 'attention');
  assert.equal(tone('reported'), 'active');
  assert.equal(tone('running'), 'active');
  assert.equal(tone('merging'), 'active');
  assert.equal(tone('queued'), 'waiting');
  assert.equal(tone('draft'), 'waiting');
  assert.equal(tone('failed'), 'failed');
  assert.equal(tone('failed', 'Claude Code a planté'), 'failed');
  assert.equal(tone('merged'), 'done');
  assert.equal(tone('closed'), 'done');
  assert.equal(tone('cancelled'), 'muted');
  // Une attention faite d'espaces ne compte pas (comme chantier_status côté base).
  assert.equal(tone('running', '   '), 'active');
});

test('liste : ce qui attend Antoine en tête, les finis en dernier du plus récent au plus ancien', () => {
  const at = (n: number) => `2026-12-0${n}T10:00:00Z`;
  const mk = (id: string, run_state: RunState, day: number, attention = '') =>
    fixtureTask({ id, run_state, attention, created_at: at(day), updated_at: at(day) });
  const sorted = sortChantiers([
    mk('fini-vieux', 'merged', 1),
    mk('attente', 'queued', 2),
    mk('travail-b', 'running', 4),
    mk('abandon', 'cancelled', 9),
    mk('fini-recent', 'closed', 8),
    mk('attention', 'reported', 5, 'Fusion refusée'),
    mk('travail-a', 'running', 3),
    mk('echec', 'failed', 6),
  ]);
  assert.deepEqual(
    sorted.map((c) => c.id),
    ['attention', 'echec', 'travail-a', 'travail-b', 'attente', 'fini-recent', 'fini-vieux', 'abandon'],
  );
  // La liste d'origine n'est pas modifiée.
  const input = [mk('b', 'running', 2), mk('a', 'running', 1)];
  sortChantiers(input);
  assert.deepEqual(input.map((c) => c.id), ['b', 'a']);
});

test('actions d’Antoine selon l’état du chantier', () => {
  const act = (run_state: RunState, pr_number: number | null = null) => chantierActions({ run_state, pr_number });
  assert.deepEqual(act('reported', 12), ['merge', 'abandon']);
  assert.deepEqual(act('reported'), ['abandon'], 'pas de PR : rien à fusionner');
  assert.deepEqual(act('failed'), ['retry', 'abandon']);
  assert.deepEqual(act('draft'), ['finish', 'abandon']);
  assert.deepEqual(act('queued'), ['abandon']);
  assert.deepEqual(act('running'), ['abandon']);
  for (const s of ['merging', 'merged', 'cancelled', 'closed'] as const) assert.deepEqual(act(s, 3), [], s);
  // Chaque action proposée correspond à un passage permis par la machine d'états.
  const target = { merge: 'merging', abandon: 'cancelled', retry: 'queued', finish: 'closed' } as const;
  for (const state of RUN_STATES) {
    for (const a of act(state, 5)) assert.ok(canTransition(state, target[a]), `${state} → ${target[a]} (${a})`);
  }
});

test('rapport et événement automatiques : l’app en lit le titre, la PR, les tests et les problèmes', () => {
  const report = buildChantierReport({
    title: 'Écran de connexion',
    id: '3f9a1c2b-1111-4222-8333-444455556666',
    attempt: 2,
    summary: 'Ce qui a changé : login.tsx.',
    diffStat: ' login.tsx | 12 ++++',
    diff: '',
    branch: 'ia-master/3f9a1c2b-ecran',
    pr: { number: 12, url: 'https://github.com/a/b/pull/12' },
    tests: 'en cours (2 jobs)',
    problems: ['la poussée a été refusée', 'autre souci'],
  });
  const info = parseAutoMessage(report);
  assert.equal(info.title, 'Écran de connexion');
  assert.equal(info.id, '3f9a1c2b');
  assert.equal(info.attempt, 2);
  assert.deepEqual(info.pr, { number: 12, url: 'https://github.com/a/b/pull/12' });
  assert.equal(info.tests, 'en cours (2 jobs)');
  assert.deepEqual(info.problems, ['la poussée a été refusée', 'autre souci']);
  assert.ok(!autoMessageBody(report).startsWith('['), 'l’en-tête « automatique » est retiré');

  const noPr = parseAutoMessage(buildChantierReport({ title: 'T', id: '3f9a1c2b-1111-4222-8333-444455556666', attempt: 1, summary: '', diffStat: '', diff: '', branch: 'ia-master/3f9a1c2b-t', pr: null, tests: null, problems: [] }));
  assert.equal(noPr.pr, null);
  assert.match(noPr.tests ?? '', /état inconnu/);

  const event = parseAutoMessage(buildChantierEvent({ id: '3f9a1c2b-1111-4222-8333-444455556666', title: 'Connexion' }, 'fusion refusée.\nTests en échec.'));
  assert.equal(event.title, 'Connexion');
  assert.equal(event.id, '3f9a1c2b');
  assert.equal(event.text, 'fusion refusée.\nTests en échec.');

  // Un message qui n'est ni l'un ni l'autre (résultat d'actions) : le texte seul, sans en-tête.
  const other = parseAutoMessage('[Résultat automatique d’IA Master, ce n’est pas un message d’Antoine]\n2 de tes actions n’ont pas été exécutées :');
  assert.equal(other.title, null);
  assert.equal(other.text, '2 de tes actions n’ont pas été exécutées :');
  assert.equal(parseAutoMessage('texte libre').text, 'texte libre');
});

test('rapport déjà traité : diff retiré, en-tête, PR, problèmes et début du résumé gardés', () => {
  const report = buildChantierReport({
    title: 'T',
    id: '3f9a1c2b-1111-4222-8333-444455556666',
    attempt: 1,
    summary: `DEBUT-RESUME ${'r'.repeat(5000)}`,
    diffStat: ' a.ts | 2 +-',
    diff: `+ligne-du-diff\n${'d'.repeat(8000)}`,
    branch: 'ia-master/3f9a1c2b-t',
    pr: { number: 7, url: 'https://github.com/a/b/pull/7' },
    tests: null,
    problems: ['poussée lente'],
  });
  const light = trimHandledAutoMessage(report);
  assert.ok(light.length <= HANDLED_AUTO_MAX);
  assert.ok(!light.includes('ligne-du-diff'));
  for (const part of ['[Rapport automatique', 'PR : #7', 'Problème : poussée lente', 'DEBUT-RESUME', HANDLED_DIFF_NOTE]) {
    assert.ok(light.includes(part), part);
  }
  const event = buildChantierEvent({ id: '3f9a1c2b-1111', title: 'T' }, 'la fusion est faite.');
  assert.equal(trimHandledAutoMessage(event), event);
});

const FIN = Date.parse('2026-12-01T12:00:00Z');
const HEURE = 3_600_000;
const JOUR = 24 * HEURE;
const fini = (run_state: RunState) => {
  const date = new Date(FIN).toISOString();
  return fixtureTask({ run_state, finished_at: date, updated_at: date });
};

test('rangement : une fusion reste sur le mur 7 jours pile, puis part dans l’Historique', () => {
  assert.equal(WALL_MS, 7 * JOUR);
  const at = (age: number) => shelfOf(fini('merged'), FIN + age);
  assert.equal(at(0), 'merged');
  assert.equal(at(-60_000), 'merged', 'horloge de l’appareil en retard');
  assert.equal(at(JOUR), 'merged');
  assert.equal(at(7 * JOUR - 1), 'merged');
  assert.equal(at(7 * JOUR), 'history');
  assert.equal(isArchived(fini('merged'), FIN + 7 * JOUR), true);
  assert.equal(isArchived(fini('merged'), FIN + 7 * JOUR - 1), false);
});

test('rangement : fermé ou annulé part tout de suite dans l’Historique', () => {
  for (const s of ['closed', 'cancelled'] as const) {
    assert.equal(shelfOf(fini(s), FIN), 'history');
    assert.equal(shelfOf(fini(s), FIN - 60_000), 'history');
    assert.equal(isArchived(fini(s), FIN), true);
  }
});

test('rangement : ce qui n’est pas terminé n’est jamais rangé', () => {
  for (const s of ['draft', 'queued', 'running', 'reported', 'merging', 'failed'] as const) {
    assert.equal(shelfOf(fini(s), FIN + 365 * JOUR), null, s);
    assert.equal(isArchived(fini(s), FIN + 365 * JOUR), false, s);
  }
});

test('rangement : sans date de fin lisible, on prend updated_at ; sans aucune date, rien n’est caché', () => {
  for (const finished_at of [null, 'illisible', undefined]) {
    const task = { ...fini('merged'), finished_at };
    assert.equal(finishedDate(task), new Date(FIN).toISOString());
    assert.equal(shelfOf(task, FIN + 7 * JOUR), 'history');
  }
  const rien = { run_state: 'merged' as const, finished_at: null, updated_at: 'illisible' };
  assert.equal(finishedDate(rien), null);
  assert.equal(shelfOf(rien, FIN + 365 * JOUR), 'merged');
});

test('historique : le filtre de la base prend tous les chantiers terminés, fusion récente comprise', () => {
  // Aucune condition de date : une fusion d'il y a une minute y est, même si elle est encore sur le mur.
  assert.equal(historyFilter(), 'run_state.in.(merged,closed,cancelled)');
});

test('historique : la recherche prend le texte tel quel', () => {
  assert.equal(titlePattern('  écran '), '%écran%');
  assert.equal(titlePattern('100% a_b \\ c*'), '%100\\% a\\_b \\\\ c_%');
});

test('historique : groupé par mois, dans l’ordre reçu', () => {
  const mois = groupByMonth([
    { finished_at: '2026-12-15T12:00:00Z' },
    { finished_at: '2026-12-02T12:00:00Z' },
    { finished_at: '2025-12-15T12:00:00Z' },
    { finished_at: null },
  ]);
  assert.deepEqual(mois.map((m) => [m.label, m.items.length]), [['Décembre 2026', 2], ['Décembre 2025', 1], ['Date inconnue', 1]]);
});

test('dependencyStatus : prêt si fusionné, fermé ou sans dépendance ; abandonné si annulé ou en échec ; sinon à attendre', () => {
  assert.equal(dependencyStatus(null), 'ready');
  assert.equal(dependencyStatus(undefined), 'ready');
  assert.equal(dependencyStatus({ title: 'X', run_state: 'merged' }), 'ready');
  assert.equal(dependencyStatus({ title: 'X', run_state: 'closed' }), 'ready');
  assert.equal(dependencyStatus({ title: 'X', run_state: 'cancelled' }), 'abandoned');
  assert.equal(dependencyStatus({ title: 'X', run_state: 'failed' }), 'abandoned');
  for (const run_state of ['draft', 'queued', 'running', 'reported', 'merging'] as const) {
    assert.equal(dependencyStatus({ title: 'X', run_state }), 'waiting', run_state);
  }
  assert.equal(abandonedDependencyMessage('Base'), 'Attend « Base », qui a été abandonné ou a échoué : le Master doit décider.');
});

test('splitByDependency : les chantiers qui attendent sont écartés sans bloquer les suivants', () => {
  const t = (id: string, depends_on: string | null) => ({ ...fixtureTask({ id }), depends_on });
  const deps = new Map([
    ['open', { title: 'Ouvert', run_state: 'reported' as const }],
    ['done', { title: 'Fini', run_state: 'merged' as const }],
    ['dead', { title: 'Mort', run_state: 'cancelled' as const }],
  ]);
  const r = splitByDependency([t('a', 'open'), t('b', null), t('c', 'done'), t('d', 'dead'), t('e', 'inconnu')], deps);
  assert.deepEqual(r.ready.map((x) => x.id), ['b', 'c', 'e']);
  assert.deepEqual(r.waiting.map((x) => x.id), ['a']);
  assert.deepEqual(r.abandoned.map((x) => [x.task.id, x.dep.title]), [['d', 'Mort']]);
  // Passée à pickToStart, la file saute le chantier en attente.
  assert.deepEqual(pickToStart(r.ready, 0, 1).length, 1);
  assert.ok(!pickToStart(r.ready, 0, 3).some((x) => x.id === 'a'), 'même avec des places libres, « après » attend');
});

test('hasPendingDecision : le Master est réveillé seulement s’il reste une décision dans le projet', () => {
  const t = (id: string, run_state: RunState, depends_on: string | null = null) => ({ id, run_state, depends_on });
  assert.equal(hasPendingDecision([t('a', 'merged')], 'a'), false);
  assert.equal(hasPendingDecision([t('a', 'merged'), t('b', 'running'), t('c', 'queued', 'b')], 'a'), false);
  assert.equal(hasPendingDecision([t('a', 'merged'), t('b', 'reported')], 'a'), true);
  assert.equal(hasPendingDecision([t('a', 'merged'), t('b', 'failed')], 'a'), true);
  assert.equal(hasPendingDecision([t('a', 'merged'), t('b', 'cancelled'), t('c', 'queued', 'b')], 'a'), true, 'file bloquée par une dépendance abandonnée');
  assert.equal(hasPendingDecision([t('a', 'merged'), t('c', 'queued', 'a')], 'a'), false, 'dépendance fusionnée : prête, pas de décision');
  assert.equal(hasPendingDecision([t('a', 'reported')], 'a'), false, 'le chantier fusionné lui-même ne compte pas');
});

test('findStalledQueue : un chantier en file attend un rapport sans décision depuis assez longtemps', () => {
  const now = Date.parse('2026-12-15T12:00:00.000Z');
  const min = (m: number) => new Date(now - m * 60_000).toISOString();
  const t = (id: string, run_state: RunState, updated: number, depends_on: string | null = null, queued_at: string | null = null) => ({
    ...fixtureTask({ id, title: `Titre ${id}` }),
    run_state,
    depends_on,
    queued_at,
    updated_at: min(updated),
  });
  const stall = 15 * 60_000;
  assert.equal(findStalledQueue([t('a', 'reported', 22), t('b', 'queued', 22, 'a')], now, stall)?.blocker.id, 'a');
  assert.equal(findStalledQueue([t('a', 'reported', 14), t('b', 'queued', 30, 'a')], now, stall), null, 'rapport trop récent');
  assert.equal(findStalledQueue([t('a', 'reported', 60), t('b', 'queued', 60)], now, stall), null, 'rien n’attend ce rapport');
  assert.equal(findStalledQueue([t('a', 'running', 60), t('b', 'queued', 60, 'a')], now, stall), null, 'la dépendance travaille encore');
  const r = findStalledQueue([t('a', 'reported', 22), t('c', 'queued', 5, 'a', '2026-01-02T00:00:00.000Z'), t('b', 'queued', 5, 'a', '2026-01-01T00:00:00.000Z')], now, stall);
  assert.equal(r?.blocked.id, 'b', 'le plus ancien en file');
  assert.equal(Math.round((r?.idleMs ?? 0) / 60_000), 22);
  assert.equal(
    stalledQueueMessage('B', 'A', 22 * 60_000),
    'La file est arrêtée : « B » attend « A », qui a rendu son rapport il y a 22 min sans décision. Relis le rapport de « A » : fusionner, corriger ou fermer.',
  );
  assert.match(stalledQueueMessage('B', 'A', 125 * 60_000), /il y a 2 h 05 sans/);
});
