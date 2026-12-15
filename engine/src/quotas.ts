// Quotas des abonnements : mesures réelles lues dans la sortie des outils officiels, jamais estimées.
//  - Claude Code : un évènement « limit » (rate_limit_event) pendant chaque réponse, et pendant le « hello » du matin.
//  - Antigravity (Gemini) : « agy usage --json », relevé toutes les 15 minutes par le serveur.
// Tout est enregistré dans la table quota_readings (une ligne par compte et par fenêtre).
import { type ChatUsageQuota, type ChatUsageQuotaWindow, type EngineProfile, type EngineTool, type QuotaReading, type QuotaStatus, viewQuota } from '@ia-master/core';

import type { ToolEvent } from './events.ts';
import { resolveCommand, type RunResult, runTool } from './process.ts';
import { antigravityUsageArgs, parseAntigravityUsage } from './tools/antigravity-usage.ts';

/** Ce que le moteur écrit dans quota_readings (propriétaire, moteur et date sont ajoutés au moment de l'écriture). */
export type QuotaWrite = {
  profile_id: string;
  tool: EngineTool;
  window: string;
  label: string;
  status: QuotaStatus | null;
  used_pct: number | null;
  resets_at: string | null;
};

type LimitEvent = Extract<ToolEvent, { kind: 'limit' }>;

/** Libellé lisible d'une fenêtre Claude : five_hour → « 5 heures », seven_day_opus → « 7 jours · Opus ». */
export function claudeWindowLabel(window: string): string {
  if (window === 'five_hour') return '5 heures';
  if (window === 'overage') return 'Crédit supplémentaire';
  const week = /^seven_day(?:_(.+))?$/.exec(window);
  if (week) {
    const model = week[1]?.replace(/_/g, ' ');
    return model ? `7 jours · ${model[0].toUpperCase()}${model.slice(1)}` : '7 jours';
  }
  return window.replace(/_/g, ' ');
}

/** Mesure à enregistrer pour un évènement « limit » de Claude Code ; null si la fenêtre n'est pas identifiée. */
export function quotaFromLimit(profile: EngineProfile, e: LimitEvent): QuotaWrite | null {
  if (profile.tool !== 'claude' || e.window === 'unknown') return null;
  return {
    profile_id: profile.id,
    tool: 'claude',
    window: e.window,
    label: claudeWindowLabel(e.window),
    status: e.status,
    used_pct: e.usedPct,
    resets_at: e.resetsAt,
  };
}

// ---------------------------------------------------------------------------
// Hausse des jauges pendant une réponse (mesure gratuite : uniquement des chiffres déjà vus)
// ---------------------------------------------------------------------------

/** Deux « resets_at » à moins d'une heure d'écart sont la même fenêtre (l'outil arrondit parfois). */
const SAME_WINDOW_MS = 3_600_000;

type Span = { from: number | null; to: number | null; resetsAt: string | null; reset: boolean };

/**
 * Pour chaque compte Claude et chaque fenêtre (5 h, 7 j) : première mesure connue avant le départ (relevé de la base) et
 * dernière reçue pendant la réponse (évènements « limit »). Aucun appel : on ne fait que retenir ce qui passe déjà.
 * Une remise à zéro pendant la réponse (resets_at différent) supprime « from » : pas de hausse à en tirer.
 */
export function createQuotaSpan(now: () => number = Date.now) {
  const spans = new Map<string, Span>();
  const key = (profileId: string, window: string) => `${profileId}|${window}`;
  const tracked = (w: string) => w === 'five_hour' || w === 'seven_day';
  const sameWindow = (a: string | null, b: string | null) => {
    if (a === null || b === null) return true;
    return Math.abs(Date.parse(a) - Date.parse(b)) < SAME_WINDOW_MS;
  };
  return {
    /** Mesures connues avant le départ : la première fois seulement par compte et par fenêtre. */
    baseline(readings: readonly QuotaReading[]): void {
      for (const r of readings) {
        if (r.tool !== 'claude' || !tracked(r.window) || spans.has(key(r.profile_id, r.window))) continue;
        const v = viewQuota(r, now());
        if (v.usedPct === null) continue; // pas de pourcentage, ou remise à zéro déjà passée
        spans.set(key(r.profile_id, r.window), { from: v.usedPct, to: null, resetsAt: r.resets_at, reset: false });
      }
    },
    /** Évènement « limit » reçu pendant la réponse. */
    observe(q: QuotaWrite): void {
      if (q.tool !== 'claude' || !tracked(q.window) || q.used_pct === null || !Number.isFinite(q.used_pct)) return;
      const k = key(q.profile_id, q.window);
      const prev = spans.get(k);
      if (!prev) {
        spans.set(k, { from: null, to: q.used_pct, resetsAt: q.resets_at, reset: false });
      } else if (!sameWindow(prev.resetsAt, q.resets_at)) {
        spans.set(k, { from: null, to: q.used_pct, resetsAt: q.resets_at, reset: true });
      } else {
        // Une jauge qui baisse sans nouvelle date de remise à zéro est aussi une remise à zéro.
        const dropped = prev.to !== null ? q.used_pct < prev.to : prev.from !== null && q.used_pct < prev.from;
        spans.set(k, { from: dropped ? null : prev.from, to: q.used_pct, resetsAt: q.resets_at ?? prev.resetsAt, reset: prev.reset || dropped });
      }
    },
    /** Ce qui s'ajoute au « usage » du message pour le compte qui a répondu ; null si rien n'est connu. */
    result(profileId: string): ChatUsageQuota | null {
      const out: ChatUsageQuota = { profile_id: profileId };
      let any = false;
      for (const window of ['five_hour', 'seven_day'] as const) {
        const s = spans.get(key(profileId, window));
        // Une jauge sans mesure d'arrivée ne dit rien de la hausse : on ne l'écrit pas.
        if (!s || s.to === null) continue;
        const w: ChatUsageQuotaWindow = {};
        if (s.from !== null) w.from = s.from;
        w.to = s.to;
        if (s.resetsAt) w.resets_at = s.resetsAt;
        out[window] = w;
        any = true;
      }
      return any ? out : null;
    },
  };
}

// ---------------------------------------------------------------------------
// Gemini : « agy usage --json » toutes les 15 minutes
// ---------------------------------------------------------------------------

export const GEMINI_USAGE_EVERY_MS = 15 * 60_000;
const GEMINI_USAGE_TIMEOUT_MS = 60_000;

export type UsageRunner = () => Promise<Pick<RunResult, 'code' | 'stdout' | 'stderr' | 'timedOut'>>;

const runAgyUsage: UsageRunner = async () => {
  const tool = resolveCommand('agy');
  if (!tool) throw new Error('Antigravity CLI introuvable.');
  return await runTool({ tool, args: antigravityUsageArgs(), timeoutMs: GEMINI_USAGE_TIMEOUT_MS });
};

export type GeminiUsageDeps = {
  profiles: () => EngineProfile[];
  save: (q: QuotaWrite) => Promise<void>;
  log: (msg: string) => void;
  run?: UsageRunner;
  now?: () => Date;
};

/** Relève les limites Gemini une fois ; renvoie le nombre de mesures enregistrées. Les erreurs sont journalisées, jamais levées. */
export async function readGeminiUsage(deps: GeminiUsageDeps): Promise<number> {
  const profile = deps.profiles().find((p) => p.tool === 'antigravity' && p.ready);
  if (!profile) return 0;
  try {
    const r = await (deps.run ?? runAgyUsage)();
    if (r.timedOut) {
      deps.log('Quotas Gemini : « agy usage » n’a pas répondu en 60 secondes.');
      return 0;
    }
    if (r.code !== 0) {
      deps.log(`Quotas Gemini : « agy usage » a échoué (code ${r.code}) ${r.stderr.trim().split(/\r?\n/).pop() ?? ''}`.trim());
      return 0;
    }
    const limits = parseAntigravityUsage(r.stdout, deps.now?.() ?? new Date());
    let saved = 0;
    for (const l of limits) {
      await deps.save({
        profile_id: profile.id,
        tool: 'antigravity',
        window: l.window,
        label: l.label,
        status: null,
        used_pct: l.usedPct,
        resets_at: l.resetsAt,
      });
      saved++;
    }
    if (limits.length === 0) deps.log('Quotas Gemini : la sortie de « agy usage » n’a pas pu être lue (format inconnu).');
    return saved;
  } catch (e) {
    deps.log(`Quotas Gemini : ${e instanceof Error ? e.message : e}`);
    return 0;
  }
}

/** Premier relevé tout de suite, puis toutes les 15 minutes. */
export function startGeminiUsage(deps: GeminiUsageDeps): { stop: () => void } {
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      await readGeminiUsage(deps);
    } finally {
      busy = false;
    }
  };
  tick();
  const timer = setInterval(tick, GEMINI_USAGE_EVERY_MS);
  return { stop: () => clearInterval(timer) };
}
