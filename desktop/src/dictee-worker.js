// Worker de la dictée locale (application PC) : transcrit l'audio avec Whisper, sur le PC, via transformers.js.
// Copié dans ressources/web/dictee/ avec transformers.min.js et les fichiers wasm (voir scripts/preparer.js) ;
// l'application le lance par son adresse, sans jamais importer transformers.js dans son propre code.
//
// Messages reçus : { type: 'transcribe', id, audio: Float32Array (mono, 16 kHz) }
// Messages envoyés : { type: 'progress', id, percent } | { type: 'result', id, text } | { type: 'error', id, kind: 'download' | 'transcribe' }
import { env, pipeline } from './transformers.min.js';

import { chooseDictationModel, downloadPercent, fallbackModel } from './dictee-modele.mjs';

const base = new URL('./', import.meta.url).href;

// Tout est local sauf le modèle : les wasm viennent de /dictee/ (pas de CDN), le modèle de huggingface.co
// puis du Cache Storage (hors ligne ensuite).
env.allowLocalModels = false;
env.useBrowserCache = true;
// Sans cela, transformers.js recharge la « factory » wasm par une adresse blob:, que la CSP de l'app refuse.
env.useWasmCache = false;
env.backends.onnx.wasm.wasmPaths = {
  mjs: `${base}ort-wasm-simd-threaded.asyncify.mjs`,
  wasm: `${base}ort-wasm-simd-threaded.asyncify.wasm`,
};
env.backends.onnx.wasm.numThreads = 1;

let transcriber = null;
let loading = null;
let currentId = 0;

async function hasWebGpu() {
  try {
    return Boolean(navigator.gpu && (await navigator.gpu.requestAdapter()));
  } catch {
    return false;
  }
}

function load(model) {
  return pipeline('automatic-speech-recognition', model.id, {
    device: model.device,
    dtype: model.dtype,
    progress_callback: (event) => {
      const percent = downloadPercent(event);
      if (percent !== null) self.postMessage({ type: 'progress', id: currentId, percent });
    },
  });
}

function getTranscriber() {
  loading ??= (async () => {
    const first = chooseDictationModel({ webgpu: await hasWebGpu() });
    try {
      transcriber = await load(first);
    } catch (error) {
      if (first.device !== 'webgpu') throw error;
      transcriber = await load(fallbackModel()); // WebGPU annoncé mais inutilisable : repli sur le processeur
    }
    return transcriber;
  })().catch((error) => {
    loading = null; // on pourra réessayer au prochain enregistrement
    throw error;
  });
  return loading;
}

self.onmessage = async ({ data }) => {
  if (data?.type !== 'transcribe') return;
  const { id, audio } = data;
  currentId = id;
  let pipe;
  try {
    pipe = await getTranscriber();
  } catch (error) {
    console.warn('Dictée : chargement du modèle impossible', error);
    self.postMessage({ type: 'error', id, kind: 'download' });
    return;
  }
  try {
    const out = await pipe(audio, { language: 'french', task: 'transcribe', chunk_length_s: 30, stride_length_s: 5 });
    const text = (Array.isArray(out) ? out.map((o) => o.text).join(' ') : out.text) ?? '';
    self.postMessage({ type: 'result', id, text: text.trim() });
  } catch (error) {
    console.warn('Dictée : transcription impossible', error);
    self.postMessage({ type: 'error', id, kind: 'transcribe' });
  }
};
