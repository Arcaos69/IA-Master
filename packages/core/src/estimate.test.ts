import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { QuotaReading } from './database.ts';
import {
  clockText,
  creditsResumeAt,
  DEFAULT_REFERENCE,
  estimateFinish,
  estimateLines,
  explainShift,
  formatEstimateAt,
  quantile,
  referenceFrom,
  roundTo5,
  type EstimateCard,
  type HistorySample,
} from './estimate.ts';

const MIN = 60_000;
const NOW = new Date(2026, 11, 15, 14, 0, 0).getTime();
const iso = (ms: number) => new Date(ms).toISOString();

let n = 0;
function card(over: Partial<EstimateCard> = {}): EstimateCard {
  n += 1;
  return {
    id: `c${n}`,
    projectId: 'p1',
    state: 'queued',
    attempt: 0,
    elapsedMs: 0,
    queuedAt: iso(NOW - 60 * MIN + n * 1000),
    dependsOn: null,
    column: 'queued',
    ...over,
  };
}

const reading = (over: Partial<QuotaReading>): QuotaReading => ({
  id: 'q', owner_id: 'u', engine_id: 'e', profile_id: 'claude-1', tool: 'claude', window: 'five_hour', label: '5 heures',
  status: 'allowed', used_pct: 40, resets_at: iso(NOW + 120 * MIN), source: 'officiel', measured_at: iso(NOW - MIN), ...over,
});

const est = (cards: EstimateCard[], extra: Partial<Parameters<typeof estimateFinish>[0]> = {}) =>
  estimateFinish({ cards, history: [], readings: [], now: NOW, ...extra });

// Sans historique : 25 min par passage, 1,5 passage, 10 min de relecture + fusion.
test('rien d’ouvert : null (fusionné, brouillon, ou tout bloqué)', () => {
  assert.equal(est([]), null);
  assert.equal(est([card({ state: 'merged', column: null })]), null);
  assert.equal(est([card({ state: 'failed', column: 'review' })]), null);
});

test('un chantier en cours à moitié : reste du passage + passage attendu + fin', () => {
  const run = card({ state: 'running', column: 'running', attempt: 1, elapsedMs: 12.5 * MIN });
  const e = est([run])!;
  // 12,5 min restantes + 0,5 passage (12,5) + 10 min de fin = 35 min.
  assert.equal(e.finishAt, NOW + 35 * MIN);
  assert.equal(e.remaining, 1);
  assert.equal(e.rough, true);
  assert.ok(e.low <= e.finishAt && e.finishAt <= e.high);
  assert.deepEqual(e.perChantier.get(run.id), { startAt: NOW - 12.5 * MIN, endAt: NOW + 35 * MIN });
});

test('un passage plus long que d’habitude : au moins 5 min de plus, et une heure qui ne recule pas chaque minute', () => {
  const run = card({ id: 'long', state: 'running', column: 'running', attempt: 1, elapsedMs: 60 * MIN });
  const first = est([run])!.finishAt;
  assert.ok(first >= NOW + (5 + 12.5 + 10) * MIN);
  // Cinq minutes plus tard : la même heure de fin (durée totale prévue par paliers).
  const later = estimateFinish({ cards: [{ ...run, elapsedMs: 65 * MIN }], history: [], readings: [], now: NOW + 5 * MIN })!;
  assert.ok(Math.abs(later.finishAt - first) < 1000, `${later.finishAt - first}`);
});

test('en cours : la durée restante vient des anciens passages plus longs que le temps écoulé', () => {
  const history = [8, 10, 12, 40, 50, 60].map((m, i) => sample(`h${i}`, 'p1', 1, { passMs: [m * MIN] }));
  const running = (elapsed: number) => est([card({ state: 'running', column: 'running', attempt: 1, elapsedMs: elapsed * MIN })], { history })!;
  // Après 20 min, seuls 40, 50 et 60 comptent : il reste 50 − 20 = 30 min, puis 4 min de relecture.
  assert.equal(running(20).finishAt, NOW + 34 * MIN);
});

test('une file de 3 : les durées s’additionnent, un chantier après l’autre', () => {
  const [a, b, c] = [card(), card(), card()];
  const e = est([c, a, b])!;
  assert.equal(e.remaining, 3);
  assert.deepEqual(e.perChantier.get(a.id), { startAt: NOW, endAt: NOW + 47.5 * MIN });
  assert.deepEqual(e.perChantier.get(b.id), { startAt: NOW + 37.5 * MIN, endAt: NOW + 85 * MIN });
  assert.equal(e.finishAt, NOW + 122.5 * MIN);
});

test('« après X » passe après X, même si X est plus récent', () => {
  const later = card({ queuedAt: iso(NOW) });
  const first = card({ queuedAt: iso(NOW - 120 * MIN), dependsOn: later.id });
  const e = est([first, later])!;
  assert.ok(e.perChantier.get(first.id)!.startAt >= e.perChantier.get(later.id)!.endAt);
});

test('une correction relancée : la fin recule et on dit pourquoi', () => {
  const id = 'x';
  const review = card({ id, state: 'reported', column: 'review', attempt: 1, elapsedMs: 0 });
  const fixing = card({ id, state: 'queued', column: 'correction', attempt: 1 });
  const before = est([review])!;
  const after = est([fixing])!;
  assert.equal(before.finishAt, NOW + 10 * MIN);
  assert.equal(after.finishAt, NOW + 35 * MIN);
  assert.ok(after.finishAt > before.finishAt);
  assert.deepEqual(after.corrections, [id]);
  assert.equal(explainShift(before, after), 'Repoussée de 25 min : une correction a été relancée');
});

test('un chantier qui va plus vite que prévu : la fin avance', () => {
  const slow = est([card({ id: 'y', state: 'running', column: 'running', attempt: 1, elapsedMs: 0 })])!;
  const fast = est([card({ id: 'y', state: 'running', column: 'running', attempt: 1, elapsedMs: 20 * MIN })])!;
  assert.ok(fast.finishAt < slow.finishAt);
  assert.equal(explainShift(slow, fast), 'Avancée de 20 min');
  assert.equal(explainShift(slow, { ...slow, finishAt: slow.finishAt + 5 * MIN }), null);
});

test('crédits épuisés : le prochain démarrage attend la remise à zéro la plus proche', () => {
  const full = (profile: string, resetMin: number) =>
    reading({ profile_id: profile, status: 'rejected', used_pct: 100, resets_at: iso(NOW + resetMin * MIN) });
  const readings = [full('claude-1', 90), full('claude-2', 150)];
  const q = card();
  const e = est([q], { readings })!;
  assert.equal(e.resumeAt, NOW + 90 * MIN);
  assert.equal(e.perChantier.get(q.id)!.startAt, NOW + 90 * MIN);
  assert.equal(e.finishAt, NOW + (90 + 37.5 + 10) * MIN);
  const free = est([q], { readings: [full('claude-1', 90), reading({ profile_id: 'claude-2', used_pct: 30 })] })!;
  assert.equal(free.resumeAt, null);
  assert.equal(free.finishAt, NOW + 47.5 * MIN);
  assert.equal(explainShift(free, e), 'Repoussée : crédits Claude épuisés jusqu’à 15 h 30');
  assert.equal(creditsResumeAt([], NOW), null);
  // Une mesure dont la remise à zéro est passée n'est plus valable.
  assert.equal(creditsResumeAt([full('claude-1', -5)], NOW), null);
});

test('historique vide ou court : valeurs par défaut et estimation grossière', () => {
  const ref = referenceFrom([], NOW);
  assert.equal(ref.rough, true);
  assert.deepEqual(ref.pass, DEFAULT_REFERENCE.pass);
  assert.equal(est([card()])!.rough, true);
  const two = [sample('a', 'p1', 1), sample('b', 'p1', 2)];
  assert.equal(referenceFrom(two, NOW).rough, true);
});

function sample(id: string, projectId: string, daysAgo: number, over: Partial<HistorySample> = {}): HistorySample {
  return { id, projectId, finishedAt: iso(NOW - daysAgo * 24 * 60 * MIN), attempts: 1, passMs: [20 * MIN], tailMs: 4 * MIN, ...over };
}

test('historique : médianes (un chantier exceptionnel ne fausse rien) et quartiles', () => {
  const history = [
    sample('a', 'p1', 1, { passMs: [10 * MIN] }),
    sample('b', 'p1', 2, { passMs: [20 * MIN] }),
    sample('c', 'p1', 3, { passMs: [30 * MIN] }),
    sample('d', 'p1', 4, { passMs: [20 * MIN, 600 * MIN], attempts: 3, tailMs: 400 * MIN }),
    sample('e', 'p1', 5, { passMs: [20 * MIN] }),
  ];
  const ref = referenceFrom(history, NOW);
  assert.equal(ref.rough, false);
  assert.equal(ref.pass.mid, 20 * MIN);
  assert.equal(ref.attempts.mid, 1);
  assert.equal(ref.tail.mid, 4 * MIN);
  assert.ok(ref.pass.low <= ref.pass.mid && ref.pass.mid <= ref.pass.high);
  const e = est([card()], { history })!;
  // Un chantier sur cinq a demandé 2 passages de plus : la probabilité de correction (pondérée, ≈ 0,37 passage) compte.
  const w = [1, 2, 3, 4, 5].map((days) => 0.5 ** (days / 10));
  const extra = (2 * w[3]) / w.reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(e.finishAt - (NOW + (1 + extra) * 20 * MIN + 4 * MIN)) < 1000);
  assert.equal(e.rough, false);
  assert.ok(e.low <= e.finishAt && e.finishAt <= e.high);
  assert.ok(e.high > e.low);
});

test('historique : plus vieux que 30 jours ignoré ; même projet, même modèle et récent pèsent plus', () => {
  const old = Array.from({ length: 6 }, (_, i) => sample(`o${i}`, 'p1', 40 + i));
  assert.equal(referenceFrom(old, NOW).samples, 0);
  const many = (prefix: string, projectId: string, days: number, minutes: number, model: string | null = null) =>
    Array.from({ length: 5 }, (_, i) => sample(`${prefix}${i}`, projectId, days, { passMs: [minutes * MIN], model }));
  const mine = many('m', 'p1', 1, 10);
  const others = many('t', 'p2', 1, 40);
  assert.ok(referenceFrom([...mine, ...others], NOW, 'p1').pass.mid < referenceFrom([...mine, ...others], NOW, 'p2').pass.mid);
  const byModel = [...many('s', 'p1', 1, 10, 'Sonnet'), ...many('op', 'p1', 1, 40, 'Opus')];
  assert.ok(referenceFrom(byModel, NOW, 'p1', 'Sonnet').pass.mid < referenceFrom(byModel, NOW, 'p1', 'Opus').pass.mid);
  const byAge = [...many('new', 'p1', 1, 10), ...many('anc', 'p1', 28, 40)];
  assert.ok(referenceFrom(byAge, NOW).pass.mid < 20 * MIN);
  // Peu de chantiers dans le projet : les autres projets complètent.
  assert.equal(referenceFrom(others, NOW, 'p1').pass.mid, 40 * MIN);
});

test('dépendance bloquée : un échec, et ce qui l’attend, ne sont pas comptés', () => {
  const failed = card({ state: 'failed', column: 'review', attempt: 1 });
  const stuck = card({ dependsOn: failed.id });
  const stuckToo = card({ dependsOn: stuck.id });
  const fine = card();
  const e = est([failed, stuck, stuckToo, fine])!;
  assert.equal(e.remaining, 1);
  assert.deepEqual([...e.blocked].sort(), [failed.id, stuck.id, stuckToo.id].sort());
  assert.equal(e.finishAt, NOW + 47.5 * MIN);
  assert.equal(est([failed, stuck]), null);
});

test('filtre par projet : les chantiers des autres projets placés avant comptent', () => {
  const other = card({ projectId: 'p2', queuedAt: iso(NOW - 120 * MIN) });
  const mine = card({ projectId: 'p1', queuedAt: iso(NOW - 10 * MIN) });
  const alone = est([mine], { projectId: 'p1' })!;
  const behind = est([other, mine], { projectId: 'p1' })!;
  assert.equal(alone.finishAt, NOW + 47.5 * MIN);
  assert.equal(behind.finishAt, NOW + (37.5 + 47.5) * MIN);
  assert.equal(behind.remaining, 1);
  // Le projet p2 passe en premier : sa fin est celle de son chantier seul.
  assert.equal(est([other, mine], { projectId: 'p2' })!.finishAt, NOW + 47.5 * MIN);
  assert.equal(est([other], { projectId: 'p1' }), null);
});

test('relecture et fusion avancent pendant que le suivant travaille', () => {
  const merging = card({ state: 'merging', column: 'merging', attempt: 1 });
  const queued = card();
  const e = est([merging, queued])!;
  assert.equal(e.perChantier.get(merging.id)!.endAt, NOW + 4 * MIN);
  assert.equal(e.perChantier.get(queued.id)!.startAt, NOW);
});

test('à 3 places : trois chantiers indépendants ensemble, le quatrième à la première place libre', () => {
  const [a, b, c, d] = [card(), card(), card(), card()];
  const one = est([a, b, c, d])!;
  assert.deepEqual(est([a, b, c, d], { slots: 1 })!.perChantier, one.perChantier, 'une place : comme sans valeur');
  const three = est([a, b, c, d], { slots: 3 })!;
  for (const x of [a, b, c]) assert.deepEqual(three.perChantier.get(x.id), { startAt: NOW, endAt: NOW + 47.5 * MIN });
  assert.deepEqual(three.perChantier.get(d.id), { startAt: NOW + 37.5 * MIN, endAt: NOW + 85 * MIN });
  assert.equal(three.finishAt, NOW + 85 * MIN);
  assert.ok(three.finishAt < one.finishAt);
});

test('à 3 places : « après » attend la fin de l’autre et laisse passer les indépendants', () => {
  const first = card();
  const after = card({ dependsOn: first.id });
  const free = card();
  const e = est([first, after, free], { slots: 3 })!;
  assert.equal(e.perChantier.get(free.id)!.startAt, NOW);
  assert.equal(e.perChantier.get(after.id)!.startAt, NOW + 47.5 * MIN);
  assert.equal(e.finishAt, NOW + 95 * MIN);
});

test('textes : arrondi à 5 min, jour ajouté, fourchette', () => {
  assert.equal(roundTo5(NOW + 2 * MIN + 31_000), NOW + 5 * MIN);
  assert.equal(clockText(new Date(2026, 11, 15, 16, 41).getTime()), '16 h 40');
  assert.equal(formatEstimateAt(new Date(2026, 11, 15, 16, 41).getTime(), NOW), 'vers 16 h 40');
  assert.equal(formatEstimateAt(new Date(2026, 11, 16, 9, 15).getTime(), NOW), 'demain vers 9 h 15');
  assert.equal(formatEstimateAt(new Date(2026, 11, 18, 9, 15).getTime(), NOW), 'vendredi vers 9 h 15');
  const e = est([card({ state: 'running', column: 'running', attempt: 1, elapsedMs: 12.5 * MIN })])!;
  const lines = estimateLines(e, NOW);
  assert.equal(lines.main, 'Fin estimée : vers 14 h 35 (dans 35 min) · 1 chantier');
  assert.equal(lines.range, 'entre 14 h 10 et 15 h 30');
  assert.equal(lines.rough, 'estimation grossière, peu d’historique');
  assert.equal(quantile([1, 2, 3, 4], 0.5), 2.5);
});
