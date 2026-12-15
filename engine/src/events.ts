import type { ChatUsageQuota, QuotaStatus } from '@ia-master/core';

/** Ce que le moteur retient de la sortie d'un outil officiel, quel qu'il soit. */
export type ToolEvent =
  | { kind: 'session'; id: string }
  | { kind: 'delta'; text: string }
  /** Un nouveau bloc de texte commence (après un outil, par exemple) : séparé du précédent par une ligne vide. */
  | { kind: 'break' }
  | { kind: 'final'; text: string; error?: string; usage?: Usage }
  /**
   * Un appel au modèle commence (Claude Code : un par tour d'outil). tokens = taille du contexte relu à cet appel
   * (cache compris) : sert à savoir quand une session est devenue trop grosse.
   */
  | { kind: 'context'; tokens: number }
  /** L'outil vient de résumer la conversation pour libérer de la place (compaction). Aucun texte à afficher. */
  | { kind: 'compaction' }
  | { kind: 'limit'; window: string; status: LimitStatus | null; usedPct: number | null; resetsAt: string | null };

/** État d'une limite d'abonnement vu par l'outil : sous le seuil, proche de la limite, atteinte. */
export type LimitStatus = QuotaStatus;

export type Usage = {
  /** Ajouté par le moteur en fin de réponse (voir createQuotaSpan), jamais par l'outil. */
  quota?: ChatUsageQuota;
  /** Total relu sur toute la réponse (chaque tour d'outil relit tout le contexte), cache compris. */
  input_tokens?: number;
  output_tokens?: number;
  cost_usd?: number;
  duration_ms?: number;
  /** Part de input_tokens relue depuis le cache (peu coûteuse). */
  cache_read_tokens?: number;
  /** Part de input_tokens écrite dans le cache (la plus coûteuse). */
  cache_write_tokens?: number;
  /** Nombre d'appels au modèle pendant la réponse (un par tour d'outil). */
  turns?: number;
  /** Taille du contexte au dernier appel : ce que le prochain message relira au minimum. */
  context_tokens?: number;
  /** Résumés automatiques de la conversation pendant la réponse. Absent s'il n'y en a eu aucun. */
  compactions?: number;
};

export function num(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

export function str(v: unknown): string | undefined {
  return typeof v === 'string' && v.length > 0 ? v : undefined;
}

/**
 * Remise à zéro d'une limite, en date ISO. Claude Code donne un instant UNIX : en secondes
 * (1,7 milliard) ou en millisecondes (1,7 millier de milliards) ; au-delà de 1e11, ce sont des millisecondes.
 */
export function limitResetsAt(v: unknown): string | null {
  let n = num(v);
  if (n === undefined && typeof v === 'string' && v.trim() !== '') {
    n = Number(v);
    if (!Number.isFinite(n)) {
      const t = Date.parse(v);
      return Number.isFinite(t) ? new Date(t).toISOString() : null;
    }
  }
  if (n === undefined || n <= 0) return null;
  const ms = n >= 1e11 ? n : n * 1000;
  const date = new Date(ms);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

export function parseJsonLine(line: string): Record<string, unknown> | null {
  const t = line.trim();
  if (!t.startsWith('{')) return null;
  try {
    const v = JSON.parse(t);
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}
