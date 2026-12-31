import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  createEndpointDetector,
  DEFAULT_VOICE_PREFERENCES,
  frenchVoices,
  INITIAL_VOICE_STATE,
  micShouldBeOpen,
  parseVoicePreferences,
  pickVoice,
  serializeVoicePreferences,
  voicePhaseLabel,
  voiceReducer,
  type DeviceVoice,
  type VoiceEvent,
  type VoiceState,
} from './voice-mode.ts';

function run(events: VoiceEvent[], from: VoiceState = INITIAL_VOICE_STATE): VoiceState {
  return events.reduce(voiceReducer, from);
}

test('boucle complète : écoute → envoi → attente → lecture → écoute', () => {
  let s = INITIAL_VOICE_STATE;
  s = voiceReducer(s, { type: 'utterance', text: 'Bonjour' });
  assert.equal(s.phase, 'sending');
  s = voiceReducer(s, { type: 'sent' });
  assert.equal(s.phase, 'waiting');
  s = voiceReducer(s, { type: 'speak-start' });
  assert.equal(s.phase, 'speaking');
  s = voiceReducer(s, { type: 'speak-end' });
  assert.equal(s.phase, 'listening');
});

test('rien n’est envoyé si rien n’a été dit', () => {
  assert.equal(run([{ type: 'utterance', text: '   ' }]).phase, 'listening');
  assert.equal(run([{ type: 'utterance', text: '' }]).phase, 'listening');
});

test('un envoi refusé ramène à l’écoute', () => {
  assert.equal(run([{ type: 'utterance', text: 'a' }, { type: 'send-failed' }]).phase, 'listening');
});

test('appui pendant que l’IA parle : on écoute de nouveau', () => {
  const s = run([{ type: 'utterance', text: 'a' }, { type: 'sent' }, { type: 'speak-start' }, { type: 'interrupt' }]);
  assert.equal(s.phase, 'listening');
});

test('l’interruption est ignorée hors de la lecture', () => {
  assert.equal(run([{ type: 'interrupt' }]).phase, 'listening');
  assert.equal(run([{ type: 'utterance', text: 'a' }, { type: 'interrupt' }]).phase, 'sending');
});

test('en pause, on n’envoie rien mais la réponse est lue puis on reste en pause', () => {
  let s = run([{ type: 'pause' }, { type: 'utterance', text: 'a' }]);
  assert.equal(s.phase, 'listening');
  assert.equal(micShouldBeOpen(s), false);
  s = run([{ type: 'utterance', text: 'a' }, { type: 'sent' }, { type: 'pause' }, { type: 'speak-start' }, { type: 'speak-end' }]);
  assert.equal(s.phase, 'listening');
  assert.equal(s.paused, true);
  assert.equal(micShouldBeOpen(run([{ type: 'resume' }], s)), true);
});

test('le micro n’est ouvert qu’en écoute', () => {
  for (const phase of ['sending', 'waiting', 'speaking'] as const) {
    assert.equal(micShouldBeOpen({ phase, paused: false }), false);
  }
  assert.equal(micShouldBeOpen(INITIAL_VOICE_STATE), true);
});

test('libellés des états', () => {
  assert.equal(voicePhaseLabel(INITIAL_VOICE_STATE), 'Je t’écoute');
  assert.equal(voicePhaseLabel({ phase: 'sending', paused: false }), 'J’envoie…');
  assert.equal(voicePhaseLabel({ phase: 'waiting', paused: false }), 'L’IA réfléchit…');
  assert.equal(voicePhaseLabel({ phase: 'speaking', paused: false }), 'L’IA parle');
  assert.equal(voicePhaseLabel({ phase: 'listening', paused: true }), 'Micro en pause');
});

test('détecteur : la fin arrive 1,5 s après la dernière parole', () => {
  const d = createEndpointDetector();
  assert.equal(d.feed(0.5, 0), 'idle');
  assert.equal(d.feed(0.5, 400), 'speech');
  assert.equal(d.feed(0.01, 1000), 'speech');
  assert.equal(d.feed(0.01, 1899), 'speech');
  assert.equal(d.feed(0.01, 1900), 'end');
  assert.equal(d.hasSpeech(), false);
});

test('détecteur : le silence seul n’envoie jamais rien', () => {
  const d = createEndpointDetector();
  for (let t = 0; t < 10_000; t += 100) assert.equal(d.feed(0, t), 'idle');
});

test('détecteur : un bruit trop court est ignoré', () => {
  const d = createEndpointDetector();
  assert.equal(d.feed(0.9, 0), 'idle');
  assert.equal(d.feed(0, 100), 'idle');
  assert.equal(d.feed(0, 1600), 'noise');
});

test('détecteur : une pause courte dans la phrase ne la coupe pas', () => {
  const d = createEndpointDetector();
  d.feed(0.5, 0);
  d.feed(0.5, 500);
  assert.equal(d.feed(0, 1500), 'speech');
  assert.equal(d.feed(0.5, 1800), 'speech');
  assert.equal(d.feed(0, 3200), 'speech');
  assert.equal(d.feed(0, 3300), 'end');
});

test('détecteur : une phrase trop longue est coupée', () => {
  const d = createEndpointDetector({ maxMs: 5000 });
  let last = 'idle';
  for (let t = 0; t <= 5000; t += 100) last = d.feed(0.5, t);
  assert.equal(last, 'end');
});

test('préférences : lecture tolérante', () => {
  assert.deepEqual(parseVoicePreferences(undefined), DEFAULT_VOICE_PREFERENCES);
  assert.deepEqual(parseVoicePreferences('pas du json'), DEFAULT_VOICE_PREFERENCES);
  assert.deepEqual(parseVoicePreferences('{"voice":3,"speed":"turbo"}'), DEFAULT_VOICE_PREFERENCES);
  assert.deepEqual(parseVoicePreferences('{"voice":"x","speed":"fast"}'), { voice: 'x', speed: 'fast', enhanced: true });
  const p = { voice: 'abc', speed: 'slow' as const, enhanced: false };
  assert.deepEqual(parseVoicePreferences(serializeVoicePreferences(p)), p);
});

const VOICES: DeviceVoice[] = [
  { id: 'en', name: 'Google US English', lang: 'en-US' },
  { id: 'fr-ca', name: 'Voix canadienne', lang: 'fr-CA' },
  { id: 'fr-basic', name: 'Voix standard', lang: 'fr-FR', local: true },
  { id: 'fr-neural', name: 'Microsoft Denise Online (Natural) - French', lang: 'fr-FR' },
  { id: 'fr-android', name: 'fr-fr-x-abc', lang: 'fr_FR' },
];

test('voix : seulement le français, les meilleures d’abord', () => {
  const ids = frenchVoices(VOICES).map((v) => v.id);
  assert.equal(ids[0], 'fr-neural');
  assert.ok(!ids.includes('en'));
  assert.equal(ids.length, 4);
});

test('voix : le choix gardé est respecté, sinon la meilleure voix française', () => {
  assert.equal(pickVoice(VOICES, 'fr-ca')?.id, 'fr-ca');
  assert.equal(pickVoice(VOICES, 'disparue')?.id, 'fr-neural');
  assert.equal(pickVoice(VOICES, null)?.id, 'fr-neural');
  assert.equal(pickVoice([VOICES[0]!], null), null);
});

test('relecture de la phrase : micro coupé, puis un seul envoi ; la pause l’abandonne', () => {
  const reviewing = voiceReducer(INITIAL_VOICE_STATE, { type: 'review' });
  assert.equal(reviewing.phase, 'reviewing');
  assert.equal(micShouldBeOpen(reviewing), false);
  assert.equal(voicePhaseLabel(reviewing), 'Je relis ta phrase…');
  const sending = voiceReducer(reviewing, { type: 'utterance', text: 'bonjour' });
  assert.equal(sending.phase, 'sending');
  assert.equal(voiceReducer(sending, { type: 'utterance', text: 'bonjour' }), sending);
  const paused = voiceReducer(reviewing, { type: 'pause' });
  assert.deepEqual(paused, { phase: 'listening', paused: true });
  assert.equal(voiceReducer(paused, { type: 'utterance', text: 'trop tard' }), paused);
  assert.equal(voiceReducer(reviewing, { type: 'send-failed' }).phase, 'listening');
});
