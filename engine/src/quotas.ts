// Quotas des abonnements : mesures réelles lues dans la sortie des outils officiels, jamais estimées.
//  - Claude Code : un évènement « limit » (rate_limit_event) pendant chaque réponse, et pendant le « hello » du matin.
//  - Antigravity (Gemini) : « agy usage --json », relevé toutes les 15 minutes par le serveur.
// Tout est enregistré dans la table quota_readings (une ligne par compte et par fenêtre).
import type { EngineProfile, EngineTool, QuotaStatus } from '@ia-master/core';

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
