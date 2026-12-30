import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  addResult,
  closeSegment,
  EMPTY_TRANSCRIPT,
  shouldCloseVoice,
  shouldSendUtterance,
  transcriptText,
  VOICE_MAX_HOLD_MS,
  VOICE_MAX_TURN_MS,
  VOICE_SILENCE_LINK_MS,
  VOICE_SILENCE_MS,
  voiceSilenceDelay,
  type SendCheck,
  type Transcript,
} from './voice-listen.ts';

const T = 100_000;
const check = (over: Partial<SendCheck>) =>
  shouldSendUtterance({ now: T, text: 'ouvre le chantier', textAt: T, firstAt: T, speaking: false, lastLoudAt: 0, ...over });
const after = (ms: number, over: Partial<SendCheck> = {}) => check({ textAt: T - ms, firstAt: T - ms, ...over });

test('délai : normal, puis plus long après un mot de liaison', () => {
  assert.equal(voiceSilenceDelay('ouvre le chantier'), VOICE_SILENCE_MS);
  for (const text of ['je voudrais et', 'oui mais', 'il faut que', 'pour', 'la page de', 'alors euh…', 'le bouton d’', 'Et,']) {
    assert.equal(voiceSilenceDelay(text), VOICE_SILENCE_LINK_MS, text);
  }
});

test('envoi : après le silence seulement, et jamais sans texte', () => {
  assert.equal(after(VOICE_SILENCE_MS - 1), false);
  assert.equal(after(VOICE_SILENCE_MS), true);
  assert.equal(after(VOICE_SILENCE_MS, { text: 'ouvre et' }), false);
  assert.equal(after(VOICE_SILENCE_LINK_MS, { text: 'ouvre et' }), true);
  assert.equal(after(VOICE_MAX_HOLD_MS, { text: '  ' }), false);
});

test('parole en cours : on attend', () => {
  assert.equal(after(3000, { speaking: true }), false);
  assert.equal(after(3000, { lastLoudAt: T - 100 }), false);
  assert.equal(after(3000, { lastLoudAt: T - 2000 }), true);
});

test('durée maximale : le bruit de fond ne bloque pas l’envoi', () => {
  // « speechend » jamais reçu.
  assert.equal(after(4000, { speaking: true }), true);
  // Volume fort en permanence.
  assert.equal(after(VOICE_MAX_HOLD_MS - 1, { lastLoudAt: T }), false);
  assert.equal(after(VOICE_MAX_HOLD_MS, { speaking: true, lastLoudAt: T }), true);
  // Des mots arrivent sans arrêt.
  assert.equal(check({ firstAt: T - VOICE_MAX_TURN_MS }), true);
});

const feed = (steps: [string, boolean][]): Transcript =>
  steps.reduce((t, [said, final]) => addResult(t, said, final), EMPTY_TRANSCRIPT);

test('segments : assemblés dans l’ordre', () => {
  const t = feed([['ouvre', false], ['ouvre le chantier', true], ['et', false], ['et teste', true], ['puis', false]]);
  assert.equal(transcriptText(t), 'ouvre le chantier et teste puis');
});

test('segments : la répétition du service est ignorée', () => {
  assert.equal(transcriptText(feed([['bonjour', false], ['bonjour', true], ['bonjour', true]])), 'bonjour');
  const restarted = closeSegment(feed([['salut', false]]));
  assert.equal(transcriptText(addResult(restarted, 'salut', true)), 'salut');
});

test('segments : une vraie répétition et une fin de mot sont gardées', () => {
  assert.equal(transcriptText(feed([['très', false], ['très', true], ['très', false], ['très', true]])), 'très très');
  assert.equal(transcriptText(feed([['je suis parti', true], ['ti', false], ['ti', true]])), 'je suis parti ti');
  assert.equal(transcriptText(feed([['je suis parti', true], ['parti', true]])), 'je suis parti parti');
});

test('segments : un segment vide ne perd rien', () => {
  assert.equal(transcriptText(feed([['un', true], ['deux', false], ['', true]])), 'un deux');
  assert.equal(transcriptText(feed([['un', true], ['', false], ['', true]])), 'un');
});

test('fermeture : pas pendant la demande d’autorisation, toujours en vrai arrière-plan', () => {
  assert.equal(shouldCloseVoice('active', false), false);
  assert.equal(shouldCloseVoice('background', true), false);
  assert.equal(shouldCloseVoice('background', false), true);
  assert.equal(shouldCloseVoice('inactive', false), true);
});
