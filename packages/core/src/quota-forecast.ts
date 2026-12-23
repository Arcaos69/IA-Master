// Projection des limites Claude (5 h et 7 jours) à la fin des chantiers ouverts. Calcul local et pur : aucune IA, aucun
// réseau, aucune base. Il ne lit que des chiffres déjà mesurés : les jauges de chaque compte (quota_readings) et, dans
// usage de chaque réponse, la hausse des jauges (usage.quota) et la taille de la réponse (usage.cost_usd).
//
// Formule
// - Les jauges sont souvent des entiers : la hausse d'une seule réponse est très arrondie. On calcule donc, par compte,
//   un RAPPORT « points de % par dollar de cost_usd » = somme des hausses / somme des cost_usd, puis le coût d'un passage
//   = rapport × cost_usd médian d'un passage (par modèle quand on a assez de mesures). cost_usd sert seulement de mesure
//   de taille, pas de facture.
// - Réponses simultanées sur le même compte : leurs hausses mesurent la même chose. Elles forment un groupe, dont la
//   hausse (plus haute fin − plus bas départ) est comptée UNE fois pour la somme de leurs cost_usd.
// - Sans cost_usd : médiane des hausses des réponses seules sur leur compte. Moins de 3 mesures : valeur par défaut
//   prudente (DEFAULT_COSTS) et `rough = true`.
// - Le Master répond environ deux fois par chantier : le rapport (à la fin des passages) et la fusion (à la fin).
// - Simulation dans l'ordre du temps : le passage en cours use le compte qui travaille ; avant chaque autre réponse, le
//   compte est choisi par decideClaudeAccount (la règle du moteur, focus compris). Quand aucun compte n'a de place, on
//   ATTEND la remise à zéro (événement « attente »). Une remise à zéro pendant la file remet la jauge à 0.
// - L'attente est un décalage cumulé : estimateFinish l'applique aux heures de chaque chantier.
import { modelLabel } from './agents.ts';
import {
  type ClaudeUrgence,
  effectiveSwitchSettings, CLAUDE_SWITCH_SETTINGS, decideClaudeAccount, switchThreshold } from './quotas.ts';
import type { ClaudeFocus, ClaudeSwitchSettings } from './quotas.ts';
import type { ChatUsage, QuotaReading } from './database.ts';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

export const FORECAST_HISTORY_DAYS = 30;
/** En dessous de ce nombre de mesures pour une valeur, on prend la valeur par défaut. */
export const FORECAST_MIN_MEASURES = 3;

export type ForecastWindow = 'five_hour' | 'seven_day';
export type WindowCost = Record<ForecastWindow, number>;
type Kind = 'worker' | 'master';
const WINDOWS: readonly ForecastWindow[] = ['five_hour', 'seven_day'];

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
  /** Points de % par dollar de cost_usd, par compte (« * » : tous les comptes). */
  ratios?: Record<string, Partial<WindowCost>>;
  /** cost_usd médian d'une réponse, par genre puis par modèle (« * » : tous les modèles). */
  usd?: Partial<Record<Kind, Record<string, number>>>;
  /** cost_usd d'un passage aux quantiles 10 % et 90 % (sert au rejeu). */
  passUsdRange?: { low: number; high: number };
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
export type CostRow = {
  kind: string | null;
  created_at: string;
  updated_at?: string | null;
  profile_id?: string | null;
  model?: string | null;
  usage: ChatUsage | null;
};

function quantileOf(values: readonly number[], q: number): number {
  const v = [...values].sort((a, b) => a - b);
  const pos = (v.length - 1) * q;
  return v[Math.floor(pos)] + (v[Math.ceil(pos)] - v[Math.floor(pos)]) * (pos - Math.floor(pos));
}

type Answer = { row: CostRow; account: string; start: number; end: number; usd: number | null };

/** Les réponses d'un même compte qui se chevauchent dans le temps, réunies en groupes. */
function groupsOf(answers: readonly Answer[]): Answer[][] {
  const out: Answer[][] = [];
  let group: Answer[] = [];
  let until = -Infinity;
  let account = '';
  for (const a of [...answers].sort((x, y) => x.account.localeCompare(y.account) || x.start - y.start || x.end - y.end)) {
    if (group.length > 0 && a.account === account && a.start < until) {
      group.push(a);
      until = Math.max(until, a.end);
    } else {
      group = [a];
      out.push(group);
      account = a.account;
      until = a.end;
    }
  }
  return out;
}

const measured = (a: Answer, w: ForecastWindow): { from: number; to: number } | null => {
  const q = a.row.usage?.quota?.[w];
  return q && typeof q.from === 'number' && typeof q.to === 'number' ? { from: q.from, to: q.to } : null;
};

/** Coûts d'après les réponses des 30 derniers jours (tous genres : les discussions libres usent aussi les comptes). */
export function costsFrom(rows: readonly CostRow[], now: number): ForecastCosts {
  const answers: Answer[] = [];
  for (const row of rows) {
    const start = Date.parse(row.created_at);
    if (!Number.isFinite(start) || now - start > FORECAST_HISTORY_DAYS * DAY || !row.usage) continue;
    const end = row.updated_at ? Date.parse(row.updated_at) : NaN;
    const usd = row.usage.cost_usd;
    answers.push({
      row,
      account: row.usage.quota?.profile_id ?? row.profile_id ?? '',
      start,
      end: Number.isFinite(end) && end > start ? end : start,
      usd: typeof usd === 'number' && usd > 0 ? usd : null,
    });
  }

  const sums = new Map<string, { rise: number; usd: number; n: number }>();
  const solo: Record<Kind, Record<ForecastWindow, number[]>> = { worker: { five_hour: [], seven_day: [] }, master: { five_hour: [], seven_day: [] } };
  for (const group of groupsOf(answers)) {
    for (const w of WINDOWS) {
      const qs = group.flatMap((a) => measured(a, w) ?? []);
      if (qs.length === 0) continue;
      const rise = Math.max(...qs.map((q) => q.to)) - Math.min(...qs.map((q) => q.from));
      const kind = group[0].row.kind;
      // Une hausse partagée ne dit pas ce que chacune a coûté : la médiane ne prend que les réponses seules.
      if (group.length === 1 && (kind === 'worker' || kind === 'master')) solo[kind][w].push(Math.max(0, rise));
      if (rise < 0 || group.some((a) => a.usd === null)) continue;
      const usd = group.reduce((n, a) => n + (a.usd as number), 0);
      for (const account of [group[0].account, '*']) {
        const key = `${account}|${w}`;
        const s = sums.get(key) ?? { rise: 0, usd: 0, n: 0 };
        sums.set(key, { rise: s.rise + rise, usd: s.usd + usd, n: s.n + 1 });
      }
    }
  }
  const ratios: Record<string, Partial<WindowCost>> = {};
  for (const [key, s] of sums) {
    if (s.n < FORECAST_MIN_MEASURES) continue;
    const [account, w] = key.split('|') as [string, ForecastWindow];
    (ratios[account] ??= {})[w] = s.rise / s.usd;
  }

  const usd: ForecastCosts['usd'] = {};
  let passUsdRange: ForecastCosts['passUsdRange'];
  const usdCount: Record<Kind, number> = { worker: 0, master: 0 };
  for (const kind of ['worker', 'master'] as const) {
    const byModel = new Map<string, number[]>();
    for (const a of answers) {
      if (a.row.kind !== kind || a.usd === null) continue;
      for (const model of ['*', modelLabel(a.row.model ?? null) || '']) {
        if (!model) continue;
        byModel.set(model, [...(byModel.get(model) ?? []), a.usd]);
      }
    }
    const all = byModel.get('*') ?? [];
    usdCount[kind] = all.length;
    if (all.length < FORECAST_MIN_MEASURES) continue;
    if (kind === 'worker') passUsdRange = { low: quantileOf(all, 0.1), high: quantileOf(all, 0.9) };
    usd[kind] = {};
    for (const [model, list] of byModel) if (list.length >= FORECAST_MIN_MEASURES) usd[kind]![model] = quantileOf(list, 0.5);
  }

  let rough = false;
  const pick = (kind: Kind): { cost: WindowCost; samples: number } => {
    const cost: WindowCost = { ...DEFAULT_COSTS[kind === 'worker' ? 'pass' : 'master'] };
    let samples = 0;
    for (const w of WINDOWS) {
      const ratio = ratios['*']?.[w];
      const size = usd[kind]?.['*'];
      if (ratio !== undefined && size !== undefined) {
        cost[w] = ratio * size;
        samples = Math.max(samples, usdCount[kind]);
      } else if (solo[kind][w].length >= FORECAST_MIN_MEASURES) {
        cost[w] = quantileOf(solo[kind][w], 0.5);
        samples = Math.max(samples, solo[kind][w].length);
      } else rough = true;
    }
    return { cost, samples };
  };
  const pass = pick('worker');
  const master = pick('master');
  return { pass: pass.cost, master: master.cost, passSamples: pass.samples, masterSamples: master.samples, rough, ratios, usd, passUsdRange };
}

/** Points de % d'une réponse de ce genre, sur ce compte, avec ce modèle. */
export function costFor(costs: ForecastCosts, kind: Kind, account: string, model: string | null): WindowCost {
  const base = kind === 'worker' ? costs.pass : costs.master;
  const size = costs.usd?.[kind]?.[model ?? '*'] ?? costs.usd?.[kind]?.['*'];
  const of = (w: ForecastWindow) => {
    const ratio = costs.ratios?.[account]?.[w] ?? costs.ratios?.['*']?.[w];
    return size !== undefined && ratio !== undefined ? size * ratio : base[w];
  };
  return { five_hour: of('five_hour'), seven_day: of('seven_day') };
}

/**
 * Rejoue le coût en points 5 h de chaque passage mesuré seul, avec SEULEMENT les réponses terminées avant son départ.
 * La fourchette va des passages petits (10 %) aux gros (90 %), à un point près (les jauges sont arrondies).
 */
export function replayPoints(rows: readonly CostRow[]): { cases: number; medianError: number | null; coverage: number | null } {
  const answers = rows.map((row) => ({ row, start: Date.parse(row.created_at), end: Date.parse(row.updated_at ?? row.created_at) }));
  const errors: number[] = [];
  let inside = 0;
  for (const target of answers) {
    const q = target.row.usage?.quota;
    if (target.row.kind !== 'worker' || typeof q?.five_hour?.from !== 'number' || typeof q.five_hour.to !== 'number') continue;
    const account = q.profile_id ?? target.row.profile_id ?? '';
    const shared = answers.some(
      (o) => o !== target && (o.row.usage?.quota?.profile_id ?? o.row.profile_id ?? '') === account && o.start < target.end && target.start < o.end,
    );
    if (shared) continue;
    const before = answers.filter((o) => o.end <= target.start).map((o) => o.row);
    const costs = costsFrom(before, target.start);
    if (costs.passSamples < FORECAST_MIN_MEASURES) continue;
    const predicted = costFor(costs, 'worker', account, modelLabel(target.row.model ?? null) || null).five_hour;
    const actual = Math.max(0, q.five_hour.to - q.five_hour.from);
    errors.push(Math.abs(predicted - actual));
    const ratio = costs.ratios?.[account]?.five_hour ?? costs.ratios?.['*']?.five_hour;
    const range = ratio !== undefined && costs.passUsdRange ? [ratio * costs.passUsdRange.low, ratio * costs.passUsdRange.high] : [predicted, predicted];
    if (actual >= range[0] - 1 && actual <= range[1] + 1) inside += 1;
  }
  return {
    cases: errors.length,
    medianError: errors.length > 0 ? quantileOf(errors, 0.5) : null,
    coverage: errors.length > 0 ? inside / errors.length : null,
  };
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
  /** Passage en cours : la part de ce passage qui reste à consommer (comprise dans `passes`, et faite en premier). */
  currentPart?: number;
  /** Réponses du Master à venir : 2 (rapport + fusion) ou 1 (fusion seule). */
  masterReplies: 1 | 2;
  /** Compte qui fait le passage en cours, s'il y en a un. */
  profileId?: string | null;
  model?: string | null;
};

export type ForecastEvent =
  | { type: 'bascule'; at: number; fromLabel: string; toLabel: string }
  | { type: 'attente'; from: number; to: number; window: ForecastWindow };

export type ForecastVerdict = 'ok' | 'bascule' | 'attente' | 'bloque_semaine';

export type ForecastGauge = {
  from: number;
  /** Jauge à la fin (après les éventuelles remises à zéro). */
  to: number;
  /** Consommation prévue d'ici la fin, en points. */
  added: number;
  /** Première remise à zéro avant la fin, sinon null. */
  resetAt: number | null;
};

export type ForecastAccountResult = {
  id: string;
  label: string;
  five: ForecastGauge | null;
  week: ForecastGauge | null;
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
  focus?: ClaudeFocus | null;
  /** Mode Urgence : les seuils sont à 100 % tant qu'il dure, puis normaux (évalué à chaque instant simulé). */
  urgence?: ClaudeUrgence | null;
};

type Live = ForecastAccount & { added: Record<ForecastWindow, number> };
type Ev = { stepId: string; at: number; kind: Kind; part: number; model: string | null; profileId: string | null; order: number };

const copyGauge = (g: Gauge | null): Gauge | null => (g ? { ...g } : null);
const gaugeIn = (a: Live, w: ForecastWindow) => (w === 'five_hour' ? a.five : a.week);

function roll(g: Gauge | null, window: ForecastWindow, t: number) {
  if (!g || g.resetsAt === null) return;
  while (g.resetsAt <= t) {
    g.pct = 0;
    g.resetsAt += PERIOD[window];
  }
}

/** Les jauges simulées sous la forme que lit la règle du moteur. */
function readingsOf(live: readonly Live[], t: number): QuotaReading[] {
  return live.flatMap((a) =>
    WINDOWS.flatMap((window) => {
      const g = gaugeIn(a, window);
      if (!g) return [];
      const reading = {
        tool: 'claude',
        profile_id: a.id,
        window,
        status: null,
        used_pct: g.pct,
        resets_at: g.resetsAt === null ? null : new Date(g.resetsAt).toISOString(),
        measured_at: new Date(t).toISOString(),
      };
      return [reading as unknown as QuotaReading];
    }),
  );
}

/** Simule la file ; null si aucun compte n'est mesuré (rien à projeter). */
export function forecastQuota(input: ForecastInput): QuotaForecast | null {
  const { now, costs } = input;
  const base = input.settings ?? CLAUDE_SWITCH_SETTINGS;
  const settingsAt = (t: number) => effectiveSwitchSettings(input.urgence, t, base);
  if (input.accounts.length === 0 || input.steps.length === 0) return null;
  const live: Live[] = input.accounts.map((a) => ({ ...a, five: copyGauge(a.five), week: copyGauge(a.week), added: { five_hour: 0, seven_day: 0 } }));
  const rollAll = (t: number) => {
    for (const a of live) {
      roll(a.five, 'five_hour', t);
      roll(a.week, 'seven_day', t);
    }
  };
  rollAll(now);
  const start = live.map((a) => ({ five: a.five ? { ...a.five } : null, week: a.week ? { ...a.week } : null }));

  // Les événements de chaque chantier : passages (un par passage entier), puis réponses du Master.
  const events: Ev[] = [];
  let order = 0;
  for (const s of input.steps) {
    // Le reste du passage en cours d'abord (s'il y en a un), puis les passages entiers, puis la fraction attendue.
    const parts: number[] = s.currentPart !== undefined ? [s.currentPart] : [];
    for (let left = s.passes - (s.currentPart ?? 0); left > 1e-9; left -= 1) parts.push(Math.min(1, left));
    parts.forEach((part, k) => {
      const at = s.workStart + ((s.workEnd - s.workStart) * k) / parts.length;
      events.push({ stepId: s.id, at, kind: 'worker', part, model: s.model ?? null, profileId: k === 0 ? (s.profileId ?? null) : null, order: order++ });
    });
    for (let k = 0; k < s.masterReplies; k++) {
      const last = k === s.masterReplies - 1;
      events.push({ stepId: s.id, at: last ? s.endAt : s.workEnd, kind: 'master', part: 1, model: null, profileId: null, order: order++ });
    }
  }
  events.sort((a, b) => a.at - b.at || a.order - b.order);

  const out: ForecastEvent[] = [];
  const shifts = new Map<string, { before: number; after: number }>();
  let shift = 0;
  const ids = live.map((a) => a.id);
  const working = input.steps.find((s) => s.profileId && ids.includes(s.profileId))?.profileId;
  let current = working ?? ids[0];
  const account = () => live.find((a) => a.id === current)!;
  let clock = now;
  let unknownReset = false;

  const over = (a: Live, w: ForecastWindow, t: number) => {
    const g = gaugeIn(a, w);
    return g !== null && g.pct >= (switchThreshold(w, g.resetsAt === null ? null : g.resetsAt - t, settingsAt(t)) ?? 101);
  };

  /** Prépare le compte à utiliser à l'instant t ; renvoie le décalage ajouté par une attente. */
  const ensure = (t: number): number => {
    rollAll(t);
    const decision = decideClaudeAccount(readingsOf(live, t), ids, current, t, settingsAt(t), input.focus);
    if (decision.action === 'continuer') {
      // Plein sans heure de remise à zéro connue : on ne peut pas dater l'attente.
      if (WINDOWS.some((w) => over(account(), w, t))) unknownReset = true;
      return 0;
    }
    if (decision.action === 'basculer') {
      const from = account().label;
      current = decision.vers;
      out.push({ type: 'bascule', at: t, fromLabel: from, toLabel: account().label });
      return 0;
    }
    current = decision.compte;
    const until = Math.max(t, decision.a.getTime());
    const window: ForecastWindow = over(account(), 'seven_day', t) ? 'seven_day' : 'five_hour';
    out.push({ type: 'attente', from: t, to: until, window });
    rollAll(until);
    return until - t;
  };

  for (const ev of events) {
    const t = Math.max(clock, ev.at + shift);
    // Le passage en cours tourne déjà sur son compte : aucune décision à prendre pour lui.
    const running = ev.profileId !== null && ids.includes(ev.profileId);
    let added = 0;
    if (running) {
      rollAll(t);
      current = ev.profileId!;
    } else added = ensure(t);
    clock = t + added;
    const prev = shifts.get(ev.stepId);
    shift += added;
    const acc = account();
    const cost = costFor(costs, ev.kind, acc.id, ev.model);
    for (const w of WINDOWS) {
      const g = gaugeIn(acc, w);
      if (!g) continue;
      const points = ev.part * cost[w];
      acc.added[w] += points;
      g.pct = Math.min(100, g.pct + points);
    }
    shifts.set(ev.stepId, { before: prev ? prev.before : shift, after: shift });
  }
  const last = input.steps.reduce((m, s) => Math.max(m, s.endAt), now);
  const end = Math.max(clock, last + shift);
  rollAll(end);

  const hasWeekWait = out.some((e) => e.type === 'attente' && e.window === 'seven_day');
  const hasWait = out.some((e) => e.type === 'attente');
  const verdict: ForecastVerdict = hasWeekWait ? 'bloque_semaine' : hasWait ? 'attente' : out.length > 0 ? 'bascule' : 'ok';
  const missing = input.accounts.some((a) => a.five === null || a.week === null);
  const result = (a: Live, from: Gauge | null, w: ForecastWindow): ForecastGauge | null => {
    const g = gaugeIn(a, w);
    if (!g || !from) return null;
    return { from: from.pct, to: g.pct, added: a.added[w], resetAt: from.resetsAt !== null && from.resetsAt <= end ? from.resetsAt : null };
  };
  return {
    verdict,
    accounts: live.map((a, i) => ({
      id: a.id,
      label: a.label,
      five: result(a, start[i].five, 'five_hour'),
      week: result(a, start[i].week, 'seven_day'),
    })),
    events: out,
    delayMs: out.reduce((n, e) => (e.type === 'attente' ? n + (e.to - e.from) : n), 0),
    shifts,
    rough: costs.rough || missing || unknownReset,
  };
}
