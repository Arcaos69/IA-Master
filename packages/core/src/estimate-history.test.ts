// Historique, attentes et justesse de l'heure de fin. TOUTES LES DONNÉES DE CE FICHIER SONT FICTIVES (aucune mesure réelle).
import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { ChatUsage } from './database.ts';
import {
  accuracyLine,
  estimateFinish,
  estimateLines,
  historySamples,
  predictWork,
  quantile,
  replayAccuracy,
  type EstimateCard,
  type HistoryInput,
  type HistorySample,
} from './estimate.ts';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const NOW = new Date(2026, 11, 23, 11, 10, 0).getTime();
const iso = (ms: number) => new Date(ms).toISOString();

type Task = HistoryInput['tasks'][number];
type Message = HistoryInput['messages'][number];

const answer = (chatId: string, start: number, ms: number, over: Partial<Message> = {}): Message => ({
  chat_id: chatId,
  role: 'assistant',
  status: 'done',
  usage: { duration_ms: ms } as ChatUsage,
  notice: null,
  model: 'claude-sonnet-5-6',
  created_at: iso(start),
  updated_at: iso(start + ms),
  ...over,
});

/** Des chantiers fusionnés : un passage de `work` minutes, puis la fusion `wait` minutes après. */
function merged(list: readonly { work: number; wait: number }[]): HistoryInput {
  const tasks: Task[] = [];
  const chats: HistoryInput['chats'][number][] = [];
  const messages: Message[] = [];
  list.forEach(({ work, wait }, i) => {
    const finished = NOW - (i + 1) * 12 * HOUR;
    const start = finished - (work + wait) * MIN;
    tasks.push({ id: `t${i}`, project_id: 'p1', attempt: 1, run_state: 'merged', finished_at: iso(finished), updated_at: iso(finished) });
    chats.push({ id: `k${i}`, kind: 'worker', task_id: `t${i}` });
    messages.push(answer(`k${i}`, start, work * MIN));
  });
  return { tasks, chats, messages };
}

const running = (elapsedMin: number, over: Partial<EstimateCard> = {}): EstimateCard => ({
  id: 'now',
  projectId: 'p1',
  state: 'running',
  attempt: 1,
  elapsedMs: elapsedMin * MIN,
  queuedAt: iso(NOW - elapsedMin * MIN),
  dependsOn: null,
  column: 'running',
  model: 'Sonnet',
  workingProfileId: 'claude-1',
  ...over,
});

// L'ancienne méthode (avant ce changement), gardée ici pour comparer : médiane de tous les passages, des tentatives et du
// temps « dernier passage → fusion » SANS plafond ; fourchette aux quartiles.
type Raw = { attempts: number; passMs: number[]; tailMs: number };
function oldPrediction(history: readonly Raw[], q: number) {
  const pass = quantile(history.flatMap((h) => h.passMs), q);
  const attempts = Math.max(1, quantile(history.map((h) => h.attempts), q));
  const tail = quantile(history.map((h) => h.tailMs), q);
  return { pass, attempts, tail };
}
const oldRunningLeft = (history: readonly Raw[], elapsed: number) => {
  const { pass, attempts, tail } = oldPrediction(history, 0.5);
  return Math.max(pass - elapsed, 5 * MIN) + Math.max(0, attempts - 1) * pass + tail;
};

// Le cas de la capture : un seul chantier, 13 min de travail, et un historique où beaucoup de PR ont attendu des jours.
const CAPTURE = [
  { work: 18, wait: 3 * 24 * 60 },
  { work: 25, wait: 4 * 24 * 60 },
  { work: 12, wait: 6 },
  { work: 31, wait: 3 * 24 * 60 },
  { work: 22, wait: 9 },
  { work: 16, wait: 2 * 24 * 60 },
  { work: 40, wait: 5 * 24 * 60 },
  { work: 20, wait: 7 },
  { work: 27, wait: 3 * 24 * 60 },
];

test('cas de la capture : des fusions restées en attente des jours ne repoussent plus la fin de plusieurs jours', () => {
  const history = historySamples(merged(CAPTURE), NOW);
  const e = estimateFinish({ cards: [running(13)], history, readings: [], now: NOW })!;
  const before = oldRunningLeft(CAPTURE.map((c) => ({ attempts: 1, passMs: [c.work * MIN], tailMs: c.wait * MIN })), 13 * MIN);
  const min = (ms: number) => Math.round(ms / MIN);
  console.log(
    `cas fictif de la capture : avant dans ${(before / HOUR).toFixed(1)} h, après dans ${min(e.finishAt - NOW)} min ` +
      `(entre ${min(e.low - NOW)} et ${min(e.high - NOW)} min) · ${estimateLines(e, NOW).main}`,
  );
  assert.ok(before > 2 * DAY, `avant : ${before / HOUR} h`);
  assert.ok(e.finishAt - NOW < 30 * MIN, `après : ${(e.finishAt - NOW) / MIN} min`);
  assert.ok(e.high - NOW < HOUR, `haut de fourchette : ${(e.high - NOW) / MIN} min`);
  assert.match(estimateLines(e, NOW).main, /^Fin estimée : vers 11 h \d{2} \(dans \d+ min\) · 1 chantier$/);
});

test('passage : duration_ms si elle est valide, sinon les dates ; bascule et morceau coupé', () => {
  const finished = NOW - HOUR;
  const one = (messages: Message[]) =>
    historySamples(
      {
        tasks: [{ id: 't', project_id: 'p1', attempt: 1, run_state: 'merged', finished_at: iso(finished), updated_at: iso(finished) }],
        chats: [{ id: 'k', kind: 'worker', task_id: 't' }],
        messages,
      },
      NOW,
    )[0];
  const start = finished - 3 * HOUR;
  // La ligne a été retouchée deux heures après : la durée donnée par l'outil fait foi.
  assert.deepEqual(one([answer('k', start, 10 * MIN, { updated_at: iso(start + 2 * HOUR) })]).passMs, [10 * MIN]);
  assert.deepEqual(one([answer('k', start, 10 * MIN, { usage: null, notice: null })]).passMs, [10 * MIN]);
  // Bascule de compte : l'outil ne compte que le dernier compte, on garde les dates.
  const switched = answer('k', start, 4 * MIN, { notice: 'Limite atteinte sur Claude 1 : réponse faite avec Claude 2.', updated_at: iso(start + 15 * MIN) });
  assert.deepEqual(one([switched]).passMs, [15 * MIN]);
  // Morceau coupé par une pause : il s'ajoute au passage suivant.
  const cut = answer('k', start, 6 * MIN, { status: 'cancelled' });
  assert.deepEqual(one([cut, answer('k', start + HOUR, 9 * MIN)]).passMs, [15 * MIN]);
});

test('chantiers archivés : leurs passages servent (la requête légère les rapporte avec leur discussion)', () => {
  const history = historySamples(merged([{ work: 8, wait: 4 }, { work: 9, wait: 4 }, { work: 10, wait: 4 }]), NOW);
  assert.equal(history.length, 3);
  const e = estimateFinish({ cards: [running(0, { state: 'queued', column: 'queued', attempt: 0 })], history, readings: [], now: NOW })!;
  // Médiane des passages (9 min, pondérée par l'âge) + 4 min de fin.
  assert.ok(Math.abs(e.finishAt - (NOW + 13 * MIN)) < 5000);
});

test('valeurs aberrantes : un passage de 10 h est écarté de la référence', () => {
  const history = historySamples(merged([10, 11, 12, 13, 14, 600].map((work) => ({ work, wait: 4 }))), NOW);
  const p = predictWork(history, { projectId: 'p1', model: 'Sonnet' }, NOW);
  assert.ok(p.high < 25 * MIN, `${p.high / MIN}`);
});

test('chantier qui attend une décision : pas d’heure, et ceux qui le suivent non plus', () => {
  const paused = running(0, { id: 'a', state: 'queued', column: 'queued', paused: true });
  const after = running(0, { id: 'b', state: 'queued', column: 'queued', dependsOn: 'a' });
  const stale = running(3 * 24 * 60, { id: 'c', state: 'reported', column: 'review' });
  const alone = estimateFinish({ cards: [paused, after, stale], history: [], readings: [], now: NOW })!;
  assert.equal(alone.remaining, 0);
  assert.deepEqual([...alone.waiting].sort(), ['a', 'b', 'c']);
  assert.equal(estimateLines(alone, NOW).main, 'Plus de travail en cours : 3 chantiers attendent ta décision');
  const busy = estimateFinish({ cards: [running(13), stale], history: [], readings: [], now: NOW })!;
  assert.match(estimateLines(busy, NOW).main, /^Fin du travail estimée : /);
  assert.equal(estimateLines(busy, NOW).waiting, '1 chantier attend ta décision, sans heure prévue');
});

// ---------------------------------------------------------------------------
// Rejeu
// ---------------------------------------------------------------------------

/** 60 chantiers fictifs, tirés d'un hasard reproductible : passages de 8 à 45 min, 1 sur 5 corrigé, 1 sur 2 en attente. */
function fictitious(): { samples: HistorySample[]; raw: Map<string, Raw> } {
  let seed = 7;
  const rnd = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  const samples: HistorySample[] = [];
  const raw = new Map<string, Raw>();
  for (let i = 0; i < 60; i++) {
    const attempts = rnd() < 0.2 ? 2 : 1;
    const passMs = Array.from({ length: attempts }, () => Math.round(8 + 37 * rnd() ** 2) * MIN);
    const waited = rnd() < 0.5;
    const tail = Math.round(waited ? 90 + rnd() * 4000 : 3 + rnd() * 12) * MIN;
    const startedAt = NOW - 25 * DAY + i * 9 * HOUR;
    const finishedAt = startedAt + passMs.reduce((a, b) => a + b, 0) + Math.min(tail, 6 * HOUR);
    samples.push({
      id: `f${i}`,
      projectId: 'p1',
      startedAt: iso(startedAt),
      finishedAt: iso(finishedAt),
      attempts,
      passMs,
      tailMs: tail <= HOUR ? tail : null,
      model: 'Sonnet',
    });
    raw.set(`f${i}`, { attempts, passMs, tailMs: tail });
  }
  return { samples, raw };
}

test('rejeu (données fictives) : la nouvelle méthode bat l’ancienne, et la fourchette couvre environ 80 % des cas', () => {
  const { samples, raw } = fictitious();
  const now = replayAccuracy(samples);
  const old = replayAccuracy(samples, (before) => {
    const h = before.map((s) => raw.get(s.id)!);
    const of = (q: number) => {
      const p = oldPrediction(h, q);
      return p.pass * p.attempts + p.tail;
    };
    return { low: of(0.25), mid: of(0.5), high: of(0.75) };
  });
  console.log(
    `rejeu fictif : ancienne ${(old.medianErrorMs! / MIN).toFixed(1)} min / ${(old.coverage! * 100).toFixed(0)} %, ` +
      `nouvelle ${(now.medianErrorMs! / MIN).toFixed(1)} min / ${(now.coverage! * 100).toFixed(0)} % (${now.cases} cas)`,
  );
  assert.equal(now.cases, old.cases);
  assert.ok(now.medianErrorMs! < old.medianErrorMs!);
  assert.ok(now.coverage! >= 0.7 && now.coverage! <= 0.95, `${now.coverage}`);
  assert.match(accuracyLine(now), /^Écart habituel : \d+ min sur tes \d+ derniers chantiers$/);
});

test('rejeu : chaque estimation ne voit que les chantiers fusionnés avant le départ', () => {
  const { samples } = fictitious();
  let calls = 0;
  replayAccuracy(samples, (before, target, at) => {
    calls += 1;
    assert.equal(at, Date.parse((target as HistorySample).startedAt!));
    assert.ok(before.every((s) => Date.parse(s.finishedAt) < at));
    assert.ok(!before.includes(target as HistorySample));
    return predictWork(before, target, at);
  });
  assert.ok(calls > 0);
});

test('rejeu : trop peu de cas, on le dit', () => {
  const a = replayAccuracy(historySamples(merged(CAPTURE.slice(0, 4)), NOW));
  assert.equal(accuracyLine(a), 'Écart habituel : pas encore assez de chantiers passés pour le mesurer');
});
