// Antigravity CLI (agy), l'outil officiel de Google qui remplace Gemini CLI pour les abonnements
// Google One / AI Plus depuis le 18/06/2026. Doc : https://antigravity.google/docs/cli/headless
// (vérifiée le 08/12/2026). Usage décompté de l'abonnement, comme en mode interactif.
import { num, parseJsonLine, str, type ToolEvent } from '../events.ts';

/**
 * Options de lecture seule données à Gemini quand il lit le code du projet (Master, discussion avec accès au dépôt).
 * Elles viennent de la variable IA_MASTER_AGY_READONLY_ARGS du serveur (à choisir dans `agy --help` du serveur), car elles dépendent
 * de la version d'Antigravity CLI installée : une option inconnue ferait échouer chaque réponse. Vide par défaut : dans ce
 * cas Gemini ne reçoit PAS le code du projet (voir readsPilotCode dans depot.ts).
 * Découpage simple par espaces (pas de guillemets).
 */
export function antigravityReadOnlyArgs(raw: string | undefined = Deno.env.get('IA_MASTER_AGY_READONLY_ARGS')): string[] {
  return (raw ?? '').split(/\s+/).filter(Boolean);
}

/**
 * Options de Gemini pour un CHANTIER (il modifie les fichiers du clone et lance les tests), à choisir dans `agy --help`
 * du serveur : par exemple l'approbation automatique des outils, SANS accès au réseau git ni aux dossiers hors du clone.
 * Variable IA_MASTER_AGY_WORKER_ARGS. Vide par défaut : sans elle, Gemini ne fait PAS de chantier (jamais d'options
 * devinées : une option trop permissive ou inconnue serait une faille ou ferait échouer chaque chantier).
 */
export function antigravityWorkerArgs(raw: string | undefined = Deno.env.get('IA_MASTER_AGY_WORKER_ARGS')): string[] {
  return (raw ?? '').split(/\s+/).filter(Boolean);
}

/** Le serveur a-t-il activé Gemini pour les chantiers ? */
export function antigravityWorkerReady(raw?: string): boolean {
  return antigravityWorkerArgs(raw).length > 0;
}

export function antigravityArgs(o: {
  prompt: string;
  model?: string | null;
  conversation?: string | null;
  readOnlyArgs?: string[];
  /** Chantier : options d'écriture (à la place de la lecture seule). */
  workerArgs?: string[];
}) {
  const args = ['-p', o.prompt, '--output-format', 'stream-json', '--print-timeout', o.workerArgs ? '85m' : '15m', ...(o.workerArgs ?? o.readOnlyArgs ?? [])];
  if (o.model) args.push('--model', o.model);
  if (o.conversation) args.push('--conversation', o.conversation);
  return args;
}

export function parseAntigravityLine(line: string): ToolEvent[] {
  const o = parseJsonLine(line);
  if (!o) return [];
  const events: ToolEvent[] = [];
  if (o.event === 'step_update') {
    const s = (o.step_update ?? {}) as Record<string, unknown>;
    const id = str(s.conversation_id);
    if (id) events.push({ kind: 'session', id });
    if (typeof s.text_delta === 'string' && s.text_delta) events.push({ kind: 'delta', text: s.text_delta });
  } else if (o.event === 'result') {
    events.push(...resultEvents((o.result ?? {}) as Record<string, unknown>));
  } else if ('conversation_id' in o && 'response' in o) {
    // Enveloppe JSON simple (--output-format json).
    events.push(...resultEvents(o));
  }
  return events;
}

function resultEvents(r: Record<string, unknown>): ToolEvent[] {
  const events: ToolEvent[] = [];
  const id = str(r.conversation_id);
  if (id) events.push({ kind: 'session', id });
  const rawError =
    typeof r.error === 'string'
      ? r.error
      : r.error && typeof r.error === 'object'
        ? String((r.error as Record<string, unknown>).message ?? JSON.stringify(r.error))
        : '';
  const status = String(r.status ?? '').toUpperCase();
  const failed = Boolean(rawError) || status === 'ERROR' || status === 'FAILED';
  const usage = (r.usage ?? {}) as Record<string, unknown>;
  const seconds = num(r.duration_seconds);
  events.push({
    kind: 'final',
    text: failed ? '' : typeof r.response === 'string' ? r.response : '',
    error: failed ? explainAntigravityError(rawError || status) : undefined,
    usage: {
      input_tokens: num(usage.input_tokens),
      output_tokens: num(usage.output_tokens),
      duration_ms: seconds === undefined ? undefined : Math.round(seconds * 1000),
    },
  });
  return events;
}

export function explainAntigravityError(raw: string): string {
  const t = raw.toLowerCase();
  if (/authentication required|not signed in|login|unauthenticated|credentials/.test(t)) {
    return 'Antigravity n’est pas connecté à ton compte Google. Reconnecte-le dans Réglages, « Mon serveur IA » (moteur sur ton PC : relance-le et choisis « Connecter mes comptes »).';
  }
  if (/quota|rate limit|resource_exhausted|limit/.test(t)) {
    return `Limite d’utilisation de ton abonnement Google atteinte pour l’instant. (${raw.trim().slice(0, 200)})`;
  }
  if (/conversation.*not found|unknown conversation/.test(t)) return 'SESSION_INTROUVABLE';
  return raw.trim() || 'Antigravity a échoué sans message.';
}

/** Lit la sortie de « agy models » (texte) : un identifiant de modèle par ligne. */
export function parseAntigravityModels(output: string): { id: string; label: string }[] {
  const models: { id: string; label: string }[] = [];
  for (const raw of output.split(/\r?\n/)) {
    const line = raw.trim().replace(/^[-*•]\s*/, '');
    const m = line.match(/^([a-z][a-z0-9._-]*[a-z0-9])(?:\s+[-–(:]?\s*(.*))?$/i);
    // Un identifiant de modèle contient un chiffre, un tiret ou « gemini » (pas un titre comme « Available models: »).
    if (!m || !/[\d-]|gemini/i.test(m[1])) continue;
    if (models.some((x) => x.id === m[1])) continue;
    let extra = (m[2] ?? '').trim();
    // « (default) » : on ne garde que les parenthèses ouvertes dans le texte ; la dernière fermante vient de l'entourage.
    if (extra.endsWith(')') && (extra.match(/\(/g) ?? []).length < (extra.match(/\)/g) ?? []).length) extra = extra.slice(0, -1).trim();
    // Le nom lisible (« Gemini 4 Hydrogen (High) ») sert de libellé ; sans nom, ou pour une simple marque « default », l'identifiant.
    const readable = extra && extra.length < 60 && !/^(default|défaut|par défaut)$/i.test(extra);
    models.push({ id: m[1], label: readable ? extra : m[1] });
  }
  return models;
}
