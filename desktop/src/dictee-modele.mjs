// Choix du modèle de dictée et calcul de la progression : fonctions pures, partagées par le worker
// (dictee-worker.js) et les tests. Module ESM : le worker le charge tel quel depuis /dictee/.

const HUB = 'onnx-community';

/**
 * Modèle Whisper multilingue selon la machine.
 * - WebGPU : whisper-small (meilleur, ~300 Mo), en q4 (MatMulNBits, géré par WebGPU ; le q8 entier ne l'est pas).
 * - wasm   : whisper-base (~80 Mo), en q8 (rapide sur processeur).
 */
export function chooseDictationModel({ webgpu }) {
  if (webgpu) {
    return {
      id: `${HUB}/whisper-small`,
      device: 'webgpu',
      dtype: { encoder_model: 'q4', decoder_model_merged: 'q4' },
    };
  }
  return { id: `${HUB}/whisper-base`, device: 'wasm', dtype: 'q8' };
}

/** Modèle de repli quand WebGPU est annoncé mais ne démarre pas. */
export const fallbackModel = () => chooseDictationModel({ webgpu: false });

/**
 * Que faire après un échec ? Le modèle WebGPU qui échoue (chargement ou transcription) est remplacé par le
 * modèle wasm, et la même transcription est réessayée. Renvoie ce modèle, ou null : pas de repli possible
 * (déjà sur wasm, ou pas d'erreur) → l'erreur est rendue telle quelle.
 */
export function fallbackPlan(model, error) {
  if (error === undefined || error === null) return null;
  if (!model || model.device !== 'webgpu') return null;
  return fallbackModel();
}

/** Pourcentage global (0-100, entier) d'un message de progression de transformers.js, ou null s'il n'en porte pas. */
export function downloadPercent(event) {
  if (!event || event.status !== 'progress_total') return null;
  const p = Number(event.progress);
  if (!Number.isFinite(p)) return null;
  return Math.min(100, Math.max(0, Math.round(p)));
}
