// Transcription de la voix : faux dépôt et faux Groq (aucun appel réel).
import type { TranscriptionRequest } from '@ia-master/core';
import { assert, assertEquals } from 'jsr:@std/assert@1';

import { createTranscriber, type TranscriptionResult, type TranscriptionStore } from '../src/transcription.ts';
import { detectApiProfile } from '../src/tools/openai.ts';

const KEY = 'gsk_fausse_cle_de_test_123456';
const TEXT = 'Lance le chantier sur Supabase';
const PATH = 'compte/phrase.wav';

const request = (patch: Partial<TranscriptionRequest> = {}) =>
  ({ id: 'd1', audio_path: PATH, status: 'pending', created_at: new Date().toISOString(), ...patch }) as TranscriptionRequest;

function memory(row = request()) {
  const state = { row, result: null as TranscriptionResult | null, files: new Set([PATH]), removed: false };
  const store: TranscriptionStore = {
    list: async (statuses) => (!state.removed && statuses.includes(state.row.status) ? [{ ...state.row }] : []),
    claim: async () => {
      if (state.row.status !== 'pending') return false;
      state.row.status = 'running';
      return true;
    },
    finish: async (_id, result) => {
      if (state.row.status !== 'running') return;
      state.row.status = result.status;
      state.result = result;
    },
    remove: async () => void (state.removed = true),
    download: async () => new Uint8Array([1, 2, 3]),
    removeAudio: async (paths) => paths.forEach((p) => state.files.delete(p)),
    cleanup: async () => {},
  };
  return { state, store };
}

const groqAnswer = () =>
  Response.json({ text: TEXT, segments: [{ text: TEXT, no_speech_prob: 0.01, avg_logprob: -0.2, compression_ratio: 1.1 }] });

type FakeFetch = (url: string, init: RequestInit) => Promise<Response>;

/** Faux Groq qui ne répond jamais : seul l'abandon le fait sortir. */
const silent: FakeFetch = (_url, init) =>
  new Promise((_resolve, reject) => init.signal!.addEventListener('abort', () => reject(new DOMException('abandon', 'AbortError'))));

async function run(fetchImpl: FakeFetch, o: { key?: string | null; row?: TranscriptionRequest; timeoutMs?: number } = {}) {
  const { state, store } = memory(o.row);
  const logs: string[] = [];
  const calls: { url: string; init: RequestInit }[] = [];
  const transcriber = createTranscriber({
    store,
    log: (m) => logs.push(m),
    readKey: () => (o.key === undefined ? KEY : o.key),
    fetchImpl: ((url: string, init: RequestInit) => {
      calls.push({ url, init });
      return fetchImpl(url, init);
    }) as typeof fetch,
    timeoutMs: o.timeoutMs,
  });
  await transcriber.poll();
  assertEquals(state.files.size, 0, 'audio effacé');
  const journal = logs.join('\n');
  assert(!journal.includes(KEY) && !journal.includes(TEXT), 'ni clé ni texte dans les journaux');
  return { state, calls, transcriber };
}

Deno.test('succès : modèle, français, verbose_json, texte rendu, audio effacé', async () => {
  const { state, calls } = await run(async () => groqAnswer());
  assertEquals(state.result, { status: 'done', text: TEXT });
  assertEquals(calls[0].url, 'https://api.groq.com/openai/v1/audio/transcriptions');
  assertEquals(calls[0].init.method, 'POST');
  const form = calls[0].init.body as FormData;
  assertEquals(
    ['model', 'language', 'temperature', 'response_format'].map((k) => form.get(k)),
    ['whisper-large-v3', 'fr', '0', 'verbose_json'],
  );
  assert(String(form.get('prompt')).includes('Supabase'));
});

Deno.test('erreurs de Groq : codes simples, une seule tentative', async () => {
  const cases = [
    [401, 'bad_key', null],
    [413, 'too_large', null],
    [429, 'rate_limit', 30],
    [500, 'failed', null],
  ] as const;
  for (const [status, code, wait] of cases) {
    const headers: Record<string, string> = status === 429 ? { 'retry-after': '30' } : {};
    // Le corps d'erreur cite la clé et le texte : rien ne doit en ressortir.
    const { state, calls } = await run(async () => new Response(`${KEY} ${TEXT}`, { status, headers }));
    assertEquals(state.result, { status: 'error', error_code: code, retry_after: wait });
    assertEquals(calls.length, 1);
  }
});

Deno.test('erreur réseau qui cite la clé : code « failed », rien dans les journaux', async () => {
  const { state } = await run(() => Promise.reject(new TypeError(`invalid header Bearer ${KEY}`)));
  assertEquals(state.result, { status: 'error', error_code: 'failed', retry_after: null });
});

Deno.test('délai dépassé', async () => {
  const { state } = await run(silent, { timeoutMs: 20 });
  assertEquals(state.result, { status: 'error', error_code: 'timeout', retry_after: null });
});

Deno.test('clé absente, ou demande trop ancienne : Groq n’est pas appelé, l’audio est effacé', async () => {
  const noKey = await run(async () => groqAnswer(), { key: null });
  assertEquals(noKey.state.result, { status: 'error', error_code: 'no_key', retry_after: null });
  assertEquals(noKey.calls.length, 0);
  const old = await run(async () => groqAnswer(), { row: request({ created_at: new Date(Date.now() - 5 * 60_000).toISOString() }) });
  assertEquals(old.calls.length, 0);
});

Deno.test('annulation : l’envoi est coupé, l’audio et la demande sont effacés', async () => {
  const { state, store } = memory();
  let sent: () => void = () => {};
  const started = new Promise<void>((resolve) => (sent = resolve));
  let signal: AbortSignal | undefined;
  const transcriber = createTranscriber({
    store,
    log: () => {},
    readKey: () => KEY,
    fetchImpl: ((url: string, init: RequestInit) => {
      signal = init.signal!;
      sent();
      return silent(url, init);
    }) as typeof fetch,
  });
  const work = transcriber.handle(request());
  await started;
  state.row.status = 'cancelled';
  await transcriber.handle(request({ status: 'cancelled' }));
  await work;
  assert(signal!.aborted);
  assertEquals([state.files.size, state.removed, state.result], [0, true, null]);
});

Deno.test('demande restée en cours après un redémarrage : close et audio effacé', async () => {
  const { state, store } = memory(request({ status: 'running' }));
  await createTranscriber({ store, log: () => {}, readKey: () => KEY }).recover();
  assertEquals([state.files.size, state.result], [0, { status: 'error', error_code: 'failed' }]);
});

Deno.test('profil : seul Groq annonce la transcription, refusée avec la clé', async () => {
  const answer = (status: number) => (async () => Response.json({ data: [] }, { status })) as typeof fetch;
  assertEquals((await detectApiProfile('groq', KEY, answer(200))).transcription, true);
  assertEquals((await detectApiProfile('groq', KEY, answer(401))).transcription, false);
  assertEquals((await detectApiProfile('openrouter', KEY, answer(200))).transcription, undefined);
});
