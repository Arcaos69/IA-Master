// Heure de fin estimée des chantiers ouverts (écran « Agents »). Calcul local et pur : aucune IA, aucun réseau, aucune
// base. Il part des cartes déjà chargées, de l'historique des chantiers fusionnés (30 jours) et des mesures de quotas.
//
// Formule
// - Référence tirée de l'historique : MÉDIANE (pas moyenne) de la durée d'un passage de Claude Code, du nombre de
//   passages par chantier et du temps entre la fin du dernier passage et la fusion (relecture, tests, fusion).
//   La fourchette prend les quartiles 25 % et 75 % des mêmes durées. Moins de 3 mesures pour une valeur : valeur par
//   défaut (DEFAULT_REFERENCE) et `rough = true`.
// - Le moteur fait `slots` chantiers à la fois : seul un passage de Claude Code occupe une place. La relecture et la
//   fusion d'un chantier se font pendant que le suivant travaille. Les passages s'enchaînent sur chaque place dans
//   l'ordre de passage (queueOrder), et chaque chantier finit à la fin de ses passages + « fin médiane ».
// - Reste à faire : en cours = max(passage − temps déjà passé, 5 min) + passages restants + fin ; en file = (passages
//   attendus − passages déjà faits, au moins 1) + fin ; à relire = fin − temps déjà attendu (au moins 3 min) ; en
//   fusion = 40 % de la fin − temps déjà passé (au moins 2 min). Un chantier relancé pour une correction est « en
//   file » avec au moins un passage à faire : c'est ce qui repousse la fin.
// - Un chantier en échec, ou qui attend un chantier échoué/abandonné, n'est pas compté : il est dans `blocked`.
// - Crédits : si tous les comptes Claude mesurés sont à 100 % sur 5 h, aucun passage ne démarre avant la remise à zéro
//   la plus proche (`resumeAt`).
import { dependencyStatus, finishedDate } from './chantiers.ts';
import type { RunState } from './chantiers.ts';
import type { QuotaReading, Task } from './database.ts';
import type { AgentCard, AgentInput } from './agents.ts';
import { queueOrder } from './agents.ts';
import { claudeAccounts, forecastQuota } from './quota-forecast.ts';
import type { ForecastCosts, ForecastStep, QuotaForecast } from './quota-forecast.ts';
import { formatDuration, viewQuota } from './quotas.ts';

const MIN = 60_000;
const DAY = 24 * 60 * MIN;

/** Fenêtre de l'historique lu pour la référence. */
export const ESTIMATE_HISTORY_DAYS = 30;
/** Un projet a assez d'historique à partir de ce nombre de chantiers fusionnés ; sinon on prend tous les projets. */
export const PROJECT_MIN_SAMPLES = 5;
/** En dessous de ce nombre de mesures, on prend la valeur par défaut. */
export const MIN_MEASURES = 3;

type Spread = { low: number; mid: number; high: number };

/** Valeurs par défaut sans historique : 25 min par passage, 1,5 passage par chantier, 10 min de relecture + fusion. */
export const DEFAULT_REFERENCE = {
  pass: { low: 15 * MIN, mid: 25 * MIN, high: 40 * MIN },
  attempts: { low: 1, mid: 1.5, high: 2 },
  tail: { low: 5 * MIN, mid: 10 * MIN, high: 20 * MIN },
} as const;

/** Un chantier fusionné, résumé pour la référence. `passMs` vide : les passages ne sont pas connus (seulement le nombre). */
export type HistorySample = {
  id: string;
  projectId: string;
  finishedAt: string;
  attempts: number;
  passMs: number[];
  tailMs: number | null;
};

export type EstimateCard = Pick<AgentCard, 'id' | 'projectId' | 'state' | 'attempt' | 'elapsedMs' | 'queuedAt' | 'dependsOn' | 'column'>;

export type Reference = {
  pass: Spread;
  attempts: Spread;
  tail: Spread;
  /** Valeurs par défaut utilisées pour au moins une des trois : estimation grossière. */
  rough: boolean;
  /** Chantiers fusionnés qui ont servi. */
  samples: number;
  /** 'projet' : l'historique du projet filtré ; 'tous' : tous les projets. */
  scope: 'projet' | 'tous';
};

export type Estimate = {
  finishAt: number;
  low: number;
  high: number;
  /** Chantiers comptés (ceux du projet filtré s'il y en a un). */
  remaining: number;
  perChantier: Map<string, { startAt: number; endAt: number }>;
  /** Chantiers non comptés : en échec, ou qui attendent un chantier échoué ou abandonné. */
  blocked: string[];
  rough: boolean;
  /** Remise à zéro attendue quand tous les comptes Claude sont à 100 % (le prochain démarrage attend), sinon null. */
  resumeAt: number | null;
  /** Chantiers qui repartent pour une correction (sert à expliquer un recul). */
  corrections: string[];
  /** Projection des limites Claude à la fin (scénario médian), ou null sans `quota` en entrée ou sans compte mesuré. */
  quota: QuotaForecast | null;
};

// ---------------------------------------------------------------------------
// Statistiques
// ---------------------------------------------------------------------------

/** Quantile (0 à 1) par interpolation linéaire ; liste non vide. */
export function quantile(values: readonly number[], q: number): number {
  const v = [...values].sort((a, b) => a - b);
  const pos = (v.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return v[lo] + (v[hi] - v[lo]) * (pos - lo);
}

function spreadOf(values: readonly number[], fallback: Spread): { spread: Spread; fromHistory: boolean } {
  if (values.length < MIN_MEASURES) return { spread: fallback, fromHistory: false };
  return {
    spread: { low: quantile(values, 0.25), mid: quantile(values, 0.5), high: quantile(values, 0.75) },
    fromHistory: true,
  };
}

const at = (iso: string | null | undefined): number | null => {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(t) ? t : null;
};

/**
 * Les chantiers fusionnés des 30 derniers jours que contiennent déjà les données de l'écran (messages compris :
 * durée de chaque passage et temps entre le dernier passage et la fusion).
 */
export function historySamples(input: AgentInput, now: number): HistorySample[] {
  const workerChat = new Map<string, string>();
  for (const c of input.chats) if (c.kind === 'worker' && c.task_id) workerChat.set(c.id, c.task_id);
  const passes = new Map<string, { start: number; end: number }[]>();
  for (const m of input.messages) {
    const taskId = workerChat.get(m.chat_id);
    if (!taskId || m.role !== 'assistant' || m.status !== 'done') continue;
    const start = at(m.created_at);
    const end = at(m.updated_at);
    if (start === null || end === null || end < start) continue;
    passes.set(taskId, [...(passes.get(taskId) ?? []), { start, end }]);
  }
  const out: HistorySample[] = [];
  for (const t of input.tasks) {
    if (t.run_state !== 'merged') continue;
    const finished = at(finishedDate(t));
    if (finished === null || now - finished > ESTIMATE_HISTORY_DAYS * DAY) continue;
    const list = passes.get(t.id) ?? [];
    const lastEnd = list.reduce<number | null>((m, p) => (m === null || p.end > m ? p.end : m), null);
    out.push({
      id: t.id,
      projectId: t.project_id,
      finishedAt: new Date(finished).toISOString(),
      attempts: Math.max(1, t.attempt),
      passMs: list.map((p) => p.end - p.start).filter((ms) => ms >= MIN),
      tailMs: lastEnd === null ? null : Math.max(0, finished - lastEnd),
    });
  }
  return out;
}

/** Une ligne de la requête légère (30 jours de chantiers fusionnés) : seul le nombre de passages est connu. */
export type HistoryRow = Pick<Task, 'id' | 'project_id' | 'attempt' | 'finished_at'>;

export function samplesFromRows(rows: readonly HistoryRow[]): HistorySample[] {
  const out: HistorySample[] = [];
  for (const r of rows) {
    if (!r.finished_at || at(r.finished_at) === null) continue;
    out.push({ id: r.id, projectId: r.project_id, finishedAt: r.finished_at, attempts: Math.max(1, r.attempt), passMs: [], tailMs: null });
  }
  return out;
}

/** Réunit deux listes d'échantillons : pour un même chantier, celui qui a le détail des passages l'emporte. */
export function mergeSamples(...lists: readonly (readonly HistorySample[])[]): HistorySample[] {
  const byId = new Map<string, HistorySample>();
  for (const list of lists) {
    for (const s of list) {
      const old = byId.get(s.id);
      if (!old || (old.passMs.length === 0 && s.passMs.length > 0)) byId.set(s.id, s);
    }
  }
  return [...byId.values()];
}

/** Référence (médianes et quartiles) : 30 derniers jours, projet filtré s'il a au moins 5 chantiers fusionnés. */
export function referenceFrom(history: readonly HistorySample[], now: number, projectId: string | null = null): Reference {
  const recent = history.filter((s) => {
    const t = at(s.finishedAt);
    return t !== null && now - t <= ESTIMATE_HISTORY_DAYS * DAY;
  });
  const own = projectId ? recent.filter((s) => s.projectId === projectId) : [];
  const scope = projectId && own.length >= PROJECT_MIN_SAMPLES ? 'projet' : 'tous';
  const used = scope === 'projet' ? own : recent;
  const pass = spreadOf(used.flatMap((s) => s.passMs), DEFAULT_REFERENCE.pass);
  const attempts = spreadOf(used.map((s) => s.attempts), DEFAULT_REFERENCE.attempts);
  const tail = spreadOf(used.flatMap((s) => (s.tailMs === null ? [] : [s.tailMs])), DEFAULT_REFERENCE.tail);
  return {
    pass: pass.spread,
    attempts: attempts.spread,
    tail: tail.spread,
    rough: used.length < MIN_MEASURES || !pass.fromHistory || !attempts.fromHistory || !tail.fromHistory,
    samples: used.length,
    scope,
  };
}

// ---------------------------------------------------------------------------
// Crédits Claude
// ---------------------------------------------------------------------------

/**
 * Tous les comptes Claude mesurés sont à 100 % sur 5 h : renvoie la remise à zéro la plus proche (ms), sinon null
 * (un compte libre, aucune mesure, ou remise à zéro inconnue).
 */
export function creditsResumeAt(readings: readonly QuotaReading[], now: number): number | null {
  const accounts = new Map<string, QuotaReading>();
  for (const r of readings) if (r.tool === 'claude' && r.window === 'five_hour') accounts.set(r.profile_id, r);
  if (accounts.size === 0) return null;
  let soonest: number | null = null;
  for (const r of accounts.values()) {
    const v = viewQuota(r, now);
    if (v.state !== 'full' || v.resetsInMs === null) return null;
    const when = now + v.resetsInMs;
    if (soonest === null || when < soonest) soonest = when;
  }
  return soonest;
}

// ---------------------------------------------------------------------------
// Simulation
// ---------------------------------------------------------------------------

const OPEN_STATES: readonly RunState[] = ['queued', 'running', 'reported', 'merging', 'failed'];
const MIN_PASS_LEFT = 5 * MIN;
const MIN_REVIEW_LEFT = 3 * MIN;
const MIN_MERGE_LEFT = 2 * MIN;
const MERGE_SHARE = 0.4;

type Scenario = 'low' | 'mid' | 'high';

export type EstimateInput = {
  /** Les cartes de TOUS les projets (l'ordre de passage est global), terminées comprises (elles sont ignorées). */
  cards: readonly EstimateCard[];
  history: readonly HistorySample[];
  readings: readonly QuotaReading[];
  now: number;
  /** Chantiers que le moteur fait en même temps (publishedChantierSlots). Sans valeur : un seul. */
  slots?: number;
  /** Projet filtré : la fin estimée est celle de son dernier chantier dans l'ordre global. */
  projectId?: string | null;
  /** Projection des limites Claude : sans elle, l'estimation est celle d'avant (seulement crédits à 100 % sur 5 h). */
  quota?: EstimateQuota;
};

/** Ce qu'il faut en plus pour projeter les limites : les coûts médians (costsFrom). Les jauges viennent de `readings`. */
export type EstimateQuota = { costs: ForecastCosts };

/** Un chantier placé dans le temps ; le reste sert à la projection des limites (quota-forecast.ts). */
type Timing = { startAt: number; endAt: number; step: ForecastStep };

function simulate(
  ordered: { running: EstimateCard[]; review: EstimateCard[]; queue: EstimateCard[] },
  ref: Reference,
  s: Scenario,
  now: number,
  resumeAt: number | null,
  blocked: ReadonlySet<string>,
  slots: number,
): Map<string, Timing> {
  const P = ref.pass[s];
  const A = Math.max(1, ref.attempts[s]);
  const T = ref.tail[s];
  const out = new Map<string, Timing>();
  /** Pour chaque place, le moment où elle se libère. */
  const free: number[] = Array.from({ length: Math.max(1, Math.floor(slots) || 1) }, () => now);
  const firstFree = () => free.indexOf(Math.min(...free));
  const put = (id: string, startAt: number, endAt: number, workStart: number, workEnd: number, passes: number, masterReplies: 1 | 2) =>
    out.set(id, { startAt, endAt, step: { id, workStart, workEnd, endAt, passes, masterReplies } });

  // Le passage en cours occupe une place ; ses passages restants se suivent.
  for (const c of ordered.running) {
    const left = Math.max(P - c.elapsedMs, MIN_PASS_LEFT) + Math.max(0, A - Math.max(1, c.attempt)) * P;
    const slot = firstFree();
    const start = Math.max(free[slot], now);
    free[slot] = start + left;
    put(c.id, now - c.elapsedMs, free[slot] + T, start, free[slot], left / P, 2);
  }
  // Relecture et fusion : pas de place de travail, elles avancent pendant que le suivant travaille.
  for (const c of ordered.review) {
    const left = c.state === 'merging' ? Math.max(T * MERGE_SHARE - c.elapsedMs, MIN_MERGE_LEFT) : Math.max(T - c.elapsedMs, MIN_REVIEW_LEFT);
    put(c.id, now, now + left, now, now, 0, 1);
  }
  // La file : chaque place libre prend le chantier suivant ; « après X » attend la fusion de X.
  const pending = [...ordered.queue];
  while (pending.length > 0) {
    const slot = firstFree();
    // Quand un chantier « après X » peut partir (jamais tant que X n'est pas lui-même placé).
    const readyAt = (c: EstimateCard) =>
      pending.some((p) => p.id === c.dependsOn) ? Infinity : ((c.dependsOn ? out.get(c.dependsOn)?.endAt : undefined) ?? now);
    let next = 0;
    // À plusieurs places, comme le moteur : un chantier qui attend laisse passer les indépendants.
    if (free.length > 1) {
      const times = pending.map(readyAt);
      next = times.findIndex((t) => t <= free[slot]);
      if (next < 0) next = Math.max(0, times.indexOf(Math.min(...times)));
    }
    const [c] = pending.splice(next, 1);
    let start = Math.max(free[slot], now);
    const dep = c.dependsOn ? out.get(c.dependsOn) : undefined; // sa fin, sans attente de quota : le décalage se cumule ensuite
    if (dep) start = Math.max(start, dep.endAt);
    if (resumeAt !== null) start = Math.max(start, resumeAt);
    const passes = Math.max(1, A - Math.max(0, c.attempt));
    free[slot] = start + passes * P;
    put(c.id, start, free[slot] + T, start, free[slot], passes, 2);
  }
  for (const id of blocked) out.delete(id);
  return out;
}

/**
 * Applique la projection des limites : une attente de remise à zéro repousse le début (file) et la fin de chaque chantier
 * qui vient après. Un seul calcul du temps : l'heure de fin est celle de cette liste décalée.
 */
function withQuota(
  timings: Map<string, Timing>,
  queued: ReadonlySet<string>,
  quota: EstimateQuota | undefined,
  readings: readonly QuotaReading[],
  now: number,
): { times: Map<string, { startAt: number; endAt: number }>; forecast: QuotaForecast | null } {
  const forecast = quota
    ? forecastQuota({ steps: [...timings.values()].map((t) => t.step), accounts: claudeAccounts(readings, now), costs: quota.costs, now })
    : null;
  const times = new Map<string, { startAt: number; endAt: number }>();
  for (const [id, t] of timings) {
    const sh = forecast?.shifts.get(id);
    times.set(id, { startAt: t.startAt + (sh && queued.has(id) ? sh.before : 0), endAt: t.endAt + (sh ? sh.after : 0) });
  }
  return { times, forecast };
}

/** Fin estimée de ce qui est ouvert, ou null s'il n'y a rien à compter (rien d'ouvert, ou tout est bloqué). */
export function estimateFinish(input: EstimateInput): Estimate | null {
  const { cards, now } = input;
  const projectId = input.projectId ?? null;
  const open = cards.filter((c) => OPEN_STATES.includes(c.state));
  if (open.length === 0) return null;

  // Chantiers bloqués : en échec, ou en attente d'un chantier échoué/abandonné (de proche en proche).
  const byId = new Map(cards.map((c) => [c.id, c]));
  const blocked = new Set(open.filter((c) => c.state === 'failed').map((c) => c.id));
  for (let changed = true; changed; ) {
    changed = false;
    for (const c of open) {
      if (blocked.has(c.id) || !c.dependsOn) continue;
      const dep = byId.get(c.dependsOn);
      const status = dep ? dependencyStatus({ title: '', run_state: dep.state }) : 'ready';
      if (status === 'abandoned' || blocked.has(c.dependsOn)) {
        blocked.add(c.id);
        changed = true;
      }
    }
  }
  const counted = open.filter((c) => !blocked.has(c.id));
  if (counted.length === 0) return null;

  // Ordre : ceux qui travaillent (plus ancien d'abord), la relecture/fusion, puis la file dans l'ordre du moteur.
  const byAge = (a: EstimateCard, b: EstimateCard) => a.queuedAt.localeCompare(b.queuedAt) || a.id.localeCompare(b.id);
  const ordered = {
    running: counted.filter((c) => c.state === 'running').sort(byAge),
    review: counted.filter((c) => c.state === 'reported' || c.state === 'merging').sort(byAge),
    queue: queueOrder(counted.filter((c) => c.state === 'queued')),
  };

  const ref = referenceFrom(input.history, now, projectId);
  const raw = creditsResumeAt(input.readings, now);
  const resumeAt = raw !== null && raw > now ? raw : null;
  // Avec la projection des limites, l'attente des crédits (tous les comptes pleins) est comptée par elle, une seule fois.
  const queued = new Set(ordered.queue.map((c) => c.id));
  const run = (s: Scenario) =>
    withQuota(simulate(ordered, ref, s, now, input.quota ? null : resumeAt, blocked, input.slots ?? 1), queued, input.quota, input.readings, now);
  const midRun = run('mid');
  const mid = midRun.times;
  const scoped = (m: Map<string, { endAt: number }>) => {
    let end: number | null = null;
    for (const c of counted) {
      if (projectId && c.projectId !== projectId) continue;
      const e = m.get(c.id)?.endAt;
      if (e !== undefined && (end === null || e > end)) end = e;
    }
    return end;
  };
  const finishAt = scoped(mid);
  if (finishAt === null) return null;
  const low = Math.min(finishAt, scoped(run('low').times) ?? finishAt);
  const high = Math.max(finishAt, scoped(run('high').times) ?? finishAt);
  const mine = (c: EstimateCard) => !projectId || c.projectId === projectId;
  return {
    finishAt,
    low,
    high,
    remaining: counted.filter(mine).length,
    perChantier: mid,
    blocked: [...blocked],
    rough: ref.rough,
    resumeAt: resumeAt !== null && ordered.queue.length > 0 ? resumeAt : null,
    corrections: counted.filter((c) => c.column === 'correction').map((c) => c.id),
    quota: midRun.forecast,
  };
}

// ---------------------------------------------------------------------------
// Texte
// ---------------------------------------------------------------------------

const FIVE_MIN = 5 * MIN;

/** Arrondi à 5 minutes (pas de secondes à l'écran). */
export function roundTo5(ms: number): number {
  return Math.round(ms / FIVE_MIN) * FIVE_MIN;
}

const WEEKDAYS = ['dimanche', 'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi'];

const dayStart = (ms: number) => {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
};

/** « 16 h 40 » (heure locale, arrondie à 5 min). */
export function clockText(ms: number): string {
  const d = new Date(roundTo5(ms));
  return `${d.getHours()} h ${String(d.getMinutes()).padStart(2, '0')}`;
}

/** « vers 16 h 40 », « demain vers 9 h 15 », « jeudi vers 9 h 15 » : le jour est ajouté si ce n'est pas aujourd'hui. */
export function formatEstimateAt(ms: number, now: number): string {
  const rounded = roundTo5(ms);
  const days = Math.round((dayStart(rounded) - dayStart(now)) / DAY);
  const time = `vers ${clockText(rounded)}`;
  if (days <= 0) return time;
  if (days === 1) return `demain ${time}`;
  if (days < 7) return `${WEEKDAYS[new Date(rounded).getDay()]} ${time}`;
  const d = new Date(rounded);
  return `le ${d.getDate()}/${String(d.getMonth() + 1).padStart(2, '0')} ${time}`;
}

/** Heure seule avec le jour si besoin, pour une fourchette : « 16 h 10 », « demain 9 h 15 ». */
export function formatBound(ms: number, now: number): string {
  return formatEstimateAt(ms, now).replace(/ vers /, ' ').replace(/^vers /, '');
}

export type EstimateLines = {
  /** « Fin estimée : vers 16 h 40 (dans 2 h 10) · 3 chantiers » */
  main: string;
  /** « entre 16 h 10 et 17 h 30 » */
  range: string;
  /** « estimation grossière, peu d'historique » ou null */
  rough: string | null;
};

export function estimateLines(e: Estimate, now: number): EstimateLines {
  const finish = roundTo5(e.finishAt);
  const wait = formatDuration(Math.max(FIVE_MIN, finish - now));
  const count = `${e.remaining} chantier${e.remaining > 1 ? 's' : ''}`;
  return {
    main: `Fin estimée : ${formatEstimateAt(e.finishAt, now)} (dans ${wait}) · ${count}`,
    range: `entre ${formatBound(e.low, now)} et ${formatBound(e.high, now)}`,
    rough: e.rough ? 'estimation grossière, peu d’historique' : null,
  };
}

/** Ce que le composant retient d'une estimation pour expliquer un changement à la suivante. */
export type EstimateSnapshot = Pick<Estimate, 'finishAt' | 'remaining' | 'resumeAt' | 'corrections'>;

/** Écart à partir duquel on explique le changement. */
export const SHIFT_MIN_MS = 10 * MIN;

/**
 * Pourquoi la fin a bougé de plus de 10 minutes depuis `prev` : « Repoussée de 25 min : une correction a été relancée »,
 * « Avancée de 15 min »… null si le changement est plus petit.
 */
export function explainShift(prev: EstimateSnapshot, next: EstimateSnapshot): string | null {
  const diff = roundTo5(next.finishAt) - roundTo5(prev.finishAt);
  if (Math.abs(diff) <= SHIFT_MIN_MS) return null;
  const span = formatDuration(Math.abs(diff));
  if (diff < 0) return `Avancée de ${span}`;
  if (next.resumeAt !== null && prev.resumeAt === null) {
    return `Repoussée : crédits Claude épuisés jusqu’à ${clockText(next.resumeAt)}`;
  }
  if (next.corrections.some((id) => !prev.corrections.includes(id))) {
    return `Repoussée de ${span} : une correction a été relancée`;
  }
  if (next.remaining > prev.remaining) return `Repoussée de ${span} : un chantier a été ajouté`;
  return `Repoussée de ${span}`;
}
