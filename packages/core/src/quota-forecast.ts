// Projection des limites Claude (5 h et 7 jours) à la fin des chantiers ouverts. Calcul local et pur : aucune IA, aucun
// réseau, aucune base. Il ne lit que des chiffres déjà mesurés : les jauges de chaque compte (quota_readings) et la
// hausse des jauges enregistrée par le moteur dans usage.quota de chaque réponse.
//
// Formule
// - Coût d'un passage de chantier et d'une réponse du Master, en points de pourcentage, sur la fenêtre 5 h et sur la
//   fenêtre 7 j : MÉDIANE des hausses (to − from) lues dans usage.quota des 30 derniers jours. Moins de 3 mesures pour
//   une valeur : valeur par défaut prudente (DEFAULT_COSTS) et `rough = true`.
// - Le Master répond environ deux fois par chantier : le rapport (à la fin des passages) et la fusion (à la fin).
//   Un chantier à relire ou en fusion n'a plus que la réponse de fusion à venir.
// - Simulation dans l'ordre du temps (les passages, puis les réponses du Master, de chaque chantier) : on use le compte
//   en cours ; quand une de ses fenêtres atteint le seuil de bascule (switchThreshold : mêmes règles que le moteur), on
//   passe au premier autre compte qui a de la place (événement « bascule ») ; si aucun n'en a, on ATTEND la remise à zéro
//   la plus proche (événement « attente », 5 h ou 7 j) plus la marge de reprise. Quand une remise à zéro tombe pendant la
//   file, la jauge repart de 0 et la fenêtre suivante dure 5 h (ou 7 j).
// - L'attente est un décalage cumulé : tout ce qui vient après est repoussé d'autant. estimateFinish applique ce
//   décalage aux heures de chaque chantier, de sorte que l'heure de fin ne se calcule qu'à un endroit.
import { CLAUDE_SWITCH_SETTINGS, switchThreshold } from './quotas.ts';
import type { ClaudeSwitchSettings } from './quotas.ts';
import type { ChatUsage, QuotaReading } from './database.ts';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

export const FORECAST_HISTORY_DAYS = 30;
/** En dessous de ce nombre de mesures pour une valeur, on prend la valeur par défaut. */
export const FORECAST_MIN_MEASURES = 3;

export type ForecastWindow = 'five_hour' | 'seven_day';
export type WindowCost = Record<ForecastWindow, number>;

export type ForecastCosts = {
  /** Points de % par passage de chantier. */
  pass: WindowCost;
  /** Points de % par réponse du Master. */
  master: WindowCost;
  /** Mesures qui ont servi (passages, réponses du Master). */
  passSamples: number;
  masterSamples: number;
  /** Au moins une valeur par défaut : estimation grossière. */
  rough: boolean;
};

/**
 * Valeurs par défaut sans mesure, volontairement prudentes (plutôt trop que pas assez) : un passage de chantier coûte
 * 10 points sur 5 h et 3 sur 7 j ; une réponse du Master 2 points sur 5 h et 0,5 sur 7 j.
 */
export const DEFAULT_COSTS = {
  pass: { five_hour: 10, seven_day: 3 },
  master: { five_hour: 2, seven_day: 0.5 },
} as const;

/** Une réponse de l'historique : genre de la conversation et usage enregistré. */
export type CostRow = { kind: string | null; created_at: string; usage: ChatUsage | null };

function median(values: readonly number[]): number {
  const v = [...values].sort((a, b) => a - b);
  const mid = (v.length - 1) / 2;
  return (v[Math.floor(mid)] + v[Math.ceil(mid)]) / 2;
}

/** Coûts médians d'après usage.quota des 30 derniers jours ; les lignes sans mesure de départ et d'arrivée sont ignorées. */
export function costsFrom(rows: readonly CostRow[], now: number): ForecastCosts {
  const windows: ForecastWindow[] = ['five_hour', 'seven_day'];
  const bucket = (kind: 'worker' | 'master') => {
    const per: Record<ForecastWindow, number[]> = { five_hour: [], seven_day: [] };
    for (const r of rows) {
      if (r.kind !== kind) continue;
      const t = Date.parse(r.created_at);
      if (!Number.isFinite(t) || now - t > FORECAST_HISTORY_DAYS * DAY) continue;
      for (const w of windows) {
        const q = r.usage?.quota?.[w];
        if (q && typeof q.from === 'number' && typeof q.to === 'number') per[w].push(Math.max(0, q.to - q.from));
      }
    }
    return per;
  };
  const pick = (per: Record<ForecastWindow, number[]>, fallback: WindowCost) => {
    const cost = { ...fallback };
    let rough = false;
    for (const w of windows) {
      if (per[w].length >= FORECAST_MIN_MEASURES) cost[w] = median(per[w]);
      else rough = true;
    }
    return { cost, rough, samples: Math.max(per.five_hour.length, per.seven_day.length) };
  };
  const pass = pick(bucket('worker'), DEFAULT_COSTS.pass);
  const master = pick(bucket('master'), DEFAULT_COSTS.master);
  return { pass: pass.cost, master: master.cost, passSamples: pass.samples, masterSamples: master.samples, rough: pass.rough || master.rough };
}

// ---------------------------------------------------------------------------
// Jauges
// ---------------------------------------------------------------------------

export type Gauge = { pct: number; resetsAt: number | null };
export type ForecastAccount = { id: string; label: string; five: Gauge | null; week: Gauge | null };

const PERIOD: Record<ForecastWindow, number> = { five_hour: 5 * HOUR, seven_day: 7 * DAY };

function gaugeOf(r: QuotaReading | undefined, window: ForecastWindow, now: number): Gauge | null {
  if (!r) return null;
  let resetsAt = r.resets_at ? Date.parse(r.resets_at) : NaN;
  let pct: number | null = r.status === 'rejected' ? 100 : r.used_pct === null || r.used_pct === undefined ? null : Math.max(0, Math.min(100, Number(r.used_pct)));
  if (Number.isFinite(resetsAt) && resetsAt <= now) {
    // Déjà remise à zéro : la jauge repart de 0 et la fenêtre suivante court de la même durée.
    pct = 0;
    while (resetsAt <= now) resetsAt += PERIOD[window];
  }
  if (pct === null) return null;
  return { pct, resetsAt: Number.isFinite(resetsAt) ? resetsAt : null };
}

/** « claude-2 » → « Claude 2 ». */
export function claudeLabel(profileId: string): string {
  const m = /^claude-(\d+)$/.exec(profileId);
  return m ? `Claude ${m[1]}` : profileId;
}

/** Les jauges actuelles de chaque compte Claude mesuré, dans l'ordre de leur identifiant (claude-1 d'abord). */
export function claudeAccounts(readings: readonly QuotaReading[], now: number): ForecastAccount[] {
  const by = new Map<string, { five?: QuotaReading; week?: QuotaReading }>();
  for (const r of readings) {
    if (r.tool !== 'claude' || (r.window !== 'five_hour' && r.window !== 'seven_day')) continue;
    const e = by.get(r.profile_id) ?? {};
    if (r.window === 'five_hour') e.five = r;
    else e.week = r;
    by.set(r.profile_id, e);
  }
  const out: ForecastAccount[] = [];
  for (const [id, e] of by) {
    const five = gaugeOf(e.five, 'five_hour', now);
    const week = gaugeOf(e.week, 'seven_day', now);
    if (five || week) out.push({ id, label: claudeLabel(id), five, week });
  }
  return out.sort((a, b) => a.id.localeCompare(b.id));
}

// ---------------------------------------------------------------------------
// Simulation
// ---------------------------------------------------------------------------

/** Un chantier tel que l'estimation de fin le place dans le temps (sans attente de quota). */
export type ForecastStep = {
  id: string;
  /** Début des passages, fin des passages (rapport) et fin du chantier (fusion). */
  workStart: number;
  workEnd: number;
  endAt: number;
  /** Passages à faire (peut être fractionné pour un passage en cours). */
  passes: number;
  /** Réponses du Master à venir : 2 (rapport + fusion) ou 1 (fusion seule). */
  masterReplies: 1 | 2;
};

export type ForecastEvent =
  | { type: 'bascule'; at: number; fromLabel: string; toLabel: string }
  | { type: 'attente'; from: number; to: number; window: ForecastWindow };

export type ForecastVerdict = 'ok' | 'bascule' | 'attente' | 'bloque_semaine';

export type ForecastAccountResult = {
  id: string;
  label: string;
  five: { from: number; to: number } | null;
  week: { from: number; to: number } | null;
};

export type QuotaForecast = {
  verdict: ForecastVerdict;
  accounts: ForecastAccountResult[];
  events: ForecastEvent[];
  /** Total des attentes : ce dont la fin est repoussée. */
  delayMs: number;
  /** Décalage cumulé (ms) à appliquer au début et à la fin de chaque chantier. */
  shifts: Map<string, { before: number; after: number }>;
  rough: boolean;
};

export type ForecastInput = {
  steps: readonly ForecastStep[];
  accounts: readonly ForecastAccount[];
  costs: ForecastCosts;
  now: number;
  settings?: ClaudeSwitchSettings;
};

type Live = { id: string; label: string; five: Gauge | null; week: Gauge | null };
type Ev = { stepId: string; at: number; cost: WindowCost; order: number };

const copyGauge = (g: Gauge | null): Gauge | null => (g ? { ...g } : null);

function roll(g: Gauge | null, window: ForecastWindow, t: number) {
  if (!g || g.resetsAt === null) return;
  while (g.resetsAt <= t) {
    g.pct = 0;
    g.resetsAt += PERIOD[window];
  }
}

/** Simule la file ; null si aucun compte n'est mesuré (rien à projeter). */
export function forecastQuota(input: ForecastInput): QuotaForecast | null {
  const { now, costs } = input;
  const settings = input.settings ?? CLAUDE_SWITCH_SETTINGS;
  if (input.accounts.length === 0 || input.steps.length === 0) return null;
  const live: Live[] = input.accounts.map((a) => ({ id: a.id, label: a.label, five: copyGauge(a.five), week: copyGauge(a.week) }));
  const rollAll = (t: number) => {
    for (const a of live) {
      roll(a.five, 'five_hour', t);
      roll(a.week, 'seven_day', t);
    }
  };
  rollAll(now);
  const start = live.map((a) => ({ five: a.five?.pct ?? null, week: a.week?.pct ?? null }));

  // Les événements de chaque chantier : passages (un par passage entier), puis réponses du Master.
  const events: Ev[] = [];
  let order = 0;
  for (const s of input.steps) {
    const chunks = s.passes > 0 ? Math.ceil(s.passes - 1e-9) : 0;
    for (let k = 0; k < chunks; k++) {
      const part = Math.min(1, s.passes - k);
      const at = s.workStart + ((s.workEnd - s.workStart) * k) / chunks;
      events.push({ stepId: s.id, at, order: order++, cost: { five_hour: part * costs.pass.five_hour, seven_day: part * costs.pass.seven_day } });
    }
    for (let k = 0; k < s.masterReplies; k++) {
      const last = k === s.masterReplies - 1;
      events.push({ stepId: s.id, at: last ? s.endAt : s.workEnd, order: order++, cost: costs.master });
    }
  }
  events.sort((a, b) => a.at - b.at || a.order - b.order);

  const out: ForecastEvent[] = [];
  const shifts = new Map<string, { before: number; after: number }>();
  let shift = 0;
  let current = 0;
  let clock = now;
  let unknownReset = false;

  const overFive = (a: Live) => a.five !== null && a.five.pct >= (switchThreshold('five_hour', null, settings) ?? 101);
  const overWeek = (a: Live, t: number) =>
    a.week !== null && a.week.pct >= (switchThreshold('seven_day', a.week.resetsAt === null ? null : a.week.resetsAt - t, settings) ?? 101);
  const full = (a: Live, t: number) => overFive(a) || overWeek(a, t);

  /** Prépare le compte à utiliser à l'instant t ; renvoie le décalage ajouté par une attente. */
  const ensure = (t: number): number => {
    rollAll(t);
    if (!full(live[current], t)) return 0;
    const free = live.findIndex((a, i) => i !== current && !full(a, t));
    if (free >= 0) {
      out.push({ type: 'bascule', at: t, fromLabel: live[current].label, toLabel: live[free].label });
      current = free;
      return 0;
    }
    // Aucun compte n'a de place : le premier à se libérer, une fois toutes ses fenêtres pleines remises à zéro.
    let found: { i: number; at: number; window: ForecastWindow } | null = null;
    for (let i = 0; i < live.length; i++) {
      const a = live[i];
      const parts: { at: number | null; window: ForecastWindow }[] = [];
      if (overFive(a)) parts.push({ at: a.five?.resetsAt ?? null, window: 'five_hour' });
      if (overWeek(a, t)) parts.push({ at: a.week?.resetsAt ?? null, window: 'seven_day' });
      if (parts.length === 0 || parts.some((p) => p.at === null)) continue;
      const at = Math.max(...parts.map((p) => p.at as number));
      const window: ForecastWindow = parts.some((p) => p.window === 'seven_day') ? 'seven_day' : 'five_hour';
      if (found === null || at < found.at) found = { i, at, window };
    }
    if (found === null) {
      unknownReset = true; // pleins sans heure de remise à zéro connue : on ne peut pas dater l'attente
      return 0;
    }
    const until = found.at + settings.resumeMarginMinutes * MIN;
    out.push({ type: 'attente', from: t, to: until, window: found.window });
    current = found.i;
    rollAll(until);
    return until - t;
  };

  for (const ev of events) {
    const t = Math.max(clock, ev.at + shift);
    const added = ensure(t);
    clock = t + added;
    const prev = shifts.get(ev.stepId);
    shift += added;
    const acc = live[current];
    if (acc.five) acc.five.pct = Math.min(100, acc.five.pct + ev.cost.five_hour);
    if (acc.week) acc.week.pct = Math.min(100, acc.week.pct + ev.cost.seven_day);
    shifts.set(ev.stepId, { before: prev ? prev.before : shift, after: shift });
  }
  const last = input.steps.reduce((m, s) => Math.max(m, s.endAt), now);
  rollAll(Math.max(clock, last + shift));

  const hasWeekWait = out.some((e) => e.type === 'attente' && e.window === 'seven_day');
  const hasWait = out.some((e) => e.type === 'attente');
  const verdict: ForecastVerdict = hasWeekWait ? 'bloque_semaine' : hasWait ? 'attente' : out.length > 0 ? 'bascule' : 'ok';
  const missing = input.accounts.some((a) => a.five === null || a.week === null);
  return {
    verdict,
    accounts: live.map((a, i) => ({
      id: a.id,
      label: a.label,
      five: a.five && start[i].five !== null ? { from: start[i].five as number, to: a.five.pct } : null,
      week: a.week && start[i].week !== null ? { from: start[i].week as number, to: a.week.pct } : null,
    })),
    events: out,
    delayMs: out.reduce((n, e) => (e.type === 'attente' ? n + (e.to - e.from) : n), 0),
    shifts,
    rough: costs.rough || missing || unknownReset,
  };
}
