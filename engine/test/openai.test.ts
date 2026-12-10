// IA gratuites (Groq, OpenRouter) : exécuteur compatible OpenAI et ajout de la clé, avec un faux fetch.
import type { ChatMessage, EngineCommand, EngineProfile } from '@ia-master/core';
import { assert, assertEquals, assertStringIncludes } from 'jsr:@std/assert@1';

import { keyPath, readKey, saveKey } from '../src/api-keys.ts';
import { type CommandPatch, type CommandStore, processCommand } from '../src/commands.ts';
import { detectProfiles } from '../src/detect.ts';
import type { ToolEvent } from '../src/events.ts';
import { type ChatInfo, type JobStore, type MessagePatch, processJob, type ToolRequest } from '../src/job.ts';
import { redact } from '../src/redact.ts';
import { createToolRunner } from '../src/runners.ts';
import { MAX_HISTORY_CHARS, pickModels, QUOTA_MESSAGE, runOpenAi, trimHistory } from '../src/tools/openai.ts';

const KEY = 'gsk_CleSecreteDeTest0123456789';

/** Dossier de moteur propre à chaque test (l'environnement est partagé entre les fichiers de test). */
async function inHome(fn: (home: string) => Promise<void> | void) {
  const before = Deno.env.get('IA_MASTER_HOME');
  const home = Deno.makeTempDirSync();
  Deno.env.set('IA_MASTER_HOME', home);
  try {
    await fn(home);
  } finally {
    if (before === undefined) Deno.env.delete('IA_MASTER_HOME');
    else Deno.env.set('IA_MASTER_HOME', before);
    Deno.removeSync(home, { recursive: true });
  }
}

type Call = { url: string; init: RequestInit };

function fakeFetch(answer: (url: string) => Response) {
  const calls: Call[] = [];
  const fetchImpl = ((input: string | URL | Request, init: RequestInit = {}) => {
    calls.push({ url: String(input), init });
    return Promise.resolve(answer(String(input)));
  }) as typeof fetch;
  return { calls, fetchImpl };
}

/** Flux SSE découpé en petits morceaux, pour vérifier la reconstitution des lignes. */
function sse(...events: unknown[]): Response {
  const text = ': OPENROUTER PROCESSING\n\n' + events.map((e) => `data: ${typeof e === 'string' ? e : JSON.stringify(e)}\n\n`).join('');
  const bytes = new TextEncoder().encode(text);
  return new Response(
    new ReadableStream({
      start(c) {
        for (let i = 0; i < bytes.length; i += 7) c.enqueue(bytes.slice(i, i + 7));
        c.close();
      },
    }),
  );
}

const delta = (content: string) => ({ choices: [{ delta: { content } }] });
const stop = { choices: [{ delta: {}, finish_reason: 'stop' }] };

async function ask(
  tool: 'groq' | 'openrouter',
  response: Response,
  extra: Partial<Parameters<typeof runOpenAi>[0]> = {},
) {
  const f = fakeFetch(() => response);
  const events: ToolEvent[] = [];
  const result = await runOpenAi({
    tool,
    key: KEY,
    model: null,
    models: [{ id: tool === 'groq' ? 'openai/gpt-oss-120b' : 'nvidia/nemotron-3-ultra-550b-a55b:free' }],
    system: 'Consignes',
    history: [{ role: 'user', content: 'Avant' }, { role: 'assistant', content: 'Réponse d’avant' }],
    prompt: 'Maintenant',
    signal: new AbortController().signal,
    onEvent: (e) => events.push(e),
    fetchImpl: f.fetchImpl,
    ...extra,
  });
  return { result, events, calls: f.calls };
}

Deno.test('flux : texte au fil de l’eau, fin, jetons ; tout l’historique est renvoyé', async () => {
  const { result, events, calls } = await ask(
    'groq',
    sse(delta('Bon'), delta('jour é'), stop, { choices: [], usage: { prompt_tokens: 12, completion_tokens: 3 } }, '[DONE]'),
  );
  assertEquals(result, {});
  assertEquals(events.filter((e) => e.kind === 'delta').map((e) => (e.kind === 'delta' ? e.text : '')).join(''), 'Bonjour é');
  const final = events.at(-1);
  assert(final?.kind === 'final');
  assertEquals(final.text, 'Bonjour é');
  assertEquals(final.usage?.input_tokens, 12);
  assertEquals(final.usage?.output_tokens, 3);
  assertEquals(calls[0].url, 'https://api.groq.com/openai/v1/chat/completions');
  const body = JSON.parse(String(calls[0].init.body));
  assertEquals(body.stream, true);
  assertEquals(body.model, 'openai/gpt-oss-120b');
  assertEquals(body.messages.map((m: { role: string; content: string }) => [m.role, m.content]), [
    ['system', 'Consignes'],
    ['user', 'Avant'],
    ['assistant', 'Réponse d’avant'],
    ['user', 'Maintenant'],
  ]);
});

Deno.test('401 : message clair, sans la clé', async () => {
  const { result, calls } = await ask('groq', new Response(JSON.stringify({ error: { message: `Invalid API Key ${KEY}` } }), { status: 401 }));
  assertStringIncludes(result.error!, 'refuse la clé');
  assert(!result.error!.includes(KEY));
  assertEquals(calls.length, 1);
});

Deno.test('429 : quota gratuit, une seule demande, aucune relance', async () => {
  const { result, calls } = await ask('openrouter', new Response('{}', { status: 429 }));
  assertEquals(result.error, QUOTA_MESSAGE);
  assertEquals(calls.length, 1);
});

Deno.test('erreur annoncée au milieu du flux, et flux coupé', async () => {
  const limited = await ask('openrouter', sse(delta('Début'), { error: { code: 429, message: 'limit' } }));
  assertEquals(limited.result.error, QUOTA_MESSAGE);
  const cut = await ask('groq', sse(delta('Début')));
  assertStringIncludes(cut.result.error!, 'interrompue');
});

Deno.test('autre erreur : le détail est repris sans la clé', async () => {
  const { result } = await ask('groq', new Response(JSON.stringify({ error: { message: `boom ${KEY}` } }), { status: 500 }));
  assertStringIncludes(result.error!, 'boom ***');
  assert(!result.error!.includes(KEY));
});

Deno.test('OpenRouter : jamais un modèle sans « :free », même demandé', async () => {
  const asked = await ask('openrouter', sse(delta('ok'), stop, '[DONE]'), {
    model: 'openai/gpt-5',
    models: [{ id: 'openai/gpt-5' }, { id: 'google/gemma-4-31b-it:free' }],
  });
  assertEquals(JSON.parse(String(asked.calls[0].init.body)).model, 'google/gemma-4-31b-it:free');

  const none = await ask('openrouter', sse(), { model: 'openai/gpt-5', models: [{ id: 'openai/gpt-5' }] });
  assert(none.result.error);
  assertEquals(none.calls.length, 0);
});

const ids = (list: { id: string }[]) => list.map((m) => m.id);

const OPENROUTER_PREFERRED = [
  'nvidia/nemotron-3-ultra-550b-a55b:free',
  'google/gemma-4-31b-it:free',
  'nvidia/nemotron-3.5-lightning:free',
];

Deno.test('modèles préférés : dans l’ordre, avec un libellé lisible, seulement ceux annoncés', () => {
  assertEquals(ids(pickModels('groq', null)), ['openai/gpt-oss-120b', 'openai/gpt-oss-20b']);
  assertEquals(ids(pickModels('openrouter', null)), OPENROUTER_PREFERRED);
  assertEquals(ids(pickModels('openrouter', [...OPENROUTER_PREFERRED].reverse().concat('autre/modele:free'))), OPENROUTER_PREFERRED);
  assertEquals(ids(pickModels('groq', ['openai/gpt-oss-20b', 'autre/modele'])), ['openai/gpt-oss-20b']);
  assertEquals(pickModels('openrouter', null)[1].label, 'Gemma 4 31B (rédaction)');
});

Deno.test('remplacement : seulement des modèles de discussion, et « :free » chez OpenRouter', () => {
  const others = ['embed', 'rerank', 'whisper', 'guard', 'safeguard', 'decider', 'orpheus', 'lyria'].map((w) => `x/${w}-1:free`);
  assertEquals(ids(pickModels('openrouter', [...others, 'openai/gpt-5', 'autre/modele:free'])), ['autre/modele:free']);
  assertEquals(ids(pickModels('groq', [...others, 'autre/modele'])), ['autre/modele']);
  assertEquals(pickModels('openrouter', [...others, 'openai/gpt-5']), []);
  assertEquals(pickModels('groq', others), []);
});

Deno.test('aucun modèle de discussion gratuit : IA pas prête, message clair', () =>
  inHome(async () => {
    saveKey('openrouter', 'sk-or-v1-0123456789abcdef');
    const f = fakeFetch((url) => (url.endsWith('/key') ? Response.json({}) : Response.json({ data: [{ id: 'openai/gpt-5' }] })));
    const cfg = { engineName: 'x', claudeProfiles: [], antigravity: false, setupDone: true, auth: {} };
    const [profile] = await detectProfiles(cfg, f.fetchImpl);
    assertEquals(profile.ready, false);
    assertStringIncludes(profile.detail!, 'aucun modèle gratuit de discussion');
  }));

Deno.test('429 avec une attente courte : « réessaie dans X », sans relance ; sinon quota du jour', async () => {
  const limited = (retryAfter: string) => new Response('{}', { status: 429, headers: { 'retry-after': retryAfter } });
  const seconds = await ask('groq', limited('42'));
  assertEquals(seconds.result.error, 'Limite gratuite atteinte, réessaie dans 42 secondes.');
  assertEquals(seconds.calls.length, 1);
  assertEquals((await ask('groq', limited('125'))).result.error, 'Limite gratuite atteinte, réessaie dans 3 minutes.');
  for (const long of ['600', '86400', 'bientôt']) assertEquals((await ask('openrouter', limited(long))).result.error, QUOTA_MESSAGE);
});

Deno.test('longue discussion : seule la fin part, en commençant par un message d’Antoine', () => {
  const big = 'x'.repeat(MAX_HISTORY_CHARS - 10);
  const kept = trimHistory([
    { role: 'user', content: 'vieux' },
    { role: 'assistant', content: big },
    { role: 'user', content: 'récent' },
    { role: 'assistant', content: 'oui' },
  ]);
  assertEquals(kept.map((m) => m.content), ['récent', 'oui']);
});

Deno.test('les clés Groq et OpenRouter sont masquées dans les journaux', () => {
  const text = redact(`clé ${KEY} et sk-or-v1-0123456789abcdef`);
  assertEquals(text, 'clé *** et ***');
});

// ---------------------------------------------------------------------------
// Ajout et retrait depuis l'app
// ---------------------------------------------------------------------------

function command(kind: EngineCommand['kind'], profile_id = 'groq'): EngineCommand {
  return {
    id: 'cmd',
    owner_id: 'u',
    engine_id: 'e',
    kind,
    profile_id,
    status: 'pending',
    url: null,
    code: null,
    message: null,
    created_at: '',
    updated_at: '',
  };
}

/** Comme l'app : envoie la clé quand le moteur la demande (« waiting_code » sans lien). */
function appStore(typedKey: string) {
  const row = command('add_ai');
  const history: CommandPatch[] = [];
  const store: CommandStore = {
    claim: () => Promise.resolve(true),
    update: (_id, patch) => {
      history.push(patch);
      Object.assign(row, patch);
      if (patch.status === 'waiting_code') setTimeout(() => (row.code = typedKey), 20);
      return Promise.resolve();
    },
    read: () => Promise.resolve({ status: row.status, code: row.code }),
  };
  return { row, history, store };
}

function commandDeps(store: CommandStore, fetchImpl: typeof fetch) {
  const logs: string[] = [];
  let profiles: EngineProfile[] = [];
  const cfg = { engineName: 'x', claudeProfiles: [], antigravity: false, setupDone: true, auth: {} };
  return {
    logs,
    deps: {
      store,
      profiles: () => profiles,
      redetect: async () => (profiles = await detectProfiles(cfg, fetchImpl)),
      loginSpec: () => null,
      logout: () => Promise.reject(new Error('ne doit pas être appelé')),
      restart: () => {},
      log: (m: string) => logs.push(m),
      codePollMs: 5,
      keyTimeoutMs: 500,
      fetchImpl,
    },
  };
}

const groqApi = (url: string) =>
  url.endsWith('/models') ? Response.json({ data: [{ id: 'openai/gpt-oss-120b' }, { id: 'openai/gpt-oss-20b' }] }) : new Response('', { status: 404 });

Deno.test('ajout : clé effacée de la commande, rangée en 600, jamais journalisée ; puis retrait', () =>
  inHome(async () => {
    const m = appStore(`  ${KEY}\n`);
    const { deps, logs } = commandDeps(m.store, fakeFetch(groqApi).fetchImpl);
    await processCommand(command('add_ai'), deps);

    assertEquals(m.history.map((h) => h.status), ['waiting_code', 'code_sent', 'done']);
    // Effacée dès la lecture, avant la vérification.
    assertEquals(m.history[1].code, null);
    assertEquals(m.row.code, null);
    assertEquals(readKey('groq'), KEY);
    if (Deno.build.os !== 'windows') assertEquals(Deno.statSync(keyPath('groq')).mode! & 0o777, 0o600);
    assert(!JSON.stringify([m.history, logs, deps.profiles()]).includes(KEY));
    assertEquals(deps.profiles().map((p) => [p.id, p.label, p.ready]), [['groq', 'Groq', true]]);

    const out = appStore('');
    await processCommand(command('logout'), { ...deps, store: out.store });
    assertEquals(out.history.at(-1)?.status, 'done');
    assertEquals(readKey('groq'), null);
    assertEquals(deps.profiles(), []);
  }));

Deno.test('clé refusée : erreur claire, rien d’enregistré, clé effacée de la commande', () =>
  inHome(async () => {
    const m = appStore(KEY);
    const { deps, logs } = commandDeps(m.store, fakeFetch(() => new Response('', { status: 401 })).fetchImpl);
    await processCommand(command('add_ai'), deps);
    assertEquals(m.row.status, 'error');
    assertStringIncludes(m.row.message!, 'refuse cette clé');
    assertEquals(m.row.code, null);
    assertEquals(readKey('groq'), null);
    assert(!JSON.stringify([m.history, logs]).includes(KEY));
  }));

Deno.test('OpenRouter : la clé est vérifiée par GET /key (GET /models est public)', () =>
  inHome(async () => {
    const m = appStore('sk-or-v1-mauvaise0123456789');
    const f = fakeFetch((url) => (url.endsWith('/key') ? new Response('', { status: 401 }) : Response.json({ data: [] })));
    await processCommand(command('add_ai', 'openrouter'), commandDeps(m.store, f.fetchImpl).deps);
    assertEquals(f.calls[0].url, 'https://openrouter.ai/api/v1/key');
    assertEquals(m.row.status, 'error');
  }));

Deno.test('IA pas encore disponible : refusée sans demander de clé', () =>
  inHome(async () => {
    const m = appStore(KEY);
    await processCommand(command('add_ai', 'mistral'), commandDeps(m.store, fakeFetch(groqApi).fetchImpl).deps);
    assertEquals(m.history.map((h) => h.status), ['error']);
  }));

// ---------------------------------------------------------------------------
// Dans une discussion
// ---------------------------------------------------------------------------

const groq: EngineProfile = { id: 'groq', tool: 'groq', label: 'Groq', ready: true, models: [{ id: 'openai/gpt-oss-120b', label: 'gpt-oss-120b' }] };

function msg(id: string, role: 'user' | 'assistant', content: string, at: number): ChatMessage {
  return {
    id,
    owner_id: 'u',
    chat_id: 'c',
    role,
    content,
    status: 'done',
    engine_id: null,
    profile_id: null,
    model: null,
    error: null,
    usage: null,
    attachments: [],
    notice: null,
    kind: 'text',
    chantier_id: null,
    actions: [],
    created_at: new Date(1_700_000_000_000 + at * 1000).toISOString(),
    updated_at: '',
  };
}

async function discussion(kind: string | undefined, runTool: (req: ToolRequest) => Promise<{ error?: string }>) {
  const history = [msg('1', 'user', 'Un', 1), msg('2', 'assistant', 'Deux', 2), msg('3', 'user', 'Trois', 3)];
  const job = { ...msg('4', 'assistant', '', 4), status: 'running' as const, profile_id: 'groq' };
  const updates: MessagePatch[] = [];
  const chat: ChatInfo = { id: 'c', project_id: null, system_context: 'Projet', sessions: {}, kind };
  const store: JobStore = {
    loadChat: () => Promise.resolve(chat),
    loadHistory: () => Promise.resolve(history),
    updateMessage: (_id, patch) => (updates.push(patch), Promise.resolve()),
    saveSession: () => Promise.resolve(),
    saveQuota: () => Promise.resolve(),
    downloadAttachment: () => Promise.reject(new Error('aucune')),
  };
  const outcome = await processJob(job, { store, profiles: () => [groq], runTool, workspace: () => '/tmp/x' }, new AbortController().signal);
  return { outcome, updates };
}

Deno.test('discussion libre : la réponse s’écrit avec tout l’historique', () =>
  inHome(async () => {
    saveKey('groq', KEY);
    const f = fakeFetch(() => sse(delta('Quatre'), stop, '[DONE]'));
    const { outcome, updates } = await discussion('free', createToolRunner(undefined, undefined, f.fetchImpl));
    assertEquals(outcome, 'done');
    assertEquals(updates.at(-1)?.content, 'Quatre');
    const messages = JSON.parse(String(f.calls[0].init.body)).messages;
    assertEquals(messages.slice(1).map((m: { content: string }) => m.content), ['Un', 'Deux', 'Trois']);
    assertStringIncludes(messages[0].content, 'Projet');
  }));

Deno.test('Master et chantiers : jamais une IA gratuite', async () => {
  for (const kind of ['master', 'worker', 'pilot']) {
    const { outcome } = await discussion(kind, () => Promise.reject(new Error('ne doit pas être lancé')));
    assertEquals(outcome, 'error', kind);
  }
});
