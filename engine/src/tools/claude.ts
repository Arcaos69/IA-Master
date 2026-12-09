// Claude Code en mode non interactif (claude -p), connecté à l'abonnement Claude du profil.
// Doc : https://code.claude.com/docs/en/headless — vérifiée le 08/12/2026.
import { type LimitStatus, limitResetsAt, num, parseJsonLine, str, type ToolEvent } from '../events.ts';

export const CLAUDE_MODELS = [
  { id: 'opus', label: 'Claude Opus' },
  { id: 'sonnet', label: 'Claude Sonnet' },
  { id: 'haiku', label: 'Claude Haiku' },
];

/** Outils permis pendant une discussion : recherche web et lecture dans le dossier du projet. */
const CHAT_TOOLS = 'WebSearch,WebFetch,Read,Glob,Grep';

export function claudeArgs(o: { model?: string | null; resume?: string | null; systemPromptFile?: string | null }) {
  // Le message est envoyé sur l'entrée standard : rien de long ni de spécial sur la ligne de commande.
  const args = ['-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages'];
  args.push('--permission-mode', 'dontAsk', '--tools', CHAT_TOOLS, '--allowedTools', 'WebSearch,WebFetch,Read(./fichiers-joints/**)');
  if (o.model) args.push('--model', o.model);
  if (o.resume) args.push('--resume', o.resume);
  if (o.systemPromptFile) args.push('--append-system-prompt-file', o.systemPromptFile);
  return args;
}

/** Variables à retirer : sinon Claude Code utiliserait une clé API au lieu de l'abonnement. */
export const CLAUDE_ENV_TO_REMOVE = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_BASE_URL',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_VERTEX',
  'CLAUDE_CODE_USE_FOUNDRY',
];

export function parseClaudeLine(line: string): ToolEvent[] {
  const o = parseJsonLine(line);
  if (!o) return [];
  const events: ToolEvent[] = [];
  const type = o.type;

  if (type === 'system' && o.subtype === 'init') {
    const id = str(o.session_id);
    if (id) events.push({ kind: 'session', id });
  } else if (type === 'stream_event' && !o.parent_tool_use_id) {
    const ev = o.event as Record<string, unknown> | undefined;
    const delta = ev?.delta as Record<string, unknown> | undefined;
    if (ev?.type === 'content_block_delta' && delta?.type === 'text_delta') {
      const text = typeof delta.text === 'string' ? delta.text : '';
      if (text) events.push({ kind: 'delta', text });
    }
  } else if (type === 'rate_limit_event') {
    const limit = parseRateLimitInfo(o.rate_limit_info);
    if (limit) events.push(limit);
  } else if (type === 'result') {
    const id = str(o.session_id);
    if (id) events.push({ kind: 'session', id });
    const usage = (o.usage ?? {}) as Record<string, unknown>;
    const input =
      (num(usage.input_tokens) ?? 0) +
      (num(usage.cache_read_input_tokens) ?? 0) +
      (num(usage.cache_creation_input_tokens) ?? 0);
    const text = typeof o.result === 'string' ? o.result : '';
    const isError = o.is_error === true || (typeof o.subtype === 'string' && o.subtype.startsWith('error'));
    events.push({
      kind: 'final',
      text: isError ? '' : text,
      error: isError ? explainClaudeError(text || String(o.subtype ?? '')) : undefined,
      usage: {
        input_tokens: input || undefined,
        output_tokens: num(usage.output_tokens),
        cost_usd: num(o.total_cost_usd),
        duration_ms: num(o.duration_ms),
      },
    });
  }
  return events;
}

const LIMIT_STATUSES: readonly string[] = ['allowed', 'allowed_warning', 'rejected'];

/**
 * Évènement « rate_limit_event » de Claude Code (limite de l'abonnement : fenêtre de 5 h, de 7 jours…).
 * Tous les champs sont facultatifs : on ne garde que ce qui est lisible, jamais de valeur devinée.
 * utilization va de 0 à 1 (0,42 = 42 %) ; hors de cet intervalle on ne sait pas : null.
 */
function parseRateLimitInfo(raw: unknown): ToolEvent | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const info = raw as Record<string, unknown>;
  const status = typeof info.status === 'string' && LIMIT_STATUSES.includes(info.status) ? (info.status as LimitStatus) : null;
  const utilization = num(info.utilization);
  const usedPct =
    utilization !== undefined && utilization >= 0 && utilization <= 1 ? Math.round(utilization * 1000) / 10 : null;
  const resetsAt = limitResetsAt(info.resetsAt);
  const window = str(info.rateLimitType) ?? 'unknown';
  // Rien d'exploitable : ni état, ni pourcentage, ni remise à zéro.
  if (status === null && usedPct === null && resetsAt === null) return null;
  return { kind: 'limit', window, status, usedPct, resetsAt };
}

const LIMIT_PATTERN = /usage limit|rate limit|limit reached|hit your[\w ]* limit|quota|5-hour|weekly/;
/** Début du message lisible produit par explainClaudeError quand la limite du compte est atteinte. */
export const CLAUDE_LIMIT_MESSAGE = 'Limite d’utilisation de ton abonnement Claude atteinte';

/** Vrai si l'erreur (brute, ou déjà expliquée par explainClaudeError) dit que la limite du compte est atteinte. */
export function isClaudeLimitError(message: string): boolean {
  return message.startsWith(CLAUDE_LIMIT_MESSAGE) || LIMIT_PATTERN.test(message.toLowerCase());
}

/** Message d'erreur compréhensible pour les cas fréquents. */
export function explainClaudeError(raw: string): string {
  const t = raw.toLowerCase();
  if (/not logged in|please run \/login|login expired|authentication|invalid api key|oauth/.test(t)) {
    return 'Ce compte Claude n’est plus connecté sur ton PC. Relance le moteur et choisis « Connecter mes comptes ».';
  }
  if (LIMIT_PATTERN.test(t)) {
    return `${CLAUDE_LIMIT_MESSAGE} pour l’instant. Essaie l’autre compte ou plus tard. (${raw.trim().slice(0, 200)})`;
  }
  if (/no conversation found|session.*not found/.test(t)) return 'SESSION_INTROUVABLE';
  return raw.trim() || 'Claude Code a échoué sans message.';
}
