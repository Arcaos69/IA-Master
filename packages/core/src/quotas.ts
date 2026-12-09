// Lecture des mesures de quotas pour l'écran : uniquement ce que les outils officiels ont dit.
import type { QuotaReading } from './database.ts';

export type QuotaState =
  /** Sous la limite. */
  | 'ok'
  /** Proche de la limite (l'outil l'a signalé, ou 80 % atteints). */
  | 'warning'
  /** Limite atteinte. */
  | 'full'
  /** La remise à zéro annoncée est passée : la mesure n'est plus valable. */
  | 'reset'
  /** L'outil n'a donné ni statut ni pourcentage. */
  | 'unknown';

export type QuotaView = {
  state: QuotaState;
  /** Pourcentage utilisé (0 à 100), seulement s'il a été mesuré et reste valable. */
  usedPct: number | null;
  /** Temps avant la remise à zéro, en millisecondes, si connue et à venir. */
  resetsInMs: number | null;
  /** Âge de la mesure, en millisecondes. */
  ageMs: number;
};

export function viewQuota(r: QuotaReading, now = Date.now()): QuotaView {
  const ageMs = Math.max(0, now - Date.parse(r.measured_at));
  const reset = r.resets_at ? Date.parse(r.resets_at) : NaN;
  if (Number.isFinite(reset) && reset <= now) return { state: 'reset', usedPct: null, resetsInMs: null, ageMs };
  const resetsInMs = Number.isFinite(reset) ? reset - now : null;
  const usedPct = r.used_pct === null || r.used_pct === undefined ? null : Math.max(0, Math.min(100, Number(r.used_pct)));
  let state: QuotaState = 'unknown';
  if (r.status === 'rejected' || (usedPct !== null && usedPct >= 100)) state = 'full';
  else if (r.status === 'allowed_warning' || (usedPct !== null && usedPct >= 80)) state = 'warning';
  else if (r.status === 'allowed' || usedPct !== null) state = 'ok';
  return { state, usedPct, resetsInMs, ageMs };
}

/** « 2 h 14 », « 35 min », « 3 j 4 h ». */
export function formatDuration(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60000));
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ${String(minutes % 60).padStart(2, '0')}`;
  return `${Math.floor(hours / 24)} j ${hours % 24} h`;
}

const RANK: Record<QuotaState, number> = { reset: 0, ok: 1, unknown: 2, warning: 3, full: 4 };

/**
 * Compte Claude à utiliser maintenant : aucun bloqué, puis le moins chargé sur 5 h.
 * Seuls les comptes Claude sont proposés (Gemini reste un secours manuel). Null sans mesure.
 */
export function bestClaudeAccount(readings: QuotaReading[], profileIds: string[], now = Date.now()): string | null {
  const scored = profileIds.map((id) => {
    const own = readings.filter((r) => r.profile_id === id && r.tool === 'claude');
    const views = own.map((r) => ({ r, v: viewQuota(r, now) }));
    const worst = Math.max(0, ...views.map((x) => RANK[x.v.state]));
    const five = views.find((x) => x.r.window === 'five_hour')?.v.usedPct ?? null;
    return { id, measured: own.length > 0, worst, five: five ?? 50 };
  });
  if (!scored.some((s) => s.measured)) return null;
  const usable = scored.filter((s) => s.worst < RANK.full);
  if (usable.length === 0) return null;
  usable.sort((a, b) => a.worst - b.worst || a.five - b.five);
  return usable[0].id;
}

// ---------------------------------------------------------------------------
// Consommation par source : qui mange les crédits (Master, chantiers, discussions)
// ---------------------------------------------------------------------------

export type UsageSource = 'master' | 'master_auto' | 'chantier' | 'discussion';

export const USAGE_SOURCE_LABELS: Record<UsageSource, string> = {
  master: 'Master en Opus (tes messages)',
  master_auto: 'Master en Sonnet (réactions auto)',
  chantier: 'Chantiers (Claude Code)',
  discussion: 'Discussions et pilotage',
};

export type UsageRow = {
  created_at: string;
  model: string | null;
  usage: { input_tokens?: number; output_tokens?: number; cost_usd?: number } | null;
  /** Genre de la conversation (chats.kind). */
  chat_kind: string | null;
};

export type UsageLine = {
  source: UsageSource;
  label: string;
  replies: number;
  inputTokens: number;
  outputTokens: number;
  /** Équivalent au prix de l'API donné par Claude Code (l'abonnement ne facture rien en plus) : sert à comparer. */
  costUsd: number;
  /** Part du total (0 à 1), d'après costUsd. */
  share: number;
};

export function usageSource(row: Pick<UsageRow, 'model' | 'chat_kind'>): UsageSource {
  if (row.chat_kind === 'worker') return 'chantier';
  if (row.chat_kind === 'master') return row.model === 'opus' ? 'master' : 'master_auto';
  return 'discussion';
}

/** Totaux par source depuis `sinceMs`, la plus gourmande d'abord ; les sources sans réponse sont omises. */
export function summarizeUsage(rows: readonly UsageRow[], sinceMs: number): { lines: UsageLine[]; totalUsd: number } {
  const acc = new Map<UsageSource, Omit<UsageLine, 'share'>>();
  for (const r of rows) {
    const at = Date.parse(r.created_at);
    if (!Number.isFinite(at) || at < sinceMs || !r.usage) continue;
    const source = usageSource(r);
    const line = acc.get(source) ?? { source, label: USAGE_SOURCE_LABELS[source], replies: 0, inputTokens: 0, outputTokens: 0, costUsd: 0 };
    line.replies += 1;
    line.inputTokens += positive(r.usage.input_tokens);
    line.outputTokens += positive(r.usage.output_tokens);
    line.costUsd += positive(r.usage.cost_usd);
    acc.set(source, line);
  }
  const totalUsd = [...acc.values()].reduce((s, l) => s + l.costUsd, 0);
  const lines = [...acc.values()]
    .map((l) => ({ ...l, share: totalUsd > 0 ? l.costUsd / totalUsd : 0 }))
    .sort((a, b) => b.costUsd - a.costUsd || b.outputTokens - a.outputTokens);
  return { lines, totalUsd };
}

function positive(n: number | undefined): number {
  return typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : 0;
}
