// Dictée de l'application PC : on enregistre le micro (mono, 16 kHz), puis un worker Whisper local transcrit.
// Aucun import de transformers.js ici : le worker est appelé seulement par son adresse, servie par l'application PC
// (desktop/scripts/preparer.js la copie dans /dictee/). Le site web et Android n'embarquent donc rien de tout cela.
import {
  DICTATION_MAX_SAMPLES,
  DICTATION_SAMPLE_RATE,
  concatSamples,
  resampleTo16k,
  type DictationFailure,
} from '@ia-master/core';

export type Recorder = {
  /** Arrête le micro et rend l'audio mono à 16 kHz. */
  finish(): Float32Array;
  /** Arrête le micro et jette l'audio. */
  discard(): void;
};

/** Ouvre le micro (peut lever NotAllowedError, NotFoundError…). `onLimit` : les 2 minutes sont atteintes. */
export async function startRecorder(onLevel: (level: number) => void, onLimit: () => void): Promise<Recorder> {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
  });
  const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  let audio: AudioContext;
  try {
    audio = new Ctx({ sampleRate: DICTATION_SAMPLE_RATE });
  } catch {
    audio = new Ctx(); // fréquence imposée par le matériel : on rééchantillonne à la fin
  }
  const chunks: Float32Array[] = [];
  let count = 0;
  let open = true;
  let limitSent = false;
  const maxSamples = Math.round((DICTATION_MAX_SAMPLES / DICTATION_SAMPLE_RATE) * audio.sampleRate);

  const source = audio.createMediaStreamSource(stream);
  const processor = audio.createScriptProcessor(4096, 1, 1);
  const mute = audio.createGain();
  mute.gain.value = 0; // le processeur doit être relié à la sortie pour tourner, sans qu'on s'entende
  processor.onaudioprocess = (e) => {
    if (!open) return;
    const data = e.inputBuffer.getChannelData(0);
    const room = maxSamples - count;
    const piece = data.slice(0, Math.max(0, room));
    chunks.push(piece);
    count += piece.length;
    let sum = 0;
    for (const v of piece) sum += v * v;
    onLevel(Math.min(1, Math.sqrt(sum / Math.max(1, piece.length)) * 5));
    if (count >= maxSamples && !limitSent) {
      limitSent = true;
      onLimit();
    }
  };
  source.connect(processor);
  processor.connect(mute);
  mute.connect(audio.destination);

  const close = () => {
    open = false;
    processor.onaudioprocess = null;
    source.disconnect();
    processor.disconnect();
    stream.getTracks().forEach((t) => t.stop());
    audio.close().catch(() => {});
    onLevel(0);
  };
  return {
    finish() {
      const all = concatSamples(chunks);
      const rate = audio.sampleRate;
      close();
      return resampleTo16k(all, rate);
    },
    discard: close,
  };
}

type WorkerReply =
  | { type: 'progress'; id: number; percent: number }
  | { type: 'result'; id: number; text: string }
  | { type: 'error'; id: number; kind: 'download' | 'transcribe' };

let worker: Worker | null = null;
let nextId = 0;
const waiting = new Map<number, { onProgress: (percent: number) => void; done: (r: { text: string } | { failure: DictationFailure }) => void }>();

function getWorker(): Worker {
  if (worker) return worker;
  const w = new Worker('/dictee/dictee-worker.js', { type: 'module' });
  w.onmessage = (e: MessageEvent<WorkerReply>) => {
    const m = e.data;
    const job = waiting.get(m.id);
    if (!job) return; // travail annulé entre-temps
    if (m.type === 'progress') job.onProgress(m.percent);
    else {
      waiting.delete(m.id);
      job.done(m.type === 'result' ? { text: m.text } : { failure: m.kind });
    }
  };
  w.onerror = () => {
    // Le worker n'a pas pu démarrer (fichier absent, module refusé) : on le jette pour réessayer plus tard.
    worker = null;
    for (const [id, job] of waiting) {
      waiting.delete(id);
      job.done({ failure: 'unavailable' });
    }
  };
  worker = w;
  return w;
}

/** Envoie l'audio au worker. Renvoie de quoi annuler (le résultat est alors ignoré ; le modèle reste en cache). */
export function transcribe(
  samples: Float32Array,
  onProgress: (percent: number) => void,
  done: (r: { text: string } | { failure: DictationFailure }) => void,
): () => void {
  const id = ++nextId;
  try {
    const w = getWorker();
    waiting.set(id, { onProgress, done });
    w.postMessage({ type: 'transcribe', id, audio: samples }, [samples.buffer]);
  } catch {
    waiting.delete(id);
    done({ failure: 'unavailable' });
  }
  return () => {
    waiting.delete(id);
  };
}
