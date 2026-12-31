// Voix de l'app Android : le moteur reçoit une demande, envoie l'audio à Whisper (Groq), rend le texte et efface
// l'audio. Indépendant des réponses d'IA et des chantiers : rien ne les attend. La clé reste ici, et les journaux ne
// contiennent ni audio, ni texte dicté, ni clé, ni détail d'erreur (il pourrait les citer).
import {
  cleanTranscription,
  TRANSCRIPTION_PROMPT,
  TRANSCRIPTIONS_BUCKET,
  type TranscriptionErrorCode,
  type TranscriptionRequest,
} from '@ia-master/core';

import { readKey } from './api-keys.ts';
import type { Db } from './supabase.ts';
import { retryAfterSeconds } from './tools/openai.ts';

const GROQ_URL = 'https://api.groq.com/openai/v1/audio/transcriptions';
const MODEL = 'whisper-large-v3';
/** Un peu plus que l'attente de l'app (6 s), qui annule elle-même sa demande avant. */
const GROQ_TIMEOUT_MS = 8_000;
/** Relève de secours si Realtime se tait. */
const POLL_MS = 3_000;
/** Base pas encore migrée (ou injoignable) : on réessaie moins souvent. */
const BACKOFF_MS = 60_000;
const CLEANUP_MS = 10 * 60_000;
/** Restes (coupure, annulation) effacés au-delà d'une heure. */
export const LEFTOVER_MS = 60 * 60_000;
/** Une demande plus vieille n'est plus attendue par personne : rien n'est envoyé à Groq. */
const EXPIRED_MS = 60_000;

type Row = Pick<TranscriptionRequest, 'id' | 'audio_path' | 'status' | 'created_at'>;
export type TranscriptionResult =
  | { status: 'done'; text: string }
  | { status: 'error'; error_code: TranscriptionErrorCode; retry_after?: number | null };

export type TranscriptionStore = {
  /** Demandes de ce moteur dans un de ces états. */
  list: (statuses: Row['status'][]) => Promise<Row[]>;
  /** pending → running ; false si la demande a été prise ou annulée entre-temps. */
  claim: (id: string) => Promise<boolean>;
  /** Écrit le résultat, seulement si la demande est toujours en cours. */
  finish: (id: string, result: TranscriptionResult) => Promise<void>;
  remove: (id: string) => Promise<void>;
  download: (path: string) => Promise<Uint8Array<ArrayBuffer>>;
  removeAudio: (paths: string[]) => Promise<void>;
  /** Efface les demandes et les fichiers plus anciens que `before`. */
  cleanup: (before: Date) => Promise<void>;
};

class Failure extends Error {
  constructor(
    readonly code: TranscriptionErrorCode,
    readonly retryAfter: number | null = null,
  ) {
    super(code);
  }
}

export function createTranscriber(o: {
  store: TranscriptionStore;
  log: (msg: string) => void;
  readKey?: () => string | null;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  now?: () => number;
}) {
  const { store, log } = o;
  const key = o.readKey ?? (() => readKey('groq'));
  const fetchImpl = o.fetchImpl ?? fetch;
  const now = o.now ?? Date.now;
  const running = new Map<string, { ctrl: AbortController; done: Promise<void> }>();
  let stopped = false;

  const callGroq = async (audio: Uint8Array<ArrayBuffer>, secret: string, cancel: AbortSignal): Promise<string> => {
    const form = new FormData();
    form.set('file', new Blob([audio], { type: 'audio/wav' }), 'phrase.wav');
    form.set('model', MODEL);
    form.set('language', 'fr');
    form.set('temperature', '0');
    form.set('response_format', 'verbose_json');
    form.set('prompt', TRANSCRIPTION_PROMPT);
    const timeout = AbortSignal.timeout(o.timeoutMs ?? GROQ_TIMEOUT_MS);
    try {
      const res = await fetchImpl(GROQ_URL, {
        method: 'POST',
        headers: { Authorization: `Bearer ${secret}` },
        body: form,
        signal: AbortSignal.any([cancel, timeout]),
      });
      if (!res.ok) {
        await res.body?.cancel();
        if (res.status === 401 || res.status === 403) throw new Failure('bad_key');
        if (res.status === 413) throw new Failure('too_large');
        if (res.status === 429) throw new Failure('rate_limit', retryAfterSeconds(res.headers.get('retry-after')));
        throw new Failure('failed');
      }
      return cleanTranscription(await res.json());
    } catch (e) {
      if (e instanceof Failure) throw e;
      throw new Failure(timeout.aborted ? 'timeout' : 'failed');
    }
  };

  const transcribe = async (row: Row, ctrl: AbortController) => {
    const started = now();
    let result: TranscriptionResult;
    try {
      const secret = key();
      if (!secret) throw new Failure('no_key');
      if (started - Date.parse(row.created_at) > EXPIRED_MS) throw new Failure('timeout');
      const audio = await store.download(row.audio_path);
      if (ctrl.signal.aborted) throw new Failure('failed');
      result = { status: 'done', text: await callGroq(audio, secret, ctrl.signal) };
    } catch (e) {
      const failure = e instanceof Failure ? e : new Failure('failed');
      result = { status: 'error', error_code: failure.code, retry_after: failure.retryAfter };
    } finally {
      // Succès, échec ou annulation : l'audio ne reste pas sur le serveur.
      await store.removeAudio([row.audio_path]).catch(() => log('Transcription : audio pas encore effacé, le nettoyage s’en chargera.'));
    }
    await store.finish(row.id, result).catch(() => log('Transcription : résultat non enregistré.'));
    log(result.status === 'done' ? `Transcription faite en ${now() - started} ms.` : `Transcription impossible (${result.error_code}).`);
  };

  const start = (row: Row): Promise<void> => {
    const current = running.get(row.id);
    if (current) return current.done;
    if (stopped) return Promise.resolve();
    const ctrl = new AbortController();
    const done = (async () => {
      if (await store.claim(row.id)) await transcribe(row, ctrl);
    })()
      .catch(() => log('Transcription : demande illisible.'))
      .finally(() => running.delete(row.id));
    running.set(row.id, { ctrl, done });
    return done;
  };

  /** Annulée par l'app : l'envoi en cours est coupé, l'audio et la demande sont effacés. */
  const cancel = async (row: Row) => {
    const current = running.get(row.id);
    current?.ctrl.abort();
    await current?.done;
    await store.removeAudio([row.audio_path]);
    await store.remove(row.id);
  };

  const handle = (row: Row): Promise<void> => {
    if (row.status === 'pending') return start(row);
    if (row.status === 'cancelled') return cancel(row).catch(() => log('Transcription : annulation non terminée.'));
    return Promise.resolve();
  };

  return {
    handle,
    /** Lève si la base ne répond pas (l'appelant espace alors les essais). */
    async poll() {
      await Promise.all((await store.list(['pending', 'cancelled'])).map(handle));
    },
    /** Au démarrage : une demande restée « en cours » a perdu son moteur, on la clôt et on efface son audio. */
    async recover() {
      for (const row of await store.list(['running'])) {
        if (running.has(row.id)) continue;
        await store.removeAudio([row.audio_path]);
        await store.finish(row.id, { status: 'error', error_code: 'failed' });
      }
    },
    cleanup: () => store.cleanup(new Date(now() - LEFTOVER_MS)),
    async stop() {
      stopped = true;
      const all = [...running.values()];
      all.forEach((r) => r.ctrl.abort());
      await Promise.all(all.map((r) => r.done));
    },
  };
}

export function supabaseTranscriptionStore(db: Db, engineId: string): TranscriptionStore {
  const table = () => db.from('transcription_requests');
  const bucket = () => db.storage.from(TRANSCRIPTIONS_BUCKET);
  const check = <T extends { error: unknown }>(res: T): T => {
    if (res.error) throw new Error('Transcriptions : base ou stockage indisponible.');
    return res;
  };
  const removeAudio = async (paths: string[]) => {
    if (paths.length) check(await bucket().remove(paths));
  };
  return {
    list: async (statuses) =>
      check(await table().select('id, audio_path, status, created_at').eq('engine_id', engineId).in('status', statuses)).data ?? [],
    claim: async (id) =>
      !!check(await table().update({ status: 'running' }).eq('id', id).eq('status', 'pending').select('id')).data?.length,
    finish: async (id, result) => void check(await table().update(result).eq('id', id).eq('status', 'running')),
    remove: async (id) => void check(await table().delete().eq('id', id)),
    download: async (path) => new Uint8Array(await check(await bucket().download(path)).data!.arrayBuffer()),
    removeAudio,
    cleanup: async (before) => {
      // La session du moteur est celle d'Antoine : les règles de la base limitent ces effacements à son compte.
      check(await table().delete().lt('created_at', before.toISOString()));
      const engine = check(await db.from('engines').select('owner_id').eq('id', engineId).single());
      const owner = engine.data!.owner_id;
      const files = check(await bucket().list(owner, { limit: 1000, sortBy: { column: 'created_at', order: 'asc' } })).data ?? [];
      await removeAudio(files.filter((f) => f.created_at && Date.parse(f.created_at) < before.getTime()).map((f) => `${owner}/${f.name}`));
    },
  };
}

export function startTranscriptions(o: { db: Db; engineId: string; log: (msg: string) => void }): { stop: () => Promise<void> } {
  const { db, engineId, log } = o;
  const transcriber = createTranscriber({ store: supabaseTranscriptionStore(db, engineId), log });
  let pausedUntil = 0;
  let warned = false;
  const attempt = async (work: () => Promise<void>) => {
    try {
      await work();
    } catch {
      pausedUntil = Date.now() + BACKOFF_MS;
      if (!warned) log('Voix : transcription indisponible pour le moment (base à mettre à jour ?).');
      warned = true;
    }
  };
  const poll = () => {
    if (Date.now() >= pausedUntil) void attempt(transcriber.poll);
  };
  const cleanup = () => void attempt(transcriber.cleanup);

  const channel = db
    .channel(`transcriptions-${engineId}`)
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'transcription_requests', filter: `engine_id=eq.${engineId}` },
      (payload) => {
        const row = payload.new as Partial<TranscriptionRequest> | undefined;
        if (row?.id && row.audio_path) void transcriber.handle(row as TranscriptionRequest);
      },
    )
    .subscribe();
  const timers = [setInterval(poll, POLL_MS), setInterval(cleanup, CLEANUP_MS)];
  void attempt(transcriber.recover).then(poll);
  cleanup();

  return {
    async stop() {
      timers.forEach(clearInterval);
      await transcriber.stop();
      await db.removeChannel(channel);
    },
  };
}
