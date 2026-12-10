// IA gratuites à API compatible OpenAI (Groq, OpenRouter) : POST /chat/completions en flux (SSE). Ces API n'ont pas de
// session : la discussion est renvoyée à chaque message.
// Les noms de modèles changent souvent : le moteur ne propose que ceux que GET /models annonce.
import type { ApiTool, EngineProfile } from '@ia-master/core';

import { num, parseJsonLine, str, type ToolEvent, type Usage } from '../events.ts';
import { redactSecrets } from '../redact.ts';

export type ChatTurn = { role: 'user' | 'assistant'; content: string };

type Slot = { preferred: string[]; family?: RegExp };

const SERVICES: Record<ApiTool, { name: string; base: string; checkPath: string; slots: Slot[] }> = {
  groq: {
    name: 'Groq',
    base: 'https://api.groq.com/openai/v1',
    checkPath: '/models',
    slots: [
      { preferred: ['openai/gpt-oss-120b'] },
      // Un modèle rapide : Llama, sinon le petit GPT-OSS si Groq n'a plus de Llama.
      { preferred: ['llama-3.1-8b-instant', 'llama-3.3-70b-versatile', 'openai/gpt-oss-20b'], family: /llama(?!.*guard)/i },
    ],
  },
  openrouter: {
    name: 'OpenRouter',
    base: 'https://openrouter.ai/api/v1',
    // GET /models est public chez OpenRouter : seul GET /key vérifie vraiment la clé.
    checkPath: '/key',
    slots: [
      { preferred: ['deepseek/deepseek-r1:free'], family: /^deepseek\// },
      { preferred: ['qwen/qwen3-coder:free'], family: /^qwen\// },
      { preferred: ['meta-llama/llama-3.3-70b-instruct:free'], family: /^meta-llama\/(?!.*guard)/ },
    ],
  },
};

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

/** Modèles proposés. `available` = liste annoncée par le service, ou null si elle n'a pas pu être lue. */
export function pickModels(tool: ApiTool, available: string[] | null): { id: string; label: string }[] {
  const allowed = available?.filter((id) => isAllowedModel(tool, id)).sort() ?? null;
  const picked: string[] = [];
  const free = (id: string) => !picked.includes(id);
  for (const slot of SERVICES[tool].slots) {
    const found = allowed === null
      ? slot.preferred.find(free)
      : slot.preferred.find((id) => free(id) && allowed.includes(id)) ?? allowed.find((id) => free(id) && slot.family?.test(id));
    if (found) picked.push(found);
  }
  // Offre gratuite d'OpenRouter entièrement renouvelée : quelques modèles « :free » du moment.
  if (!picked.length && tool === 'openrouter' && allowed) picked.push(...allowed.slice(0, 3));
  return picked.map((id) => ({ id, label: modelLabel(id) }));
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
  const base = { id: tool, tool, label: SERVICES[tool].name };
  const check = await checkKey(tool, key, fetchImpl);
  if (check.refused) return { ...base, models: [], ready: false, detail: `${check.message} Retire cette IA puis ajoute-la à nouveau.` };
  // Service injoignable un instant : l'IA reste proposée, avec les modèles habituels.
  const models = pickModels(tool, check.ok ? await listModelIds(tool, key, fetchImpl) : null);
  if (!models.length) return { ...base, models, ready: false, detail: `${base.label} n’annonce aucun modèle gratuit connu pour le moment.` };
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

function explainError(name: string, status: number, detail: string): string {
  if (status === 429) return QUOTA_MESSAGE;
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
  const fail = (status: number, detail = '') => ({
    error: explainError(s.name, status, redactSecrets(detail, [r.key]).replace(/\s+/g, ' ').trim().slice(0, 300)),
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
      return fail(res.status, errorDetail(body?.error).detail);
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
