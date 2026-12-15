// « Bilan des crédits » : où les chantiers et le Master ont consommé des crédits Claude, ce qui aurait pu être économisé,
// quoi changer, et si les changements ont marché. Calcul local et pur : aucune IA, aucun réseau, aucune base. Il ne lit
// que des chiffres déjà enregistrés par le moteur (usage de chaque réponse).
//
// Unité de coût (affichée partout)
// - 'quota' : hausse de la jauge de 7 jours pendant la réponse (usage.quota.seven_day.to − from, en points de %), quand
//   elle existe. Si au moins la moitié des réponses (et 3 au moins) ont cette mesure, c'est l'unité du bilan ; les autres
//   réponses sont converties avec le rapport « points de jauge par unité pondérée » observé sur celles qui ont les deux.
// - 'weighted' : sinon, une valeur en jetons pondérée, en « unités » (1 unité = 1 000 jetons d'entrée neufs) :
//   entrée neuve ×1, lecture de cache ×0,1, écriture de cache ×1,25, sortie ×5 (rapports de prix publics d'Anthropic).
// Les pertes se recoupent (un chantier abandonné peut aussi avoir un gros contexte) : seules « abandonnés » et « passages
// en plus » sont additionnées dans le chiffre « perdu » ; les autres sont marquées `overlaps`.
import type { Chat, ChatUsage, MessageKind, Task } from './database.ts';

const DAY = 24 * 3_600_000;

export const CREDIT_HISTORY_DAYS = 30;
/** Poids d'une réponse en jetons (unité « weighted »), par jeton, relatifs à un jeton d'entrée neuf. */
export const WEIGHT_INPUT = 1;
export const WEIGHT_CACHE_READ = 0.1;
export const WEIGHT_CACHE_WRITE = 1.25;
export const WEIGHT_OUTPUT = 5;
/** Une unité « weighted » = 1 000 jetons d'entrée équivalents. */
export const WEIGHTED_UNIT_TOKENS = 1000;
/** Mesures de jauge 7 j nécessaires (et part des réponses) pour que l'unité soit « quota ». */
export const QUOTA_MIN_MEASURES = 3;
export const QUOTA_MIN_COVERAGE = 0.5;

/** Contexte (en jetons) à partir duquel une réponse de chantier est « très grosse ». */
export const BIG_CONTEXT_TOKENS = 150_000;
/** Part d'écriture de cache (dans le coût d'un chantier) jugée élevée, et coût minimal pour en parler (part du total). */
export const CACHE_WRITE_SHARE_HIGH = 0.4;
export const CACHE_WRITE_MIN_COST_SHARE = 0.03;
/** Réponse du Master « longue » : sortie au-dessus de ce nombre de jetons. */
export const MASTER_LONG_OUTPUT_TOKENS = 1500;
/** Une règle de suggestion ne se déclenche que si son gain estimé pèse au moins cette part du coût total. */
export const SUGGESTION_MIN_GAIN_SHARE = 0.03;
/** Part du coût d'un défaut que la suggestion correspondante peut raisonnablement éviter. */
export const RECOVERABLE = { conflit: 0.7, tests: 0.5, closed: 0.5, bigContext: 0.3, masterLong: 0.4, masterAuto: 0.5, cacheWrite: 0.3 } as const;
/** Nombre de chantiers par période en dessous duquel on dit « pas assez de données ». */
export const COMPARE_MIN_ITEMS = 3;
/** Variation (en %) en dessous de laquelle on dit « stable ». */
export const STABLE_PCT = 5;
/** Longueur maximale du résumé envoyé au Master. */
export const MASTER_SUMMARY_MAX_CHARS = 3000;
/** Début gardé d'un prompt de correction pour deviner la raison. */
export const CORRECTION_PROMPT_CHARS = 600;

// ---------------------------------------------------------------------------
// Entrées
// ---------------------------------------------------------------------------

export type CreditTask = Pick<Task, 'id' | 'title' | 'project_id' | 'run_state' | 'attempt' | 'worker_chat_id' | 'finished_at'>;
export type CreditChat = Pick<Chat, 'id' | 'kind' | 'task_id' | 'project_id'>;
/** Une réponse d'IA avec son usage. */
export type CreditReply = { chat_id: string; created_at: string; usage: ChatUsage | null };
/** Un message user : `content` n'est lu que pour les prompts de correction (passages ≥ 2). */
export type CreditUserMessage = { chat_id: string; created_at: string; kind?: MessageKind | null; content?: string | null };

export type CreditInput = {
  now: number;
  tasks: readonly CreditTask[];
  chats: readonly CreditChat[];
  replies: readonly CreditReply[];
  userMessages: readonly CreditUserMessage[];
};

// ---------------------------------------------------------------------------
// Coût d'une réponse
// ---------------------------------------------------------------------------

export type CostUnit = 'quota' | 'weighted';
export const UNIT_LABELS: Record<CostUnit, string> = {
  quota: 'points de ta jauge de la semaine',
  weighted: 'unités de crédits (estimation)',
};
export const UNIT_SHORT: Record<CostUnit, string> = { quota: 'pts', weighted: 'unités' };

/** Valeur en jetons pondérée d'une réponse, en unités (voir l'en-tête). input_tokens contient cache lu et écrit. */
export function weightedCost(usage: ChatUsage | null | undefined): number {
  if (!usage) return 0;
  const input = Math.max(0, usage.input_tokens ?? 0);
  const read = Math.min(input, Math.max(0, usage.cache_read_tokens ?? 0));
  const write = Math.min(input - read, Math.max(0, usage.cache_write_tokens ?? 0));
  const fresh = input - read - write;
  const tokens =
    fresh * WEIGHT_INPUT + read * WEIGHT_CACHE_READ + write * WEIGHT_CACHE_WRITE + Math.max(0, usage.output_tokens ?? 0) * WEIGHT_OUTPUT;
  return tokens / WEIGHTED_UNIT_TOKENS;
}

/** Part du coût pondéré due aux écritures de cache (0 à 1). */
export function cacheWriteShare(usage: ChatUsage | null | undefined): number {
  const total = weightedCost(usage);
  if (!usage || total <= 0) return 0;
  const input = Math.max(0, usage.input_tokens ?? 0);
  const read = Math.min(input, Math.max(0, usage.cache_read_tokens ?? 0));
  const write = Math.min(input - read, Math.max(0, usage.cache_write_tokens ?? 0));
  return (write * WEIGHT_CACHE_WRITE) / WEIGHTED_UNIT_TOKENS / total;
}

/** Hausse de la jauge 7 jours pendant la réponse (points de %), ou null si elle n'a pas été mesurée. */
export function quotaCost(usage: ChatUsage | null | undefined): number | null {
  const w = usage?.quota?.seven_day;
  if (!w || typeof w.from !== 'number' || typeof w.to !== 'number') return null;
  return Math.max(0, w.to - w.from);
}

// ---------------------------------------------------------------------------
// Analyse
// ---------------------------------------------------------------------------

export type CorrectionReason = 'conflit' | 'tests' | 'correction';
export const REASON_LABELS: Record<CorrectionReason, string> = {
  conflit: 'conflit avec un autre chantier',
  tests: 'tests ou vérifications',
  correction: 'correction demandée',
};

/** Devine pourquoi un passage a été demandé, d'après le début de son prompt de correction. */
export function guessReason(prompt: string | null | undefined): CorrectionReason {
  const text = (prompt ?? '').slice(0, CORRECTION_PROMPT_CHARS);
  if (/conflit|conflict|merge/i.test(text)) return 'conflit';
  if (/\btests?\b|\blint\b|typecheck|\bCI\b|échoue|echoue/i.test(text)) return 'tests';
  return 'correction';
}

export type PassCredit = { index: number; cost: number; replies: number; reason: CorrectionReason | null };

export type TaskCredit = {
  id: string;
  title: string;
  projectId: string;
  runState: CreditTask['run_state'];
  finishedAt: number | null;
  cost: number;
  /** Nombre de passages (celui du chantier, ou plus si la session en montre davantage). */
  passCount: number;
  passes: PassCredit[];
  compactions: number;
  maxContext: number;
  /** Coût des passages à partir du 2e. */
  extraCost: number;
  /** Coût des réponses très grosses (contexte ≥ seuil) ou avec résumé automatique. */
  bigContextCost: number;
  /** Part du coût due aux écritures de cache, en unité du bilan. */
  cacheWriteCost: number;
  /** Aucune réponse avec usage trouvée : coût inconnu (compté 0). */
  measured: boolean;
  unmerged: boolean;
};

export type MasterReplyCredit = { t: number; cost: number; auto: boolean; long: boolean; projectId: string | null };

export type LossId = 'unmerged' | 'extra_passes' | 'big_context' | 'cache_write' | 'master_auto' | 'master_long';
export type Loss = {
  id: LossId;
  title: string;
  explain: string;
  cost: number;
  /** Part du coût total (0 à 1). */
  share: number;
  taskIds: string[];
  /** Vrai si cette perte recoupe les autres (ne pas l'additionner). */
  overlaps: boolean;
  /** Passages en plus : détail par raison. */
  reasons?: { reason: CorrectionReason; cost: number; passes: number; taskIds: string[] }[];
};

export type MetricKey = 'avgCostPerMerged' | 'avgPasses' | 'lostShare' | 'masterAvgCost';
export type Suggestion = {
  id: string;
  title: string;
  why: string;
  /** Gain estimé, dans l'unité du bilan. */
  gain: number;
  /** La mesure qui dira si ça a marché (clé de la comparaison + phrase). */
  measure: { metric: MetricKey; text: string };
};

export type CreditReport = {
  now: number;
  unit: CostUnit;
  /** Réponses converties en unité « quota » faute de mesure de jauge (0 en unité « weighted »). */
  converted: number;
  replyCount: number;
  totalCost: number;
  workerCost: number;
  masterCost: number;
  /** Perdu = chantiers abandonnés + passages en plus des autres (sans double compte). */
  lostCost: number;
  tasks: TaskCredit[];
  masterReplies: MasterReplyCredit[];
  masterAvgCost: number | null;
  losses: Loss[];
  suggestions: Suggestion[];
};

type Priced = { chatId: string; t: number; usage: ChatUsage; weighted: number; quota: number | null; cost: number };

function byTime<T extends { created_at: string }>(rows: readonly T[]): T[] {
  return [...rows].sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
}

export function buildCreditReport(input: CreditInput): CreditReport {
  const { now } = input;
  const since = now - CREDIT_HISTORY_DAYS * DAY;
  const chatOf = new Map(input.chats.map((c) => [c.id, c]));
  const taskOfChat = new Map<string, CreditTask>();
  for (const t of input.tasks) if (t.worker_chat_id) taskOfChat.set(t.worker_chat_id, t);
  for (const c of input.chats) {
    if (c.kind === 'worker' && c.task_id && !taskOfChat.has(c.id)) {
      const t = input.tasks.find((x) => x.id === c.task_id);
      if (t) taskOfChat.set(c.id, t);
    }
  }

  // 1. Réponses avec usage, dans les conversations qui nous intéressent.
  const raw: Priced[] = [];
  for (const r of input.replies) {
    const t = Date.parse(r.created_at);
    if (!r.usage || !Number.isFinite(t) || t < since || t > now + DAY) continue;
    const chat = chatOf.get(r.chat_id);
    if (!chat || (chat.kind !== 'master' && !taskOfChat.has(r.chat_id))) continue;
    raw.push({ chatId: r.chat_id, t, usage: r.usage, weighted: weightedCost(r.usage), quota: quotaCost(r.usage), cost: 0 });
  }

  // 2. L'unité : jauge 7 j si assez de réponses la mesurent, sinon jetons pondérés.
  const withQuota = raw.filter((r) => r.quota !== null);
  const useQuota = withQuota.length >= QUOTA_MIN_MEASURES && withQuota.length >= raw.length * QUOTA_MIN_COVERAGE;
  const unit: CostUnit = useQuota ? 'quota' : 'weighted';
  let ratio = 0;
  if (useQuota) {
    const q = withQuota.reduce((n, r) => n + (r.quota as number), 0);
    const w = withQuota.reduce((n, r) => n + r.weighted, 0);
    ratio = w > 0 ? q / w : 0;
  }
  let converted = 0;
  for (const r of raw) {
    if (!useQuota) r.cost = r.weighted;
    else if (r.quota !== null) r.cost = r.quota;
    else {
      r.cost = r.weighted * ratio;
      converted++;
    }
  }

  // 3. Les chantiers : un coût par passage (découpé aux messages user de la session).
  const userByChat = new Map<string, CreditUserMessage[]>();
  for (const m of byTime(input.userMessages)) {
    const list = userByChat.get(m.chat_id) ?? [];
    list.push(m);
    userByChat.set(m.chat_id, list);
  }
  const repliesByChat = new Map<string, Priced[]>();
  for (const r of raw) {
    const list = repliesByChat.get(r.chatId) ?? [];
    list.push(r);
    repliesByChat.set(r.chatId, list);
  }

  const tasks: TaskCredit[] = [];
  for (const task of input.tasks) {
    const chatId = task.worker_chat_id ?? input.chats.find((c) => c.kind === 'worker' && c.task_id === task.id)?.id ?? null;
    const replies = chatId ? (repliesByChat.get(chatId) ?? []) : [];
    const users = chatId ? (userByChat.get(chatId) ?? []) : [];
    const limit = Math.max(1, task.attempt);
    const passMap = new Map<number, PassCredit>();
    let compactions = 0;
    let maxContext = 0;
    let bigContextCost = 0;
    let cacheWriteCost = 0;
    let cost = 0;
    for (const r of replies) {
      const before = users.filter((u) => Date.parse(u.created_at) <= r.t).length;
      const index = Math.min(limit, Math.max(1, before));
      let pass = passMap.get(index);
      if (!pass) {
        const text = index >= 2 ? users[index - 1]?.content : null;
        pass = { index, cost: 0, replies: 0, reason: index >= 2 ? guessReason(text) : null };
        passMap.set(index, pass);
      }
      pass.cost += r.cost;
      pass.replies++;
      cost += r.cost;
      compactions += r.usage.compactions ?? 0;
      const context = r.usage.context_tokens ?? 0;
      maxContext = Math.max(maxContext, context);
      if (context >= BIG_CONTEXT_TOKENS || (r.usage.compactions ?? 0) > 0) bigContextCost += r.cost;
      cacheWriteCost += r.cost * cacheWriteShare(r.usage);
    }
    const passes = [...passMap.values()].sort((a, b) => a.index - b.index);
    const finished = task.finished_at ? Date.parse(task.finished_at) : NaN;
    tasks.push({
      id: task.id,
      title: task.title,
      projectId: task.project_id,
      runState: task.run_state,
      finishedAt: Number.isFinite(finished) ? finished : null,
      cost,
      passCount: Math.max(task.attempt, passes.length ? passes[passes.length - 1].index : 0),
      passes,
      compactions,
      maxContext,
      extraCost: passes.filter((p) => p.index >= 2).reduce((n, p) => n + p.cost, 0),
      bigContextCost,
      cacheWriteCost,
      measured: replies.length > 0,
      unmerged: task.run_state === 'cancelled',
    });
  }

  // 4. Le Master : réponses aux événements automatiques et réponses longues.
  const masterReplies: MasterReplyCredit[] = [];
  for (const r of raw) {
    const chat = chatOf.get(r.chatId);
    if (chat?.kind !== 'master') continue;
    const users = userByChat.get(r.chatId) ?? [];
    let last: CreditUserMessage | undefined;
    for (const u of users) {
      if (Date.parse(u.created_at) <= r.t) last = u;
      else break;
    }
    masterReplies.push({
      t: r.t,
      cost: r.cost,
      auto: !!last && !!last.kind && last.kind !== 'text',
      long: (r.usage.output_tokens ?? 0) >= MASTER_LONG_OUTPUT_TOKENS,
      projectId: chat.project_id,
    });
  }

  const workerCost = tasks.reduce((n, t) => n + t.cost, 0);
  const masterCost = masterReplies.reduce((n, r) => n + r.cost, 0);
  const totalCost = workerCost + masterCost;
  const lostCost = tasks.reduce((n, t) => n + lostOf(t), 0);

  const report: CreditReport = {
    now,
    unit,
    converted,
    replyCount: raw.length,
    totalCost,
    workerCost,
    masterCost,
    lostCost,
    tasks,
    masterReplies,
    masterAvgCost: masterReplies.length ? masterCost / masterReplies.length : null,
    losses: [],
    suggestions: [],
  };
  report.losses = buildLosses(report);
  report.suggestions = buildSuggestions(report);
  return report;
}

/** Ce qui est perdu sur un chantier : tout s'il est abandonné, sinon ses passages en plus. */
function lostOf(t: TaskCredit): number {
  return t.unmerged ? t.cost : t.extraCost;
}

function share(cost: number, total: number): number {
  return total > 0 ? cost / total : 0;
}

function buildLosses(r: CreditReport): Loss[] {
  const out: Loss[] = [];
  const total = r.totalCost;

  const unmerged = r.tasks.filter((t) => t.unmerged && t.cost > 0);
  if (unmerged.length) {
    const cost = unmerged.reduce((n, t) => n + t.cost, 0);
    out.push({
      id: 'unmerged',
      title: 'Chantiers abandonnés sans fusion',
      explain: 'Tout ce qu’ils ont consommé est perdu : rien n’a été ajouté au projet.',
      cost,
      share: share(cost, total),
      taskIds: unmerged.map((t) => t.id),
      overlaps: false,
    });
  }

  const extra = r.tasks.filter((t) => !t.unmerged && t.extraCost > 0);
  if (extra.length) {
    const byReason = new Map<CorrectionReason, { cost: number; passes: number; taskIds: Set<string> }>();
    for (const t of extra) {
      for (const p of t.passes) {
        if (p.index < 2 || !p.reason) continue;
        const e = byReason.get(p.reason) ?? { cost: 0, passes: 0, taskIds: new Set<string>() };
        e.cost += p.cost;
        e.passes++;
        e.taskIds.add(t.id);
        byReason.set(p.reason, e);
      }
    }
    const cost = extra.reduce((n, t) => n + t.extraCost, 0);
    out.push({
      id: 'extra_passes',
      title: 'Passages en plus (corrections)',
      explain: 'Chaque correction relance Claude Code : le premier passage est normal, les suivants sont à éviter.',
      cost,
      share: share(cost, total),
      taskIds: extra.map((t) => t.id),
      overlaps: false,
      reasons: [...byReason.entries()]
        .map(([reason, e]) => ({ reason, cost: e.cost, passes: e.passes, taskIds: [...e.taskIds] }))
        .sort((a, b) => b.cost - a.cost),
    });
  }

  const big = r.tasks.filter((t) => t.bigContextCost > 0);
  if (big.length) {
    const cost = big.reduce((n, t) => n + t.bigContextCost, 0);
    out.push({
      id: 'big_context',
      title: 'Conversations très longues',
      explain: 'Quand la conversation grossit (ou qu’elle doit être résumée), chaque réponse coûte plus cher.',
      cost,
      share: share(cost, total),
      taskIds: big.map((t) => t.id),
      overlaps: true,
    });
  }

  const writers = r.tasks.filter((t) => t.cost > 0 && t.cacheWriteCost / t.cost >= CACHE_WRITE_SHARE_HIGH && t.cacheWriteCost >= total * CACHE_WRITE_MIN_COST_SHARE);
  if (writers.length) {
    const cost = writers.reduce((n, t) => n + t.cacheWriteCost, 0);
    out.push({
      id: 'cache_write',
      title: 'Mémoire de travail réécrite souvent',
      explain: 'Une grande part du coût vient de contexte recopié en mémoire au lieu d’être réutilisé.',
      cost,
      share: share(cost, total),
      taskIds: writers.map((t) => t.id),
      overlaps: true,
    });
  }

  const auto = r.masterReplies.filter((m) => m.auto);
  if (auto.length) {
    const cost = auto.reduce((n, m) => n + m.cost, 0);
    out.push({
      id: 'master_auto',
      title: 'Le Master répond aux événements automatiques',
      explain: `${auto.length} réponse${auto.length > 1 ? 's' : ''} à des rapports ou des échecs de chantier que tu n’as pas écrits.`,
      cost,
      share: share(cost, total),
      taskIds: [],
      overlaps: true,
    });
  }
  const long = r.masterReplies.filter((m) => m.long);
  if (long.length) {
    const cost = long.reduce((n, m) => n + m.cost, 0);
    out.push({
      id: 'master_long',
      title: 'Réponses longues du Master',
      explain: `${long.length} réponse${long.length > 1 ? 's' : ''} de plus de ${MASTER_LONG_OUTPUT_TOKENS} jetons de texte (les mots écrits par l’IA coûtent le plus).`,
      cost,
      share: share(cost, total),
      taskIds: [],
      overlaps: true,
    });
  }
  return out.sort((a, b) => b.cost - a.cost);
}

function buildSuggestions(r: CreditReport): Suggestion[] {
  const out: Suggestion[] = [];
  const min = r.totalCost * SUGGESTION_MIN_GAIN_SHARE;
  const push = (s: Suggestion) => {
    if (s.gain > 0 && s.gain >= min) out.push(s);
  };
  const extra = r.losses.find((l) => l.id === 'extra_passes');
  const reasonCost = (reason: CorrectionReason) => extra?.reasons?.find((x) => x.reason === reason);
  const conflict = reasonCost('conflit');
  if (conflict) {
    push({
      id: 'chain-conflicts',
      title: 'Enchaîne les chantiers qui touchent les mêmes fichiers',
      why: `${conflict.passes} passage${conflict.passes > 1 ? 's' : ''} en plus à cause de conflits. Demande au Master de les lancer l’un après l’autre (option « après »).`,
      gain: conflict.cost * RECOVERABLE.conflit,
      measure: { metric: 'avgPasses', text: 'Le nombre moyen de passages par chantier fusionné doit baisser.' },
    });
  }
  const tests = reasonCost('tests');
  if (tests) {
    push({
      id: 'exact-checks',
      title: 'Écris les commandes de vérification exactes dans chaque demande',
      why: `${tests.passes} passage${tests.passes > 1 ? 's' : ''} en plus pour des tests ou des vérifications. Donne la commande exacte (tests, lint, types) pour que Claude Code les lance avant de finir.`,
      gain: tests.cost * RECOVERABLE.tests,
      measure: { metric: 'avgPasses', text: 'Le nombre moyen de passages par chantier fusionné doit baisser.' },
    });
  }
  const unmerged = r.losses.find((l) => l.id === 'unmerged');
  if (unmerged) {
    push({
      id: 'check-before-launch',
      title: 'Précise la demande avant de lancer un chantier',
      why: `${unmerged.taskIds.length} chantier${unmerged.taskIds.length > 1 ? 's' : ''} abandonné${unmerged.taskIds.length > 1 ? 's' : ''} sans fusion : mieux vaut valider le plan avec le Master avant le lancement.`,
      gain: unmerged.cost * RECOVERABLE.closed,
      measure: { metric: 'lostShare', text: 'La part perdue de tes crédits doit baisser.' },
    });
  }
  const big = r.losses.find((l) => l.id === 'big_context');
  if (big) {
    push({
      id: 'split-big-tasks',
      title: 'Découpe les gros chantiers en plus petits',
      why: `${big.taskIds.length} chantier${big.taskIds.length > 1 ? 's' : ''} avec une conversation très longue ou résumée automatiquement. Des chantiers plus courts repartent d’une conversation légère.`,
      gain: big.cost * RECOVERABLE.bigContext,
      measure: { metric: 'avgCostPerMerged', text: 'Le coût moyen d’un chantier fusionné doit baisser.' },
    });
  }
  const writes = r.losses.find((l) => l.id === 'cache_write');
  if (writes) {
    push({
      id: 'steady-sessions',
      title: 'Garde des demandes stables et des sessions continues',
      why: 'Une grande part du coût est du contexte réécrit en mémoire. Évite de changer le début des demandes et de relancer des sessions à froid.',
      gain: writes.cost * RECOVERABLE.cacheWrite,
      measure: { metric: 'avgCostPerMerged', text: 'Le coût moyen d’un chantier fusionné doit baisser.' },
    });
  }
  const mlong = r.losses.find((l) => l.id === 'master_long');
  if (mlong) {
    push({
      id: 'master-short-answers',
      title: 'Demande des réponses plus courtes au Master',
      why: 'Certaines réponses du Master sont très longues. Demande-lui d’aller à l’essentiel et d’éviter de relire les longs diffs.',
      gain: mlong.cost * RECOVERABLE.masterLong,
      measure: { metric: 'masterAvgCost', text: 'Le coût moyen d’une réponse du Master doit baisser.' },
    });
  }
  const mauto = r.losses.find((l) => l.id === 'master_auto');
  if (mauto) {
    push({
      id: 'master-react-emoji',
      title: 'Fais réagir le Master d’un simple emoji',
      why: 'Il répond longuement à des événements automatiques. Une réaction par emoji suffit quand il n’y a rien à décider.',
      gain: mauto.cost * RECOVERABLE.masterAuto,
      measure: { metric: 'masterAvgCost', text: 'Le coût moyen d’une réponse du Master doit baisser.' },
    });
  }
  return out.sort((a, b) => b.gain - a.gain);
}

// ---------------------------------------------------------------------------
// Comparaison de deux périodes
// ---------------------------------------------------------------------------

export type PeriodMetrics = {
  /** Chantiers fusionnés dans la période. */
  merged: number;
  avgCostPerMerged: number | null;
  avgPasses: number | null;
  /** Part perdue (0 à 1) du coût des chantiers terminés (fusionnés ou abandonnés) dans la période. */
  lostShare: number | null;
  masterReplies: number;
  masterAvgCost: number | null;
};

/** Chiffres d'une période [start, end[ : chantiers selon leur date de fin, réponses du Master selon leur date. */
export function periodMetrics(report: CreditReport, start: number, end: number): PeriodMetrics {
  const done = report.tasks.filter((t) => t.finishedAt !== null && t.finishedAt >= start && t.finishedAt < end && (t.runState === 'merged' || t.unmerged));
  const merged = done.filter((t) => t.runState === 'merged');
  const doneCost = done.reduce((n, t) => n + t.cost, 0);
  const master = report.masterReplies.filter((m) => m.t >= start && m.t < end);
  return {
    merged: merged.length,
    avgCostPerMerged: merged.length ? merged.reduce((n, t) => n + t.cost, 0) / merged.length : null,
    avgPasses: merged.length ? merged.reduce((n, t) => n + t.passCount, 0) / merged.length : null,
    lostShare: doneCost > 0 ? done.reduce((n, t) => n + lostOf(t), 0) / doneCost : null,
    masterReplies: master.length,
    masterAvgCost: master.length ? master.reduce((n, m) => n + m.cost, 0) / master.length : null,
  };
}

export type Verdict = 'mieux' | 'moins bien' | 'stable' | 'pas assez de données';
export type ComparisonLine = {
  key: MetricKey;
  label: string;
  format: 'cost' | 'count' | 'share';
  before: number | null;
  after: number | null;
  /** Variation en %, ou null s'il n'y a pas assez de données. */
  changePct: number | null;
  verdict: Verdict;
};
export type Comparison = {
  title: string;
  unit: CostUnit;
  /** Chantiers fusionnés avant / après. */
  beforeCount: number;
  afterCount: number;
  lines: ComparisonLine[];
  /** Vrai si au moins une ligne a assez de données. */
  enough: boolean;
};

function line(
  key: MetricKey,
  label: string,
  format: ComparisonLine['format'],
  before: number | null,
  after: number | null,
  beforeN: number,
  afterN: number,
): ComparisonLine {
  const enough = beforeN >= COMPARE_MIN_ITEMS && afterN >= COMPARE_MIN_ITEMS && before !== null && after !== null;
  if (!enough) return { key, label, format, before, after, changePct: null, verdict: 'pas assez de données' };
  const changePct = before === 0 ? (after === 0 ? 0 : 100) : ((after - before) / before) * 100;
  // Pour ces quatre mesures, plus bas = mieux.
  const verdict: Verdict = Math.abs(changePct) < STABLE_PCT ? 'stable' : changePct < 0 ? 'mieux' : 'moins bien';
  return { key, label, format, before, after, changePct, verdict };
}

function linesFor(before: PeriodMetrics, after: PeriodMetrics): ComparisonLine[] {
  return [
    line('avgCostPerMerged', 'Coût moyen d’un chantier fusionné', 'cost', before.avgCostPerMerged, after.avgCostPerMerged, before.merged, after.merged),
    line('avgPasses', 'Passages moyens par chantier fusionné', 'count', before.avgPasses, after.avgPasses, before.merged, after.merged),
    line('lostShare', 'Part de crédits perdue', 'share', before.lostShare, after.lostShare, before.merged, after.merged),
    line('masterAvgCost', 'Coût moyen d’une réponse du Master', 'cost', before.masterAvgCost, after.masterAvgCost, before.masterReplies, after.masterReplies),
  ];
}

/** Les 7 derniers jours contre les 7 précédents. */
export function compareWeeks(report: CreditReport, now: number = report.now): Comparison {
  const week = 7 * DAY;
  const before = periodMetrics(report, now - 2 * week, now - week);
  const after = periodMetrics(report, now - week, now + 1);
  const lines = linesFor(before, after);
  return {
    title: '7 derniers jours contre les 7 précédents',
    unit: report.unit,
    beforeCount: before.merged,
    afterCount: after.merged,
    lines,
    enough: lines.some((l) => l.changePct !== null),
  };
}

/** Ce qui est gardé de chaque bilan pour la comparaison « depuis le dernier bilan ». */
export type CreditSnapshot = { at: number; unit: CostUnit; totalCost: number; metrics: PeriodMetrics };

export function snapshotOf(report: CreditReport, now: number = report.now): CreditSnapshot {
  return {
    at: now,
    unit: report.unit,
    totalCost: report.totalCost,
    metrics: periodMetrics(report, now - CREDIT_HISTORY_DAYS * DAY, now + 1),
  };
}

/** Le dernier bilan contre ce qui s'est passé depuis. Null si l'unité a changé (chiffres non comparables). */
export function compareSince(previous: CreditSnapshot, report: CreditReport, now: number = report.now): Comparison | null {
  if (previous.unit !== report.unit) return null;
  const after = periodMetrics(report, previous.at, now + 1);
  const lines = linesFor(previous.metrics, after);
  return {
    title: 'Depuis le dernier bilan',
    unit: report.unit,
    beforeCount: previous.metrics.merged,
    afterCount: after.merged,
    lines,
    enough: lines.some((l) => l.changePct !== null),
  };
}

// ---------------------------------------------------------------------------
// Affichage et résumé pour le Master
// ---------------------------------------------------------------------------

/** « 12,5 », « 340 » : un chiffre lisible (une décimale sous 10, espace fine pour les milliers). */
export function formatNumber(value: number): string {
  if (!Number.isFinite(value)) return '0';
  const abs = Math.abs(value);
  const text = abs < 10 ? (Math.round(value * 10) / 10).toString().replace('.', ',') : Math.round(value).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  return text;
}

/** « 12,5 pts » ou « 340 unités » : toujours avec son unité. */
export function formatCost(value: number, unit: CostUnit): string {
  return `${formatNumber(value)} ${UNIT_SHORT[unit]}`;
}

export function formatLine(l: ComparisonLine, unit: CostUnit): { before: string; after: string } {
  const f = (v: number | null) => {
    if (v === null) return '–';
    if (l.format === 'cost') return formatCost(v, unit);
    if (l.format === 'share') return `${Math.round(v * 100)} %`;
    return formatNumber(v);
  };
  return { before: f(l.before), after: f(l.after) };
}

function clip(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/**
 * Résumé court envoyé au Master (3 000 caractères au plus) : chiffres, pertes principales, suggestions et comparaison.
 * Jamais de prompt, de rapport ni de diff : seulement des chiffres et des titres de chantiers (coupés à 60 caractères).
 */
export function summaryForMaster(report: CreditReport, comparison: Comparison | null, projectName?: string): string {
  const u = report.unit;
  const lines: string[] = [];
  lines.push(`Bilan sur ${CREDIT_HISTORY_DAYS} jours${projectName ? ` (projet ${clip(projectName, 60)})` : ''}. Unité : ${UNIT_LABELS[u]}.`);
  lines.push(
    `Total ${formatCost(report.totalCost, u)} : chantiers ${formatCost(report.workerCost, u)}, Master ${formatCost(report.masterCost, u)} (${report.masterReplies.length} réponses).`,
  );
  lines.push(`Perdu : ${formatCost(report.lostCost, u)} (${Math.round(share(report.lostCost, report.totalCost) * 100)} % du total).`);
  const top = report.losses.slice(0, 5);
  if (top.length) {
    lines.push('Pertes principales :');
    for (const l of top) {
      const reasons = l.reasons?.length ? ` (${l.reasons.map((x) => `${REASON_LABELS[x.reason]} : ${formatCost(x.cost, u)}`).join(' ; ')})` : '';
      lines.push(`- ${l.title} : ${formatCost(l.cost, u)}${l.overlaps ? ' (recoupe les autres)' : ''}${reasons}`);
    }
  }
  const costly = [...report.tasks].filter((t) => t.cost > 0).sort((a, b) => b.cost - a.cost).slice(0, 5);
  if (costly.length) {
    lines.push('Chantiers les plus chers :');
    for (const t of costly) lines.push(`- ${clip(t.title, 60)} : ${formatCost(t.cost, u)}, ${t.passCount} passage${t.passCount > 1 ? 's' : ''}`);
  }
  if (report.suggestions.length) {
    lines.push('Règles déclenchées :');
    for (const s of report.suggestions.slice(0, 6)) lines.push(`- ${s.id} : ${s.title} (gain estimé ${formatCost(s.gain, u)})`);
  }
  if (comparison?.enough) {
    lines.push(`${comparison.title} :`);
    for (const l of comparison.lines) {
      if (l.changePct === null) continue;
      const f = formatLine(l, comparison.unit);
      lines.push(`- ${l.label} : ${f.before} → ${f.after} (${l.verdict})`);
    }
  }
  let text = lines.join('\n');
  while (text.length > MASTER_SUMMARY_MAX_CHARS && lines.length > 1) {
    lines.pop();
    text = lines.join('\n');
  }
  return text.length > MASTER_SUMMARY_MAX_CHARS ? text.slice(0, MASTER_SUMMARY_MAX_CHARS) : text;
}

/** Phrase d'en-tête du message envoyé au Master. */
export const MASTER_SUMMARY_HEADER = 'Bilan des crédits (calcul automatique). Propose 3 changements concrets, du plus rentable au moins rentable.';

/** Le message complet envoyé au Master (en-tête + résumé), jamais plus long que la limite du résumé. */
export function masterMessage(report: CreditReport, comparison: Comparison | null, projectName?: string): string {
  const room = MASTER_SUMMARY_MAX_CHARS - MASTER_SUMMARY_HEADER.length - 2;
  const body = summaryForMaster(report, comparison, projectName);
  return `${MASTER_SUMMARY_HEADER}\n\n${body.length > room ? body.slice(0, room) : body}`;
}
