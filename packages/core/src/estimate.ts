// Heure de fin estimée des chantiers ouverts (écran « Agents »). Calcul local et pur : aucune IA, aucun réseau, aucune
// base. Il part des cartes déjà chargées, de l'historique des chantiers fusionnés (30 jours) et des mesures de quotas.
//
// Formule
// - Trois durées sont séparées : le travail de Claude Code (un « passage »), la relecture et les tests jusqu'à la fusion
//   (« fin »), et l'attente d'une décision humaine ou d'une limite. L'attente n'entre pas dans la durée habituelle.
// - Passage : `usage.duration_ms` (donnée par l'outil) s'il est valide, sinon updated_at − created_at. Après une bascule
//   en cours de réponse (« Limite atteinte sur… »), la valeur de l'outil ne couvre que le dernier compte : on garde la
//   plus grande des deux. Un morceau coupé (pause, limite avec reprise programmée) s'ajoute au passage suivant.
// - Fin : de la fin du dernier passage à la fusion, gardée seulement si elle dure au plus TAIL_MAX_MS (au-delà, c'est
//   une attente : nuit, PR à fusionner à la main…). Passages et fins très au-dessus des autres (plus de 3 écarts
//   interquartiles au-dessus du quartile 75 %) sont écartés.
// - Référence : médiane PONDÉRÉE des 30 derniers jours (poids divisé par 2 tous les 10 jours, × 3 même projet,
//   × 2 même modèle). La fourchette prend les quantiles 10 % et 90 %. Moins de 3 mesures : valeur par défaut
//   (DEFAULT_REFERENCE) et `rough = true`.
// - En cours : durée restante tirée des anciens passages plus longs que le temps déjà écoulé. S'il y en a moins de 3,
//   la durée totale prévue avance par paliers (× 1,25) : l'heure de fin ne recule pas à chaque minute.
// - Corrections : nombre de passages en plus observé chez les chantiers arrivés au moins à la tentative actuelle.
// - Le moteur fait `slots` chantiers à la fois : seul un passage occupe une place. Les passages s'enchaînent dans
//   l'ordre de passage (queueOrder).
// - En échec (et ce qui en dépend) : `blocked`. En attente d'Antoine (pause, relecture signalée ou qui dure) et ce qui
//   en dépend : `waiting`. Aucun des deux n'a d'heure de fin.
// - Crédits : si tous les comptes Claude mesurés sont à 100 % sur 5 h, aucun passage ne démarre avant la remise à zéro
//   la plus proche (`resumeAt`).
import { dependencyStatus, finishedDate } from './chantiers.ts';
import type { RunState } from './chantiers.ts';
import type { Chat, ChatMessage, QuotaReading, Task } from './database.ts';
import type { AgentCard } from './agents.ts';
import { modelLabel, queueOrder } from './agents.ts';
import { claudeAccounts, forecastQuota } from './quota-forecast.ts';
import type { ForecastCosts, ForecastStep, QuotaForecast } from './quota-forecast.ts';
import { formatDuration, viewQuota } from './quotas.ts';
import type { ClaudeFocus, ClaudeUrgence } from './quotas.ts';

const MIN = 60_000;
const DAY = 24 * 60 * MIN;

/** Fenêtre de l'historique lu pour la référence. */
export const ESTIMATE_HISTORY_DAYS = 30;
/** En dessous de ce nombre de mesures, on prend la valeur par défaut. */
export const MIN_MEASURES = 3;
/** Au-delà, le temps entre le dernier passage et la fusion est une attente, pas de la relecture. */
export const TAIL_MAX_MS = 60 * MIN;
/** Une durée de passage plus longue n'est pas crédible. */
export const PASS_MAX_MS = 12 * 60 * MIN;
const HALF_LIFE_DAYS = 10;
const SAME_PROJECT_WEIGHT = 3;
const SAME_MODEL_WEIGHT = 2;
const LOW_Q = 0.1;
const HIGH_Q = 0.9;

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
  /** Relecture + fusion ; null si inconnue ou si c'était une attente. */
  tailMs: number | null;
  /** Départ du premier passage (sert au rejeu). */
  startedAt?: string;
  /** Modèle du dernier passage, au même format que la carte (modelLabel). */
  model?: string | null;
};

export type EstimateCard = Pick<AgentCard, 'id' | 'projectId' | 'state' | 'attempt' | 'elapsedMs' | 'queuedAt' | 'dependsOn' | 'column'> &
  Partial<Pick<AgentCard, 'attention' | 'paused' | 'model' | 'workingProfileId' | 'renfort'>>;

/** Modèle à estimer : Opus si le renfort est demandé et que le chantier tourne d'ordinaire avec Claude Sonnet. */
const estimateModel = (c: EstimateCard): string | null => (c.renfort && (!c.model || c.model === 'Sonnet') ? 'Opus' : c.model || null);

export type Reference = {
  pass: Spread;
  attempts: Spread;
  tail: Spread;
  /** Valeurs par défaut utilisées pour au moins une des trois : estimation grossière. */
  rough: boolean;
  /** Chantiers fusionnés qui ont servi. */
  samples: number;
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
  /** Chantiers non comptés : ils attendent une décision d'Antoine (ou un chantier qui l'attend). */
  waiting: string[];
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

type Weighted = { v: number; w: number };

/** Quantile pondéré ; à poids égaux, l'interpolation linéaire habituelle. Liste non vide. */
export function weightedQuantile(values: readonly Weighted[], q: number): number {
  const sorted = [...values].sort((a, b) => a.v - b.v);
  const total = sorted.reduce((n, x) => n + x.w, 0);
  let before = 0;
  let prev = { pos: 0, v: sorted[0].v };
  for (const x of sorted) {
    const around = total - x.w;
    const pos = around > 0 ? before / around : 0;
    if (pos >= q) return pos === prev.pos ? x.v : prev.v + ((x.v - prev.v) * (q - prev.pos)) / (pos - prev.pos);
    prev = { pos, v: x.v };
    before += x.w;
  }
  return prev.v;
}

/** Quantile (0 à 1) par interpolation linéaire ; liste non vide. */
export function quantile(values: readonly number[], q: number): number {
  return weightedQuantile(
    values.map((v) => ({ v, w: 1 })),
    q,
  );
}

/** Écarte les valeurs très au-dessus des autres (au-delà de Q3 + 3 écarts interquartiles), à partir de 5 mesures. */
function withoutOutliers(values: Weighted[]): Weighted[] {
  if (values.length < 5) return values;
  const raw = values.map((x) => x.v);
  const q1 = quantile(raw, 0.25);
  const q3 = quantile(raw, 0.75);
  const fence = q3 + 3 * Math.max(q3 - q1, MIN);
  return values.filter((x) => x.v <= fence);
}

const at = (iso: string | null | undefined): number | null => {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(t) ? t : null;
};

// ---------------------------------------------------------------------------
// Historique
// ---------------------------------------------------------------------------

/** Ce qu'il faut pour mesurer les passages : sans les textes, chantiers archivés compris. */
export type HistoryInput = {
  tasks: readonly Pick<Task, 'id' | 'project_id' | 'attempt' | 'run_state' | 'finished_at' | 'updated_at'>[];
  chats: readonly Pick<Chat, 'id' | 'kind' | 'task_id'>[];
  messages: readonly (Pick<ChatMessage, 'chat_id' | 'role' | 'status' | 'usage' | 'notice' | 'model' | 'created_at' | 'updated_at'> &
    Partial<Pick<ChatMessage, 'profile_id'>>)[];
};

type Pass = { start: number; end: number; ms: number; model: string | null };

/** Les passages d'une discussion de travail, dans l'ordre ; les morceaux coupés sont réunis au passage suivant. */
function passesOf(messages: HistoryInput['messages']): Pass[] {
  const out: Pass[] = [];
  let carried = 0;
  let carriedStart: number | null = null;
  for (const m of [...messages].sort((a, b) => (a.created_at ?? '').localeCompare(b.created_at ?? ''))) {
    if (m.role !== 'assistant') continue;
    const start = at(m.created_at);
    const end = at(m.updated_at);
    if (start === null || end === null || end < start) continue;
    const given = m.usage?.duration_ms;
    const tool = typeof given === 'number' && given > 0 && given <= PASS_MAX_MS ? given : null;
    const dates = end - start <= PASS_MAX_MS ? end - start : null;
    // Pause, ou limite atteinte avec reprise programmée : la réponse n'a pas de consommation.
    const cut = m.status === 'cancelled' || (m.status === 'done' && !m.usage && Boolean(m.notice));
    const switched = Boolean(m.notice?.startsWith('Limite atteinte sur'));
    const ms = switched ? Math.max(tool ?? 0, dates ?? 0) : (tool ?? dates ?? 0);
    if (cut) {
      carried += ms;
      carriedStart ??= start;
      continue;
    }
    if (m.status !== 'done') continue;
    out.push({ start: carriedStart ?? start, end, ms: ms + carried, model: modelLabel(m.model) || null });
    carried = 0;
    carriedStart = null;
  }
  return out;
}

/** Les chantiers fusionnés des 30 derniers jours : durée de chaque passage, et relecture + fusion sans les attentes. */
export function historySamples(input: HistoryInput, now: number): HistorySample[] {
  const workerChat = new Map<string, string>();
  for (const c of input.chats) if (c.kind === 'worker' && c.task_id) workerChat.set(c.id, c.task_id);
  const byTask = new Map<string, HistoryInput['messages'][number][]>();
  for (const m of input.messages) {
    const taskId = workerChat.get(m.chat_id);
    if (!taskId) continue;
    const list = byTask.get(taskId);
    if (list) list.push(m);
    else byTask.set(taskId, [m]);
  }
  const out: HistorySample[] = [];
  for (const t of input.tasks) {
    if (t.run_state !== 'merged') continue;
    const finished = at(finishedDate(t));
    if (finished === null || now - finished > ESTIMATE_HISTORY_DAYS * DAY) continue;
    const list = passesOf(byTask.get(t.id) ?? []);
    const last = list.at(-1);
    const tail = last ? Math.max(0, finished - last.end) : null;
    out.push({
      id: t.id,
      projectId: t.project_id,
      finishedAt: new Date(finished).toISOString(),
      attempts: Math.max(1, t.attempt || 0),
      passMs: list.map((p) => p.ms).filter((ms) => ms >= MIN),
      tailMs: tail !== null && tail <= TAIL_MAX_MS ? tail : null,
      startedAt: list.length > 0 ? new Date(list[0].start).toISOString() : undefined,
      model: last?.model ?? null,
    });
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

// ---------------------------------------------------------------------------
// Référence
// ---------------------------------------------------------------------------

/** Les mesures des 30 derniers jours, pondérées pour un chantier donné (projet et modèle). */
type Pool = { pass: Weighted[]; tail: Weighted[]; attempts: Weighted[] };

function poolFrom(history: readonly HistorySample[], now: number, projectId: string | null, model: string | null): Pool {
  const pass: Weighted[] = [];
  const tail: Weighted[] = [];
  const attempts: Weighted[] = [];
  for (const s of history) {
    const t = at(s.finishedAt);
    if (t === null || now - t > ESTIMATE_HISTORY_DAYS * DAY) continue;
    const w =
      0.5 ** (Math.max(0, now - t) / (HALF_LIFE_DAYS * DAY)) *
      (projectId && s.projectId === projectId ? SAME_PROJECT_WEIGHT : 1) *
      (model && s.model === model ? SAME_MODEL_WEIGHT : 1);
    attempts.push({ v: s.attempts, w });
    for (const v of s.passMs) pass.push({ v, w });
    if (s.tailMs !== null && s.tailMs <= TAIL_MAX_MS) tail.push({ v: s.tailMs, w });
  }
  return { pass: withoutOutliers(pass), tail: withoutOutliers(tail), attempts };
}

function spreadOf(values: readonly Weighted[], fallback: Spread): Spread {
  if (values.length < MIN_MEASURES) return fallback;
  return { low: weightedQuantile(values, LOW_Q), mid: weightedQuantile(values, 0.5), high: weightedQuantile(values, HIGH_Q) };
}

function referenceOf(pool: Pool): Reference {
  return {
    pass: spreadOf(pool.pass, DEFAULT_REFERENCE.pass),
    attempts: spreadOf(pool.attempts, DEFAULT_REFERENCE.attempts),
    tail: spreadOf(pool.tail, DEFAULT_REFERENCE.tail),
    rough: [pool.pass, pool.attempts, pool.tail].some((l) => l.length < MIN_MEASURES),
    samples: pool.attempts.length,
  };
}

/** Référence des 30 derniers jours ; le même projet, le même modèle et le récent pèsent plus. */
export function referenceFrom(history: readonly HistorySample[], now: number, projectId: string | null = null, model: string | null = null): Reference {
  return referenceOf(poolFrom(history, now, projectId, model));
}

type Scenario = 'low' | 'mid' | 'high';

const MIN_PASS_LEFT = 5 * MIN;

/** Passages encore attendus après la tentative `attempt` (corrections), d'après les chantiers arrivés au moins là. */
function extraPasses(pool: Pool, attempt: number, s: Scenario): number {
  const reached = pool.attempts.filter((x) => x.v >= attempt).map((x) => ({ v: x.v - attempt, w: x.w }));
  if (reached.length < MIN_MEASURES) return Math.max(0, DEFAULT_REFERENCE.attempts[s] - attempt);
  if (s !== 'mid') return weightedQuantile(reached, s === 'low' ? LOW_Q : HIGH_Q);
  return reached.reduce((n, x) => n + x.v * x.w, 0) / reached.reduce((n, x) => n + x.w, 0);
}

/** Reste du passage en cours, après `elapsed` de travail. */
function passLeft(pool: Pool, ref: Reference, elapsed: number, s: Scenario): number {
  const longer = pool.pass.filter((x) => x.v > elapsed);
  if (longer.length >= MIN_MEASURES) {
    const q = s === 'low' ? LOW_Q : s === 'high' ? HIGH_Q : 0.5;
    return Math.max(weightedQuantile(longer, q) - elapsed, MIN_PASS_LEFT);
  }
  if (pool.pass.length < MIN_MEASURES && ref.pass[s] - elapsed >= MIN_PASS_LEFT) return ref.pass[s] - elapsed;
  // Plus long que d'habitude : durée totale par paliers, pour que l'heure de fin reste fixe entre deux paliers.
  if (s === 'low') return MIN_PASS_LEFT;
  let total = pool.pass.reduce((m, x) => Math.max(m, x.v), ref.pass.mid);
  while (total < elapsed + MIN_PASS_LEFT) total *= 1.25;
  return (s === 'high' ? total * 1.5 : total) - elapsed;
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
const MIN_REVIEW_LEFT = 3 * MIN;
const MIN_MERGE_LEFT = 2 * MIN;
const MERGE_SHARE = 0.4;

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

/** Ce qu'il faut en plus pour projeter les limites : les coûts (costsFrom) et le focus. Les jauges viennent de `readings`. */
export type EstimateQuota = { costs: ForecastCosts; focus?: ClaudeFocus | null; urgence?: ClaudeUrgence | null };

/** Un chantier placé dans le temps ; le reste sert à la projection des limites (quota-forecast.ts). */
type Timing = { startAt: number; endAt: number; step: ForecastStep };

type Stats = { pool: Pool; ref: Reference };

function simulate(
  ordered: { running: EstimateCard[]; review: EstimateCard[]; queue: EstimateCard[] },
  statsOf: (c: EstimateCard) => Stats,
  s: Scenario,
  now: number,
  resumeAt: number | null,
  slots: number,
): Map<string, Timing> {
  const out = new Map<string, Timing>();
  /** Pour chaque place, le moment où elle se libère. */
  const free: number[] = Array.from({ length: Math.max(1, Math.floor(slots) || 1) }, () => now);
  const firstFree = () => free.indexOf(Math.min(...free));
  const put = (c: EstimateCard, startAt: number, endAt: number, workStart: number, workEnd: number, passes: number, masterReplies: 1 | 2, currentPart?: number) => {
    const profileId = c.state === 'running' ? (c.workingProfileId ?? null) : null;
    out.set(c.id, { startAt, endAt, step: { id: c.id, workStart, workEnd, endAt, passes, currentPart, masterReplies, profileId, model: estimateModel(c) } });
  };

  // Le passage en cours occupe une place ; ses corrections éventuelles se suivent.
  for (const c of ordered.running) {
    const { pool, ref } = statsOf(c);
    const current = passLeft(pool, ref, c.elapsedMs, s);
    const extra = extraPasses(pool, Math.max(1, c.attempt), s);
    const slot = firstFree();
    const start = Math.max(free[slot], now);
    free[slot] = start + current + extra * ref.pass[s];
    // Limites : seule la part du passage en cours qui reste à faire sera consommée.
    const part = current / (c.elapsedMs + current);
    put(c, now - c.elapsedMs, free[slot] + ref.tail[s], start, free[slot], part + extra, 2, part);
  }
  // Relecture et fusion : pas de place de travail, elles avancent pendant que le suivant travaille.
  for (const c of ordered.review) {
    const T = statsOf(c).ref.tail[s];
    const left = c.state === 'merging' ? Math.max(T * MERGE_SHARE - c.elapsedMs, MIN_MERGE_LEFT) : Math.max(T - c.elapsedMs, MIN_REVIEW_LEFT);
    put(c, now, now + left, now, now, 0, 1);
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
    const { pool, ref } = statsOf(c);
    const passes = 1 + extraPasses(pool, Math.max(0, c.attempt) + 1, s);
    free[slot] = start + passes * ref.pass[s];
    put(c, start, free[slot] + ref.tail[s], start, free[slot], passes, 2);
  }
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
    ? forecastQuota({ steps: [...timings.values()].map((t) => t.step), accounts: claudeAccounts(readings, now), costs: quota.costs, focus: quota.focus, urgence: quota.urgence, now })
    : null;
  const times = new Map<string, { startAt: number; endAt: number }>();
  for (const [id, t] of timings) {
    const sh = forecast?.shifts.get(id);
    times.set(id, { startAt: t.startAt + (sh && queued.has(id) ? sh.before : 0), endAt: t.endAt + (sh ? sh.after : 0) });
  }
  return { times, forecast };
}

/** Ce chantier n'avancera pas sans Antoine : en pause, relecture signalée, ou rapport resté là trop longtemps. */
function awaitsDecision(c: EstimateCard): boolean {
  if (c.paused) return true;
  return c.state === 'reported' && (Boolean(c.attention) || c.elapsedMs > TAIL_MAX_MS);
}

/** Fin estimée de ce qui est ouvert, ou null s'il n'y a rien à dire (rien d'ouvert, ou tout est en échec). */
export function estimateFinish(input: EstimateInput): Estimate | null {
  const { cards, now } = input;
  const projectId = input.projectId ?? null;
  const open = cards.filter((c) => OPEN_STATES.includes(c.state));
  if (open.length === 0) return null;

  // Bloqués (en échec, ou après un chantier échoué/abandonné) et en attente d'Antoine, de proche en proche.
  const byId = new Map(cards.map((c) => [c.id, c]));
  const blocked = new Set(open.filter((c) => c.state === 'failed').map((c) => c.id));
  const waiting = new Set(open.filter((c) => !blocked.has(c.id) && awaitsDecision(c)).map((c) => c.id));
  for (let changed = true; changed; ) {
    changed = false;
    for (const c of open) {
      if (blocked.has(c.id) || !c.dependsOn) continue;
      const dep = byId.get(c.dependsOn);
      const status = dep ? dependencyStatus({ title: '', run_state: dep.state }) : 'ready';
      if (status === 'abandoned' || blocked.has(c.dependsOn)) {
        blocked.add(c.id);
        waiting.delete(c.id);
        changed = true;
      } else if (!waiting.has(c.id) && waiting.has(c.dependsOn)) {
        waiting.add(c.id);
        changed = true;
      }
    }
  }
  const counted = open.filter((c) => !blocked.has(c.id) && !waiting.has(c.id));
  const mine = (c: EstimateCard) => !projectId || c.projectId === projectId;
  const waitingMine = open.filter((c) => waiting.has(c.id) && mine(c)).map((c) => c.id);
  if (counted.length === 0 && waitingMine.length === 0) return null;

  // Ordre : ceux qui travaillent (plus ancien d'abord), la relecture/fusion, puis la file dans l'ordre du moteur.
  const byAge = (a: EstimateCard, b: EstimateCard) => a.queuedAt.localeCompare(b.queuedAt) || a.id.localeCompare(b.id);
  const ordered = {
    running: counted.filter((c) => c.state === 'running').sort(byAge),
    review: counted.filter((c) => c.state === 'reported' || c.state === 'merging').sort(byAge),
    queue: queueOrder(counted.filter((c) => c.state === 'queued')),
  };

  const cache = new Map<string, Stats>();
  const statsOf = (c: EstimateCard): Stats => {
    const model = estimateModel(c);
    const key = `${c.projectId}|${model}`;
    let found = cache.get(key);
    if (!found) {
      const pool = poolFrom(input.history, now, c.projectId, model);
      found = { pool, ref: referenceOf(pool) };
      cache.set(key, found);
    }
    return found;
  };
  const raw = creditsResumeAt(input.readings, now);
  const resumeAt = raw !== null && raw > now ? raw : null;
  // Avec la projection des limites, l'attente des crédits (tous les comptes pleins) est comptée par elle, une seule fois.
  const queued = new Set(ordered.queue.map((c) => c.id));
  const run = (s: Scenario) =>
    withQuota(simulate(ordered, statsOf, s, now, input.quota ? null : resumeAt, input.slots ?? 1), queued, input.quota, input.readings, now);
  const midRun = run('mid');
  const mid = midRun.times;
  const scoped = (m: Map<string, { endAt: number }>) => {
    let end: number | null = null;
    for (const c of counted) {
      if (!mine(c)) continue;
      const e = m.get(c.id)?.endAt;
      if (e !== undefined && (end === null || e > end)) end = e;
    }
    return end;
  };
  const end = scoped(mid);
  // Plus aucun travail à prévoir pour ce qu'on affiche : seulement des décisions à prendre.
  if (end === null && waitingMine.length === 0) return null;
  const finishAt = end ?? now;
  const low = Math.min(finishAt, scoped(run('low').times) ?? finishAt);
  const high = Math.max(finishAt, scoped(run('high').times) ?? finishAt);
  return {
    finishAt,
    low,
    high,
    remaining: counted.filter(mine).length,
    perChantier: mid,
    blocked: [...blocked],
    waiting: waitingMine,
    rough: counted.some((c) => mine(c) && statsOf(c).ref.rough),
    resumeAt: resumeAt !== null && ordered.queue.length > 0 ? resumeAt : null,
    corrections: counted.filter((c) => c.column === 'correction').map((c) => c.id),
    quota: midRun.forecast,
  };
}

// ---------------------------------------------------------------------------
// Rejeu : la justesse sur les chantiers passés
// ---------------------------------------------------------------------------

/** En dessous, on ne publie pas d'écart habituel. */
export const ACCURACY_MIN_CASES = 5;
const ACCURACY_MAX_CASES = 100;

/** Prévision du temps de travail + relecture d'un chantier neuf. */
export type WorkPrediction = { low: number; mid: number; high: number };

export function predictWork(history: readonly HistorySample[], target: Pick<HistorySample, 'projectId' | 'model'>, now: number): WorkPrediction {
  const pool = poolFrom(history, now, target.projectId, target.model ?? null);
  const ref = referenceOf(pool);
  const of = (s: Scenario) => (1 + extraPasses(pool, 1, s)) * ref.pass[s] + ref.tail[s];
  return { low: of('low'), mid: of('mid'), high: of('high') };
}

export type Accuracy = {
  /** Chantiers rejoués. */
  cases: number;
  /** Écart médian entre le milieu prévu et la réalité ; null sans cas. */
  medianErrorMs: number | null;
  /** Part des cas tombés dans la fourchette (0 à 1) ; null sans cas. */
  coverage: number | null;
};

/**
 * Rejoue l'estimation de chaque chantier passé avec SEULEMENT les chantiers fusionnés avant son départ, puis la compare
 * à sa durée réelle de travail (passages + relecture, attentes exclues).
 */
export function replayAccuracy(history: readonly HistorySample[], predict: typeof predictWork = predictWork): Accuracy {
  const errors: number[] = [];
  let inside = 0;
  const targets = history
    .filter((s) => s.startedAt && s.passMs.length > 0 && s.tailMs !== null)
    .sort((a, b) => b.finishedAt.localeCompare(a.finishedAt))
    .slice(0, ACCURACY_MAX_CASES);
  for (const target of targets) {
    const start = Date.parse(target.startedAt!);
    const before = history.filter((s) => s.id !== target.id && Date.parse(s.finishedAt) < start);
    if (before.filter((s) => s.passMs.length > 0).length < MIN_MEASURES) continue;
    const actual = target.passMs.reduce((n, v) => n + v, 0) + target.tailMs!;
    const p = predict(before, target, start);
    errors.push(Math.abs(p.mid - actual));
    if (actual >= p.low && actual <= p.high) inside += 1;
  }
  return {
    cases: errors.length,
    medianErrorMs: errors.length > 0 ? quantile(errors, 0.5) : null,
    coverage: errors.length > 0 ? inside / errors.length : null,
  };
}

/** « Écart habituel : 9 min sur tes 24 derniers chantiers » ; dit quand il n'y a pas assez de cas. */
export function accuracyLine(a: Accuracy): string {
  if (a.cases < ACCURACY_MIN_CASES || a.medianErrorMs === null) {
    return 'Écart habituel : pas encore assez de chantiers passés pour le mesurer';
  }
  return `Écart habituel : ${formatDuration(Math.max(MIN, a.medianErrorMs))} sur tes ${a.cases} derniers chantiers`;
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
  /** « entre 16 h 10 et 17 h 30 » (vide quand il n'y a plus de travail à prévoir) */
  range: string;
  /** « estimation grossière, peu d'historique » ou null */
  rough: string | null;
  /** Chantiers sans heure parce qu'ils attendent une décision, ou null. */
  waiting: string | null;
};

export function estimateLines(e: Estimate, now: number): EstimateLines {
  const n = e.waiting.length;
  const awaiting = `${n} chantier${n > 1 ? 's attendent' : ' attend'} ta décision`;
  if (e.remaining === 0 && n > 0) return { main: `Plus de travail en cours : ${awaiting}`, range: '', rough: null, waiting: null };
  const finish = roundTo5(e.finishAt);
  const wait = formatDuration(Math.max(FIVE_MIN, finish - now));
  const count = `${e.remaining} chantier${e.remaining > 1 ? 's' : ''}`;
  return {
    main: `${n > 0 ? 'Fin du travail estimée' : 'Fin estimée'} : ${formatEstimateAt(e.finishAt, now)} (dans ${wait}) · ${count}`,
    range: `entre ${formatBound(e.low, now)} et ${formatBound(e.high, now)}`,
    rough: e.rough ? 'estimation grossière, peu d’historique' : null,
    waiting: n > 0 ? `${awaiting}, sans heure prévue` : null,
  };
}

/** Ce que le composant retient d'une estimation pour expliquer un changement à la suivante. */
export type EstimateSnapshot = Pick<Estimate, 'finishAt' | 'remaining' | 'resumeAt' | 'corrections'> & Partial<Pick<Estimate, 'waiting'>>;

/** Écart à partir duquel on explique le changement. */
export const SHIFT_MIN_MS = 10 * MIN;

/**
 * Pourquoi la fin a bougé de plus de 10 minutes depuis `prev` : « Repoussée de 25 min : une correction a été relancée »,
 * « Avancée de 15 min »… null si le changement est plus petit.
 */
export function explainShift(prev: EstimateSnapshot, next: EstimateSnapshot): string | null {
  const diff = roundTo5(next.finishAt) - roundTo5(prev.finishAt);
  // Une heure illisible (NaN) n'explique rien : sans ce garde, l'écran note un « décalage » à chaque rendu et boucle.
  if (!Number.isFinite(diff) || Math.abs(diff) <= SHIFT_MIN_MS) return null;
  const span = formatDuration(Math.abs(diff));
  if ((next.waiting?.length ?? 0) > (prev.waiting?.length ?? 0)) return 'Heure recalculée : un chantier attend ta décision';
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
