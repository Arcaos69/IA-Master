// IA gratuites à API compatible OpenAI (Groq, OpenRouter) : POST /chat/completions en flux (SSE). Ces API n'ont pas de
// session : la discussion est renvoyée à chaque message.
// Les noms de modèles changent souvent : le moteur ne propose que ceux que GET /models annonce.
import type { ApiTool, EngineProfile } from '@ia-master/core';

import { num, parseJsonLine, str, type ToolEvent, type Usage } from '../events.ts';
import { redactSecrets } from '../redact.ts';

export type ChatTurn = { role: 'user' | 'assistant'; content: string };

type Model = { id: string; label: string };

/** `models` : les modèles préférés, le principal en premier (vérifiés le 10/12/2026). */
const SERVICES: Record<ApiTool, { name: string; base: string; checkPath: string; models: Model[] }> = {
  groq: {
    name: 'Groq',
    base: 'https://api.groq.com/openai/v1',
    checkPath: '/models',
    models: [
      { id: 'openai/gpt-oss-120b', label: 'GPT-OSS 120B (principal)' },
      { id: 'openai/gpt-oss-20b', label: 'GPT-OSS 20B (rapide)' },
    ],
  },
  openrouter: {
    name: 'OpenRouter',
    base: 'https://openrouter.ai/api/v1',
    // GET /models est public chez OpenRouter : seul GET /key vérifie vraiment la clé.
    checkPath: '/key',
    models: [
      { id: 'nvidia/nemotron-3-ultra-550b-a55b:free', label: 'Nemotron 3 Ultra (polyvalent)' },
      { id: 'google/gemma-4-31b-it:free', label: 'Gemma 4 31B (rédaction)' },
      { id: 'nvidia/nemotron-3.5-lightning:free', label: 'Nemotron 3.5 Lightning (rapide)' },
    ],
  },
};

/** Modèles annoncés par un service mais qui ne servent pas à discuter. */
const NOT_CHAT = /embed|rerank|whisper|guard|safeguard|decider|orpheus|lyria/i;
/** En dessous, un 429 est une limite passagère (par minute), pas le quota du jour. */
const SHORT_WAIT_S = 10 * 60;

const TIMEOUT_MS = 5 * 60_000;
const CHECK_TIMEOUT_MS = 20_000;
/** L'offre gratuite limite fort les jetons par minute : on ne renvoie que la fin d'une longue discussion. */
export const MAX_HISTORY_CHARS = 24_000;

export const QUOTA_MESSAGE = 'Quota gratuit du jour atteint, réessaie plus tard ou choisis une autre IA.';

/** Règle d'Antoine : chez OpenRouter, jamais un modèle dont l'identifiant ne finit pas par « :free ». */
export function isAllowedModel(tool: ApiTool, id: string): boolean {
  return tool !== 'openrouter' || id.endsWith(':free');
}

function modelLabel(id: string): string {
  return id.slice(id.lastIndexOf('/') + 1).replace(/:free$/, '');
}

/**
 * Modèles proposés. `available` = liste annoncée par le service, ou null si elle n'a pas pu être lue.
 * Si aucun modèle préféré n'est annoncé, on prend jusqu'à trois modèles de discussion du moment.
 */
export function pickModels(tool: ApiTool, available: string[] | null): Model[] {
  const { models } = SERVICES[tool];
  if (available === null) return [...models];
  const preferred = models.filter((m) => available.includes(m.id));
  if (preferred.length) return preferred;
  return available
    .filter((id) => isAllowedModel(tool, id) && !NOT_CHAT.test(id))
    .sort()
    .slice(0, 3)
    .map((id) => ({ id, label: modelLabel(id) }));
}

function headers(key: string): Record<string, string> {
  return { authorization: `Bearer ${key}`, 'content-type': 'application/json' };
}

export type KeyCheck = { ok: boolean; refused: boolean; message: string };

/** Petit appel gratuit qui dit si la clé est acceptée. */
export async function checkKey(tool: ApiTool, key: string, fetchImpl: typeof fetch = fetch): Promise<KeyCheck> {
  const s = SERVICES[tool];
  try {
    const res = await fetchImpl(`${s.base}${s.checkPath}`, { headers: headers(key), signal: AbortSignal.timeout(CHECK_TIMEOUT_MS) });
    await res.body?.cancel();
    // 429 : la clé est bonne, c'est le quota qui est atteint.
    if (res.ok || res.status === 429) return { ok: true, refused: false, message: '' };
    if (res.status === 401 || res.status === 403) {
      return { ok: false, refused: true, message: `${s.name} refuse cette clé. Vérifie que tu l’as copiée en entier, ou crées-en une nouvelle.` };
    }
    return { ok: false, refused: false, message: `${s.name} n’a pas pu vérifier la clé (HTTP ${res.status}). Réessaie dans un moment.` };
  } catch {
    // Le détail de l'erreur n'est pas repris : il pourrait citer l'en-tête qui porte la clé.
    return { ok: false, refused: false, message: `${s.name} ne répond pas : la clé n’a pas pu être vérifiée. Réessaie dans un moment.` };
  }
}

async function listModelIds(tool: ApiTool, key: string, fetchImpl: typeof fetch): Promise<string[] | null> {
  try {
    const res = await fetchImpl(`${SERVICES[tool].base}/models`, { headers: headers(key), signal: AbortSignal.timeout(CHECK_TIMEOUT_MS) });
    if (!res.ok) {
      await res.body?.cancel();
      return null;
    }
    const body = (await res.json()) as { data?: { id?: unknown }[] };
    return Array.isArray(body.data) ? body.data.map((m) => str(m?.id)).filter((id): id is string => !!id) : null;
  } catch {
    return null;
  }
}

/** Profil affiché dans l'app pour une IA dont la clé est enregistrée. */
export async function detectApiProfile(tool: ApiTool, key: string, fetchImpl: typeof fetch = fetch): Promise<EngineProfile> {
  const check = await checkKey(tool, key, fetchImpl);
  // Seul Groq transcrit la voix : l'app sait ainsi que ce moteur la prend en charge, et si la clé est acceptée.
  const base = { id: tool, tool, label: SERVICES[tool].name, ...(tool === 'groq' ? { transcription: !check.refused } : {}) };
  if (check.refused) return { ...base, models: [], ready: false, detail: `${check.message} Retire cette IA puis ajoute-la à nouveau.` };
  // Service injoignable un instant : l'IA reste proposée, avec les modèles habituels.
  const models = pickModels(tool, check.ok ? await listModelIds(tool, key, fetchImpl) : null);
  if (!models.length) {
    const detail = `${base.label} n’annonce aucun modèle gratuit de discussion pour le moment. Réessaie plus tard ou choisis une autre IA.`;
    return { ...base, models, ready: false, detail };
  }
  return { ...base, models, ready: true };
}

/** Fin de la discussion qui tient dans la limite, en commençant par un message d'Antoine. */
export function trimHistory(history: ChatTurn[], max = MAX_HISTORY_CHARS): ChatTurn[] {
  const kept: ChatTurn[] = [];
  let size = 0;
  for (let i = history.length - 1; i >= 0; i--) {
    size += history[i].content.length;
    if (size > max) break;
    kept.unshift(history[i]);
  }
  while (kept.length && kept[0].role !== 'user') kept.shift();
  return kept;
}

/** Attente demandée par l'en-tête « retry-after » (secondes ou date), ou null. */
export function retryAfterSeconds(header: string | null): number | null {
  if (!header?.trim()) return null;
  const seconds = Number(header);
  const wait = Number.isFinite(seconds) ? seconds : (Date.parse(header) - Date.now()) / 1000;
  return wait > 0 ? Math.ceil(wait) : null;
}

function quotaMessage(wait: number | null): string {
  if (wait === null || wait >= SHORT_WAIT_S) return QUOTA_MESSAGE;
  const minutes = Math.ceil(wait / 60);
  const delay = wait < 60 ? `${wait} seconde${wait > 1 ? 's' : ''}` : `${minutes} minute${minutes > 1 ? 's' : ''}`;
  return `Limite gratuite atteinte, réessaie dans ${delay}.`;
}

function explainError(name: string, status: number, detail: string, wait: number | null): string {
  if (status === 429) return quotaMessage(wait);
  if (status === 401 || status === 403) return `${name} refuse la clé enregistrée. Retire cette IA dans Réglages puis ajoute-la à nouveau.`;
  if (status === 402) return `${name} demande un paiement pour cette demande : rien n’a été envoyé à un modèle payant. Choisis une autre IA.`;
  if (status === 413) return `Discussion trop longue pour l’offre gratuite de ${name}. Commence une nouvelle discussion ou choisis une autre IA.`;
  if (status === 404) return `${name} ne propose plus ce modèle. Choisis-en un autre.`;
  return `${name} a échoué${status ? ` (HTTP ${status})` : ''}${detail ? ` : ${detail}` : '.'}`;
}

function errorDetail(raw: unknown): { status: number; detail: string } {
  const e = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  return { status: num(e.code) ?? 0, detail: str(e.message) ?? '' };
}

export type OpenAiRequest = {
  tool: ApiTool;
  key: string;
  model: string | null;
  /** Modèles du profil : seuls ceux-là peuvent être demandés. */
  models: { id: string }[];
  system: string;
  history: ChatTurn[];
  prompt: string;
  signal: AbortSignal;
  onEvent: (e: ToolEvent) => void;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
};

/** Une demande, une seule : en cas d'erreur (quota compris), aucune relance. */
export async function runOpenAi(r: OpenAiRequest): Promise<{ error?: string }> {
  const s = SERVICES[r.tool];
  const allowed = r.models.map((m) => m.id).filter((id) => isAllowedModel(r.tool, id));
  const model = r.model && allowed.includes(r.model) ? r.model : allowed[0];
  if (!model) return { error: `Aucun modèle gratuit de ${s.name} n’est disponible.` };
  const fail = (status: number, detail = '', wait: number | null = null) => ({
    error: explainError(s.name, status, redactSecrets(detail, [r.key]).replace(/\s+/g, ' ').trim().slice(0, 300), wait),
  });
  const started = Date.now();
  const timeout = AbortSignal.timeout(r.timeoutMs ?? TIMEOUT_MS);
  let text = '';
  let finished = false;
  let usage: Usage = {};

  /** Une ligne du flux ; renvoie l'erreur qu'elle annonce, s'il y en a une. */
  const read = (line: string): { error: string } | null => {
    if (!line.startsWith('data:')) return null;
    const data = line.slice(5).trim();
    if (data === '[DONE]') {
      finished = true;
      return null;
    }
    const o = parseJsonLine(data);
    if (!o) return null;
    if (o.error) {
      const e = errorDetail(o.error);
      return fail(e.status, e.detail);
    }
    const choice = (o.choices as { delta?: { content?: unknown }; finish_reason?: unknown }[] | undefined)?.[0];
    const delta = str(choice?.delta?.content);
    if (delta) {
      text += delta;
      r.onEvent({ kind: 'delta', text: delta });
    }
    if (choice?.finish_reason) finished = true;
    // OpenRouter : « usage » ; Groq : aussi dans « x_groq ».
    const u = (o.usage ?? (o.x_groq as Record<string, unknown> | undefined)?.usage) as Record<string, unknown> | null | undefined;
    if (u) usage = { input_tokens: num(u.prompt_tokens), output_tokens: num(u.completion_tokens) };
    return null;
  };

  try {
    const res = await (r.fetchImpl ?? fetch)(`${s.base}/chat/completions`, {
      method: 'POST',
      headers: headers(r.key),
      body: JSON.stringify({
        model,
        messages: [{ role: 'system', content: r.system }, ...trimHistory(r.history), { role: 'user', content: r.prompt }],
        stream: true,
        stream_options: { include_usage: true },
      }),
      signal: AbortSignal.any([r.signal, timeout]),
    });
    if (!res.ok || !res.body) {
      const body = parseJsonLine((await res.text().catch(() => '')).replace(/\s*\n\s*/g, ' '));
      return fail(res.status, errorDetail(body?.error).detail, retryAfterSeconds(res.headers.get('retry-after')));
    }
    let buffer = '';
    for await (const chunk of res.body.pipeThrough(new TextDecoderStream())) {
      buffer += chunk;
      const lines = buffer.split('\n');
      buffer = lines.pop()!;
      for (const line of lines) {
        const failed = read(line.trimEnd());
        if (failed) return failed;
      }
    }
    const failed = read(buffer.trimEnd());
    if (failed) return failed;
  } catch (e) {
    if (r.signal.aborted) return {};
    if (timeout.aborted) return { error: `${s.name} n’a pas fini à temps : réponse interrompue.` };
    return fail(0, e instanceof Error ? e.message : String(e));
  }
  if (!finished) return { error: `La réponse de ${s.name} s’est interrompue. Renvoie ton message.` };
  r.onEvent({ kind: 'final', text, usage: { ...usage, duration_ms: Date.now() - started } });
  return {};
}
