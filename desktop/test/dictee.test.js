const assert = require('node:assert/strict');
const { test } = require('node:test');

// Le module du worker est de l'ESM : import dynamique depuis ce test CommonJS.
const modele = import('../src/dictee-modele.mjs');

test('dictée : WebGPU → whisper-small en q4, sinon whisper-base en q8 sur wasm', async () => {
  const { chooseDictationModel, fallbackModel } = await modele;
  assert.deepEqual(chooseDictationModel({ webgpu: true }), {
    id: 'onnx-community/whisper-small',
    device: 'webgpu',
    dtype: { encoder_model: 'q4', decoder_model_merged: 'q4' },
  });
  assert.deepEqual(chooseDictationModel({ webgpu: false }), {
    id: 'onnx-community/whisper-base',
    device: 'wasm',
    dtype: 'q8',
  });
  assert.deepEqual(fallbackModel(), chooseDictationModel({ webgpu: false }));
});

test('dictée : repli WebGPU → wasm seulement si WebGPU échoue', async () => {
  const { chooseDictationModel, fallbackModel, fallbackPlan } = await modele;
  const gpu = chooseDictationModel({ webgpu: true });
  const cpu = chooseDictationModel({ webgpu: false });
  assert.deepEqual(fallbackPlan(gpu, new Error('webgpu')), fallbackModel());
  assert.deepEqual(fallbackPlan(gpu, 'échec'), cpu);
  assert.equal(fallbackPlan(cpu, new Error('wasm')), null); // wasm échoue aussi : l'erreur est rendue
  assert.equal(fallbackPlan(gpu, null), null);
  assert.equal(fallbackPlan(null, new Error('x')), null);
});

test('dictée : pourcentage de téléchargement', async () => {
  const { downloadPercent } = await modele;
  assert.equal(downloadPercent({ status: 'progress_total', progress: 41.6 }), 42);
  assert.equal(downloadPercent({ status: 'progress_total', progress: 140 }), 100);
  assert.equal(downloadPercent({ status: 'progress_total', progress: 'x' }), null);
  assert.equal(downloadPercent({ status: 'progress', progress: 50 }), null);
  assert.equal(downloadPercent(null), null);
});
