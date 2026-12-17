import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  DICTATION_MAX_SAMPLES,
  concatSamples,
  dictationFailureText,
  isNoSpeechCode,
  isSilentAudio,
  micFailureKind,
  resampleTo16k,
  speechErrorFailure,
  transcribingText,
} from './dictation.ts';

test('dictée du téléphone : chaque erreur a un texte clair en français', () => {
  assert.match(dictationFailureText('denied-phone'), /réglages Android.*Micro/);
  assert.match(dictationFailureText('no-service'), /application Google/);
  assert.match(dictationFailureText('network'), /connexion/);
});

test('dictée du téléphone : classement des codes d’erreur natifs', () => {
  assert.equal(speechErrorFailure('not-allowed'), 'denied-phone');
  assert.equal(speechErrorFailure('service-not-allowed'), 'no-service');
  assert.equal(speechErrorFailure('language-not-supported'), 'no-service');
  assert.equal(speechErrorFailure('network'), 'network');
  assert.equal(speechErrorFailure('audio-capture'), 'no-mic');
  assert.equal(speechErrorFailure('busy'), 'transcribe');
  assert.equal(speechErrorFailure('aborted'), null);
  assert.equal(speechErrorFailure('no-speech'), null);
  assert.equal(speechErrorFailure(undefined), null);
});

test('dictée du téléphone : « rien entendu »', () => {
  assert.equal(isNoSpeechCode('no-speech'), true);
  assert.equal(isNoSpeechCode('speech-timeout'), true);
  assert.equal(isNoSpeechCode('network'), false);
  assert.equal(isNoSpeechCode(undefined), false);
});

test('rééchantillonne 48 kHz vers 16 kHz : un échantillon sur trois', () => {
  const src = Float32Array.from({ length: 48 }, (_, i) => i);
  const out = resampleTo16k(src, 48000);
  assert.equal(out.length, 16);
  assert.deepEqual(Array.from(out.slice(0, 4)), [0, 3, 6, 9]);
});

test('rééchantillonne 44,1 kHz : bonne longueur, valeurs interpolées', () => {
  const src = new Float32Array(44100).fill(0.5);
  const out = resampleTo16k(src, 44100);
  assert.equal(out.length, 16000);
  assert.ok(out.every((v) => Math.abs(v - 0.5) < 1e-6));
});

test('16 kHz déjà bon : copie identique ; entrées vides ou fréquence absurde sans plantage', () => {
  const src = Float32Array.from([0.1, -0.2, 0.3]);
  const out = resampleTo16k(src, 16000);
  assert.deepEqual(Array.from(out), Array.from(src));
  assert.notEqual(out, src);
  assert.equal(resampleTo16k(new Float32Array(0), 48000).length, 0);
  assert.equal(resampleTo16k(src, 0).length, 3);
});

test('colle les morceaux dans l’ordre', () => {
  const out = concatSamples([Float32Array.from([1, 2]), new Float32Array(0), Float32Array.from([3])]);
  assert.deepEqual(Array.from(out), [1, 2, 3]);
});

test('limite de 2 minutes à 16 kHz', () => {
  assert.equal(DICTATION_MAX_SAMPLES, 1_920_000);
});

test('détecte le silence et la voix', () => {
  assert.equal(isSilentAudio(new Float32Array(0)), true);
  assert.equal(isSilentAudio(new Float32Array(16000)), true);
  assert.equal(isSilentAudio(new Float32Array(16000).fill(0.001)), true);
  const voice = Float32Array.from({ length: 16000 }, (_, i) => 0.2 * Math.sin(i / 10));
  assert.equal(isSilentAudio(voice), false);
});

test('texte de la rangée : transcription ou progression du téléchargement', () => {
  assert.equal(transcribingText(null), 'Transcription…');
  assert.equal(transcribingText(NaN), 'Transcription…');
  assert.equal(transcribingText(41.6), 'Téléchargement du modèle de dictée (une seule fois) : 42 %');
  assert.equal(transcribingText(-5), 'Téléchargement du modèle de dictée (une seule fois) : 0 %');
  assert.equal(transcribingText(250), 'Téléchargement du modèle de dictée (une seule fois) : 100 %');
});

test('messages d’erreur et classement des erreurs du micro', () => {
  assert.equal(dictationFailureText('silence'), "Je n'ai rien entendu.");
  assert.match(dictationFailureText('denied'), /Micro refusé/);
  assert.match(dictationFailureText('no-mic'), /Aucun micro/);
  assert.match(dictationFailureText('download'), /connexion/);
  assert.match(dictationFailureText('transcribe'), /transcription/i);
  assert.equal(micFailureKind('NotAllowedError'), 'denied');
  assert.equal(micFailureKind('NotFoundError'), 'no-mic');
  assert.equal(micFailureKind('AbortError'), 'unavailable');
  assert.equal(micFailureKind(undefined), 'unavailable');
});
