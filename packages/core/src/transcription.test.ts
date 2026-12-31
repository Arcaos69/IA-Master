import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { EngineProfile } from './database.ts';
import {
  assembleWav,
  chooseTranscript,
  cleanTranscription,
  correctedDraft,
  TRANSCRIPTION_DEADLINE_MS,
  TRANSCRIPTION_PROMPT,
  transcriptionCooldownMs,
  transcriptionPath,
  transcriptionStatus,
  withDeadline,
} from './transcription.ts';

const NOW = Date.parse('2026-12-30T12:00:00Z');
const groq = (transcription?: boolean): EngineProfile => ({
  id: 'groq',
  tool: 'groq',
  label: 'Groq',
  ready: true,
  models: [],
  ...(transcription === undefined ? {} : { transcription }),
});
const engine = (id: string, kind: 'pc' | 'server', profiles: EngineProfile[], secondsAgo = 5) => ({
  id,
  kind,
  profiles,
  last_seen_at: new Date(NOW - secondsAgo * 1000).toISOString(),
});

test('moteur choisi : en ligne et capable, le serveur d’abord ; sinon la raison du repli', () => {
  assert.deepEqual(transcriptionStatus([engine('pc', 'pc', [groq(true)]), engine('srv', 'server', [groq(true)])], NOW), {
    state: 'ready',
    engineId: 'srv',
  });
  assert.deepEqual(transcriptionStatus([engine('srv', 'server', [groq(true)], 600)], NOW), { state: 'offline' });
  assert.deepEqual(transcriptionStatus([], NOW), { state: 'offline' });
  assert.deepEqual(transcriptionStatus([engine('srv', 'server', [])], NOW), { state: 'no_key' });
  assert.deepEqual(transcriptionStatus([engine('srv', 'server', [groq(false)])], NOW), { state: 'key_refused' });
  assert.deepEqual(transcriptionStatus([engine('srv', 'server', [groq()])], NOW), { state: 'old_engine' });
});

test('limite ou clé refusée : on n’enregistre plus pendant un moment', () => {
  assert.equal(transcriptionCooldownMs('rate_limit', 12), 12_000);
  assert.equal(transcriptionCooldownMs('rate_limit', null), 60_000);
  assert.equal(transcriptionCooldownMs('rate_limit', 90_000), 3_600_000);
  assert.ok(transcriptionCooldownMs('bad_key') > 0);
  assert.ok(transcriptionCooldownMs('unavailable') > 0);
  assert.equal(transcriptionCooldownMs('failed'), 0);
});

test('délai : le résultat rapide est pris, le tardif est ignoré et le travail prévenu', async () => {
  assert.equal(TRANSCRIPTION_DEADLINE_MS, 6000);
  assert.equal(await withDeadline(async () => 'vite', 1000), 'vite');
  let aborted = false;
  let late: (v: string) => void = () => {};
  let calls = 0;
  const slow = withDeadline<string>((signal) => {
    signal.addEventListener('abort', () => (aborted = true));
    return new Promise((resolve) => (late = resolve));
  }, 10).then((v) => {
    calls += 1;
    return v;
  });
  assert.equal(await slow, null);
  late('trop tard');
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(calls, 1);
  assert.equal(aborted, true);
});

test('délai : échec ou annulation donnent null', async () => {
  assert.equal(await withDeadline(() => Promise.reject(new Error('réseau')), 1000), null);
  const cancel = new AbortController();
  let aborted = false;
  const pending = withDeadline<string>((signal) => {
    signal.addEventListener('abort', () => (aborted = true));
    return new Promise(() => {});
  }, 60_000, cancel.signal);
  cancel.abort();
  assert.equal(await pending, null);
  assert.equal(aborted, true);
  let started = false;
  assert.equal(await withDeadline(async () => ((started = true), 'x'), 1000, cancel.signal), null);
  assert.equal(started, false);
});

test('choix du texte : Whisper s’il existe, sinon le téléphone, rien si rien n’a été entendu', () => {
  assert.equal(chooseTranscript('lance le chantier', 'Lance le chantier.'), 'Lance le chantier.');
  assert.equal(chooseTranscript(' lance ', null), 'lance');
  assert.equal(chooseTranscript('lance', '  '), 'lance');
  assert.equal(chooseTranscript('  ', 'Merci.'), '');
});

test('zone de saisie : on ne remplace jamais un texte modifié entre-temps', () => {
  assert.equal(correctedDraft('Salut cloud', 'Salut cloud', 'Salut Claude'), 'Salut Claude');
  assert.equal(correctedDraft('Salut cloud !', 'Salut cloud', 'Salut Claude'), null);
  assert.equal(correctedDraft('', 'Salut cloud', 'Salut Claude'), null);
  assert.equal(correctedDraft('Salut', 'Salut', 'Salut'), null);
});

const segment = (text: string, more: Record<string, number> = {}) => ({
  text,
  avg_logprob: -0.2,
  no_speech_prob: 0.01,
  compression_ratio: 1.2,
  ...more,
});

test('filtre des inventions de Whisper', () => {
  assert.equal(cleanTranscription({ segments: [segment(' Ouvre le chantier'), segment(' Supabase.')] }), 'Ouvre le chantier Supabase.');
  assert.equal(
    cleanTranscription({ segments: [segment(' Bonjour.'), segment(' Merci.', { no_speech_prob: 0.9, avg_logprob: -0.8 })] }),
    'Bonjour.',
  );
  assert.equal(cleanTranscription({ segments: [segment('Merci.', { no_speech_prob: 0.9, avg_logprob: -0.8 })] }), '');
  assert.equal(cleanTranscription({ segments: [segment('a'), segment('b', { avg_logprob: -1.4 })] }), '');
  assert.equal(cleanTranscription({ segments: [segment('la la la', { compression_ratio: 3 })] }), '');
  assert.equal(cleanTranscription({ segments: [segment('Sous-titres réalisés par la communauté d’Amara.org')] }), '');
  assert.equal(cleanTranscription({ segments: [segment('Merci d’avoir regardé cette vidéo !')] }), '');
  assert.equal(cleanTranscription({ segments: [segment(TRANSCRIPTION_PROMPT)] }), '');
  assert.equal(cleanTranscription({ segments: [segment('Claude, Gemini')] }), 'Claude, Gemini');
  assert.equal(cleanTranscription({ segments: [segment(' … ')] }), '');
  assert.equal(cleanTranscription({ segments: [] }), '');
  assert.equal(cleanTranscription({ text: 'sans segments' }), '');
  assert.equal(cleanTranscription(null), '');
});

/** WAV comme en écrit la reconnaissance Android : 16 kHz mono 16 bits. */
function wav(samples: number[], rate = 16000): Uint8Array {
  const out = new Uint8Array(44 + samples.length * 2);
  const view = new DataView(out.buffer);
  const write = (at: number, text: string) => [...text].forEach((c, i) => (out[at + i] = c.charCodeAt(0)));
  write(0, 'RIFF');
  view.setUint32(4, 36 + samples.length * 2, true);
  write(8, 'WAVE');
  write(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  write(36, 'data');
  view.setUint32(40, samples.length * 2, true);
  samples.forEach((s, i) => view.setInt16(44 + i * 2, s, true));
  return out;
}

test('assemblage WAV : les morceaux sont mis bout à bout dans l’ordre', () => {
  const joined = assembleWav([wav([1, 2]), wav([]), wav([3])]);
  assert.deepEqual(joined, wav([1, 2, 3]));
  assert.deepEqual(assembleWav([wav([7])]), wav([7]));
});

test('assemblage WAV : morceau illisible, vide ou trop gros, rien n’est envoyé', () => {
  assert.equal(assembleWav([]), null);
  assert.equal(assembleWav([wav([])]), null);
  assert.equal(assembleWav([wav([1]), wav([2]).subarray(0, 20)]), null);
  assert.equal(assembleWav([wav([1, 2]).subarray(0, 46)]), null);
  assert.equal(assembleWav([wav([1], 44100)]), null);
  assert.equal(assembleWav([wav([1, 2, 3])], 48), null);
});

test('chemin d’un enregistrement : dans le dossier du compte', () => {
  assert.equal(transcriptionPath('u1', '../12-ab'), 'u1/12-ab.wav');
});
