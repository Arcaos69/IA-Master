import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { ChatUsage, QuotaReading } from './database.ts';
import { estimateFinish, type EstimateCard } from './estimate.ts';
import { forecastLines } from './quota-forecast-lines.ts';
import { claudeAccounts, costsFrom, DEFAULT_COSTS, forecastQuota, replayPoints, type CostRow, type ForecastCosts } from './quota-forecast.ts';

const MIN = 60_000;
const HOUR = 60 * MIN;
const NOW = new Date(2026, 11, 15, 14, 0, 0).getTime();
const iso = (ms: number) => new Date(ms).toISOString();

// Sans historique : 25 min par passage, 1,5 passage (2 passages de 1 et 0,5), 10 min de fin, 2 réponses du Master.
const COSTS: ForecastCosts = {
  pass: { five_hour: 10, seven_day: 1 },
  master: { five_hour: 2, seven_day: 0.5 },
  passSamples: 10,
  masterSamples: 10,
  rough: false,
};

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

const reading = (profile: string, window: 'five_hour' | 'seven_day', pct: number, resetsInMs: number | null): QuotaReading => ({
  id: `${profile}-${window}`, owner_id: 'u', engine_id: 'e', profile_id: profile, tool: 'claude', window, label: window,
  status: 'allowed', used_pct: pct, resets_at: resetsInMs === null ? null : iso(NOW + resetsInMs), source: 'officiel', measured_at: iso(NOW - MIN),
});

/** Un compte : jauge 5 h et 7 j (la semaine se remet à zéro dans 4 jours, sauf indication). */
const account = (profile: string, five: number, fiveResetsIn: number, week = 10, weekResetsIn = 4 * 24 * HOUR) => [
  reading(profile, 'five_hour', five, fiveResetsIn),
  reading(profile, 'seven_day', week, weekResetsIn),
];

const est = (cards: EstimateCard[], readings: QuotaReading[], costs: ForecastCosts = COSTS) =>
  estimateFinish({ cards, history: [], readings, now: NOW, quota: { costs } });

test('tout passe : une seule jauge qui monte, aucun événement', () => {
  const e = est([card()], account('claude-1', 10, 3 * HOUR, 20))!;
  const q = e.quota!;
  assert.equal(q.verdict, 'ok');
  assert.deepEqual(q.events, []);
  assert.equal(q.delayMs, 0);
  // 1,5 passage = 15 points, 2 réponses du Master = 4 points.
  assert.deepEqual(q.accounts[0].five, { from: 10, to: 29, added: 19, resetAt: null });
  assert.deepEqual(q.accounts[0].week, { from: 20, to: 22.5, added: 2.5, resetAt: null });
  assert.equal(forecastLines(q, NOW).verdict, 'Tout passe dans tes limites');
});

test('bascule : le compte 1 atteint 90 % en route, le compte 2 prend la suite', () => {
  const readings = [...account('claude-1', 80, 3 * HOUR), ...account('claude-2', 10, 4 * HOUR)];
  const q = est([card()], readings)!.quota!;
  assert.equal(q.verdict, 'bascule');
  const ev = q.events[0];
  assert.equal(ev.type, 'bascule');
  assert.equal(ev.type === 'bascule' && ev.toLabel, 'Claude 2');
  assert.equal(q.delayMs, 0);
  assert.deepEqual(q.accounts[0].five, { from: 80, to: 90, added: 10, resetAt: null });
  assert.deepEqual(q.accounts[1].five, { from: 10, to: 10 + 5 + 4, added: 9, resetAt: null });
  assert.match(forecastLines(q, NOW).verdict, /^Passe avec une bascule sur Claude 2 vers \d+ h \d{2}$/);
});

test('attente d’une remise à zéro 5 h : repousse l’heure de fin, une seule fois', () => {
  const readings = [...account('claude-1', 95, 30 * MIN), ...account('claude-2', 95, 60 * MIN)];
  const withQuota = est([card()], readings)!;
  const without = estimateFinish({ cards: [card()], history: [], readings, now: NOW })!;
  const q = withQuota.quota!;
  assert.equal(q.verdict, 'attente');
  const wait = q.events.find((e) => e.type === 'attente');
  assert.ok(wait && wait.type === 'attente');
  // Remise à zéro de Claude 1 dans 30 min + 1 min de marge.
  assert.equal(wait.from, NOW);
  assert.equal(wait.to, NOW + 31 * MIN);
  assert.equal(wait.window, 'five_hour');
  assert.equal(q.delayMs, 31 * MIN);
  // Cohérence : la fin est exactement la fin sans quota + l'attente (aucun calcul en double).
  assert.equal(withQuota.finishAt, without.finishAt + 31 * MIN);
  assert.equal(withQuota.perChantier.get([...withQuota.perChantier.keys()][0])!.startAt, NOW + 31 * MIN);
  assert.match(forecastLines(q, NOW).verdict, /^Pause prévue : remise à zéro attendue de 14 h 00 à 14 h 30 \(\+31 min\)$/);
});

test('tous les comptes pleins à 100 % sur 5 h : l’attente des crédits n’est pas comptée deux fois', () => {
  const readings = [...account('claude-1', 100, 30 * MIN), ...account('claude-2', 100, 60 * MIN)];
  const withQuota = est([card()], readings)!;
  const without = estimateFinish({ cards: [card()], history: [], readings, now: NOW })!;
  assert.equal(without.resumeAt, NOW + 30 * MIN);
  assert.equal(withQuota.finishAt, without.finishAt + MIN); // la même attente, plus la marge de reprise
});

test('limite 7 jours bloquante : verdict, pause jusqu’à la remise à zéro, autre IA proposée', () => {
  const readings = [...account('claude-1', 20, 3 * HOUR, 96, 2 * 24 * HOUR), ...account('claude-2', 20, 3 * HOUR, 97, 3 * 24 * HOUR)];
  const e = est([card()], readings)!;
  const q = e.quota!;
  assert.equal(q.verdict, 'bloque_semaine');
  const wait = q.events.find((x) => x.type === 'attente')!;
  assert.ok(wait.type === 'attente' && wait.window === 'seven_day');
  assert.equal(wait.type === 'attente' && wait.to, NOW + 2 * 24 * HOUR + MIN);
  const lines = forecastLines(q, NOW);
  assert.match(lines.verdict, /^Limite de la semaine atteinte vers 14 h 00 : pause jusqu’à /);
  assert.match(lines.verdict, /choisis une autre IA dans Réglages$/);
  assert.ok(e.finishAt >= NOW + 2 * 24 * HOUR);
});

test('remise à zéro pendant la file : la jauge repart de 0, aucune attente', () => {
  const readings = account('claude-1', 60, 20 * MIN);
  const cards = [card(), card(), card()];
  const q = est(cards, readings)!.quota!;
  assert.equal(q.verdict, 'ok');
  assert.deepEqual(q.events, []);
  const five = q.accounts[0].five!;
  assert.equal(five.from, 60);
  // 3 chantiers coûtent 57 points : sans remise à zéro on dépasserait 100 %.
  assert.ok(five.to < 60 + 57 && five.to > 0, `to = ${five.to}`);
});

test('une remise à zéro déjà passée dans la mesure : la jauge compte comme vide', () => {
  const [acc] = claudeAccounts([reading('claude-1', 'five_hour', 99, -10 * MIN), reading('claude-1', 'seven_day', 30, 2 * 24 * HOUR)], NOW);
  assert.equal(acc.five!.pct, 0);
  assert.equal(acc.five!.resetsAt, NOW - 10 * MIN + 5 * HOUR);
});

test('aucun chantier ouvert : null ; aucun compte mesuré : pas de projection mais une fin estimée', () => {
  assert.equal(est([], account('claude-1', 10, HOUR)), null);
  const e = est([card()], [])!;
  assert.equal(e.quota, null);
  assert.ok(e.finishAt > NOW);
  assert.equal(forecastQuota({ steps: [], accounts: claudeAccounts(account('claude-1', 10, HOUR), NOW), costs: COSTS, now: NOW }), null);
});

test('sans mesure : coûts par défaut prudents et estimation grossière', () => {
  const c = costsFrom([], NOW);
  assert.deepEqual(c.pass, DEFAULT_COSTS.pass);
  assert.deepEqual(c.master, DEFAULT_COSTS.master);
  assert.equal(c.rough, true);
  const q = est([card()], account('claude-1', 10, HOUR), c)!.quota!;
  assert.equal(q.rough, true);
  assert.equal(forecastLines(q, NOW).rough, 'estimation grossière, peu de mesures');
  assert.equal(forecastLines(est([card()], account('claude-1', 10, HOUR))!.quota!, NOW).rough, null);
});

test('coûts : médiane des hausses mesurées sur 30 jours, par genre de réponse', () => {
  const row = (kind: string, from: number, to: number, ageDays = 1): CostRow => ({
    kind,
    created_at: iso(NOW - ageDays * 24 * HOUR),
    usage: { quota: { profile_id: 'claude-1', five_hour: { from, to }, seven_day: { from: 10, to: 10 } } } as ChatUsage,
  });
  const rows = [
    row('worker', 0, 6), row('worker', 10, 30), row('worker', 30, 39), row('worker', 0, 90, 45), // la dernière est trop vieille
    row('master', 0, 1), row('master', 1, 3), row('master', 3, 4),
    { kind: 'master', created_at: iso(NOW), usage: null } as CostRow,
  ];
  const c = costsFrom(rows, NOW);
  assert.equal(c.pass.five_hour, 9); // 6, 9, 20
  assert.equal(c.master.five_hour, 1); // 1, 2, 1
  assert.equal(c.pass.seven_day, 0);
  assert.equal(c.rough, false);
  assert.equal(c.passSamples, 3);
});

// ---------------------------------------------------------------------------
// Données FICTIVES : mesures par cost_usd, réponses simultanées, compte de départ, affichage.
// ---------------------------------------------------------------------------

const answer = (minutesAgo: number, lasts: number, from: number, to: number, usd: number): CostRow => ({
  kind: 'worker',
  created_at: iso(NOW - minutesAgo * MIN),
  updated_at: iso(NOW - (minutesAgo - lasts) * MIN),
  usage: { cost_usd: usd, quota: { profile_id: 'claude-1', five_hour: { from, to }, seven_day: { from, to } } } as ChatUsage,
});

test('réponses simultanées sur un compte : leur hausse commune est comptée une seule fois', () => {
  // Trois paires qui se chevauchent ; chaque paire fait monter la jauge de 10 points pour 2 $ au total.
  const rows = [0, 1, 2].flatMap((i) => [answer(1000 - i * 100, 20, 10, 20, 1), answer(995 - i * 100, 20, 10, 20, 1)]);
  const c = costsFrom(rows, NOW);
  assert.equal(c.ratios!['claude-1'].five_hour, 5);
  assert.equal(c.pass.five_hour, 5);
  assert.equal(replayPoints(rows).cases, 0);
});

test('passage en cours sur Claude 2 : la projection part de ce compte et ne recompte pas ce qui est consommé', () => {
  const readings = [...account('claude-1', 10, 3 * HOUR), ...account('claude-2', 40, 3 * HOUR)];
  const run = (elapsed: number) =>
    est([card({ state: 'running', column: 'running', attempt: 1, elapsedMs: elapsed * MIN, workingProfileId: 'claude-2' })], readings)!.quota!;
  const q = run(12.5);
  assert.equal(q.accounts[0].five!.added, 0);
  // Moitié du passage restante (5) + 0,5 passage (5) + 2 réponses du Master (4).
  assert.equal(q.accounts[1].five!.added, 14);
  assert.ok(run(20).accounts[1].five!.added < 14);
});

test('remise à zéro avant la fin : elle est écrite avec son heure', () => {
  const q = est([card(), card(), card()], account('claude-1', 60, 20 * MIN))!.quota!;
  assert.equal(q.accounts[0].five!.resetAt, NOW + 20 * MIN);
  assert.match(forecastLines(q, NOW).accounts.join('\n'), /5 h : 60 %, remise à zéro à 14 h 20, puis \d+ % à la fin \(\+57\)/);
  const same = est([card()], account('claude-1', 7, 3 * HOUR))!.quota!;
  assert.match(forecastLines(same, NOW).accounts[0], /^Claude 1 · 5 h : 7 % → 26 % \(\+19\)/);
});

test('petites hausses (données fictives) : le rapport au cost_usd retrouve ce que l’arrondi efface', () => {
  // 30 passages de 0,4 point chacun sur une jauge entière : la plupart mesurent 0, la médiane des hausses vaut donc 0.
  const rows = Array.from({ length: 30 }, (_, i) => answer((30 - i) * 60, 20, Math.floor(0.4 * i), Math.floor(0.4 * (i + 1)), 0.1));
  const c = costsFrom(rows, NOW);
  // Dix passages en file coûtent 4 points en vrai : l'ancienne méthode en annonçait 0.
  assert.ok(Math.abs(10 * c.pass.five_hour - 4) < 0.5, `${10 * c.pass.five_hour}`);
});

// Sur UN passage, de taille inconnue avant son départ, le cost_usd ne fait pas mieux que la médiane des hausses.
test('rejeu des points (données fictives) : pas pire que la médiane des hausses sur un passage seul', () => {
  let seed = 11;
  const rnd = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  // 40 passages : 4 points par dollar, jauge entière (arrondie), taille très variable.
  const rows: CostRow[] = [];
  let gauge = 0;
  for (let i = 0; i < 40; i++) {
    const usd = 0.2 + 1.5 * rnd() ** 2;
    const from = Math.floor(gauge);
    gauge += 4 * usd;
    rows.push(answer((40 - i) * 60, 20, from, Math.floor(gauge), usd));
  }
  const points = replayPoints(rows);
  const rises = rows.map((r) => r.usage!.quota!.five_hour!).map((g) => g.to! - g.from!);
  const median = (v: number[]) => [...v].sort((a, b) => a - b)[Math.floor(v.length / 2)];
  // Ancienne méthode : médiane des hausses des passages précédents.
  const oldError = median(rises.slice(3).map((actual, i) => Math.abs(median(rises.slice(0, i + 3)) - actual)));
  console.log(
    `rejeu fictif des points 5 h : ancienne ${oldError.toFixed(1)} pt, nouvelle ${points.medianError!.toFixed(1)} pt, ` +
      `${(points.coverage! * 100).toFixed(0)} % dans la fourchette (${points.cases} cas)`,
  );
  assert.ok(points.medianError! <= oldError + 0.25, `${points.medianError} / ${oldError}`);
  assert.ok(points.coverage! >= 0.7, `${points.coverage}`);
});

test('urgence : l’estimation va jusqu’à 100 % sans bascule, puis retrouve les seuils normaux à la fin', () => {
  const readings = [...account('claude-1', 80, 3 * HOUR), ...account('claude-2', 10, 4 * HOUR)];
  const run = (urgence: { until: number | null }) =>
    estimateFinish({ cards: [card()], history: [], readings, now: NOW, quota: { costs: COSTS, urgence } })!.quota!;
  const on = run({ until: null });
  assert.equal(on.verdict, 'ok');
  assert.deepEqual(on.accounts[0].five, { from: 80, to: 99, added: 19, resetAt: null });
  assert.equal(run({ until: NOW }).verdict, 'bascule');
});
