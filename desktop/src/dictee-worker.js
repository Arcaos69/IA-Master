// Worker de la dictée locale (application PC) : transcrit l'audio avec Whisper, sur le PC, via transformers.js.
// Copié dans ressources/web/dictee/ avec transformers.min.js et les fichiers wasm (voir scripts/preparer.js) ;
// l'application le lance par son adresse, sans jamais importer transformers.js dans son propre code.
//
// Messages reçus : { type: 'transcribe', id, audio: Float32Array (mono, 16 kHz) }
// Messages envoyés : { type: 'progress', id, percent } | { type: 'result', id, text } | { type: 'error', id, kind: 'download' | 'transcribe' }
import { env, pipeline } from './transformers.min.js';

import { chooseDictationModel, downloadPercent, fallbackPlan } from './dictee-modele.mjs';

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
let loadedId = null;
let loading = null;
let webgpuFailed = false;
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

/** Le pipeline du modèle demandé (gardé tant que le modèle ne change pas). */
async function getTranscriber(model) {
  if (transcriber && loadedId === model.id) return transcriber;
  loading ??= load(model)
    .then((pipe) => {
      transcriber = pipe;
      loadedId = model.id;
      return pipe;
    })
    .finally(() => {
      loading = null; // en cas d'échec, on pourra réessayer au prochain enregistrement
    });
  return loading;
}

/** Journal technique pour le diagnostic : jamais montré à l'utilisateur. */
function logFailure(stage, model, error) {
  console.error(`Dictée : ${stage} impossible (${model.id}, ${model.device}) : ${error?.message ?? String(error)}`);
}

async function handle({ id, audio }) {
  currentId = id;
  // Si WebGPU a déjà échoué pendant cette session, on ne le réessaie plus.
  let model = chooseDictationModel({ webgpu: !webgpuFailed && (await hasWebGpu()) });
  for (;;) {
    let stage = 'chargement du modèle';
    let kind = 'download';
    try {
      const pipe = await getTranscriber(model);
      stage = 'transcription';
      kind = 'transcribe';
      const out = await pipe(audio, { language: 'french', task: 'transcribe', chunk_length_s: 30, stride_length_s: 5 });
      const text = (Array.isArray(out) ? out.map((o) => o.text).join(' ') : out.text) ?? '';
      self.postMessage({ type: 'result', id, text: text.trim() });
      return;
    } catch (error) {
      logFailure(stage, model, error);
      const next = fallbackPlan(model, error);
      if (!next) {
        self.postMessage({ type: 'error', id, kind });
        return;
      }
      // WebGPU a échoué : repli sur wasm (whisper-base q8), même transcription, sans rien demander.
      webgpuFailed = true;
      transcriber = null;
      loadedId = null;
      model = next;
    }
  }
}

// Une dictée à la fois : les suivantes attendent (et profitent du modèle déjà chargé).
let queue = Promise.resolve();
self.onmessage = ({ data }) => {
  if (data?.type !== 'transcribe') return;
  queue = queue.then(() => handle(data)).catch((error) => console.error('Dictée : erreur inattendue :', error?.message ?? String(error)));
};
