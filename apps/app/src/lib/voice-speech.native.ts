// Lecture à voix haute sur Android : expo-speech (la voix de l'appareil, gratuite).
// Chargé par un require protégé : si le module natif est absent, `speechOutputAvailable()` vaut false et rien ne plante.
import type { DeviceVoice } from '@ia-master/core';

import type { SpeakOptions } from '@/lib/voice-speech';

export type { SpeakOptions };

type SpeechModule = typeof import('expo-speech');

function load(): SpeechModule | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require('expo-speech') as SpeechModule;
    return typeof mod?.speak === 'function' ? mod : null;
  } catch {
    return null;
  }
}

const speech = load();

export function speechOutputAvailable(): boolean {
  return speech !== null;
}

export async function listDeviceVoices(): Promise<DeviceVoice[]> {
  if (!speech) return [];
  try {
    const voices = await speech.getAvailableVoicesAsync();
    return voices.map((v) => ({
      id: v.identifier,
      name: v.name,
      lang: v.language,
      enhanced: v.quality === 'Enhanced',
    }));
  } catch {
    return [];
  }
}

let token = 0;

export function speakNow(text: string, { voiceId, rate, onDone }: SpeakOptions): void {
  if (!speech) {
    onDone(false);
    return;
  }
  const mine = ++token;
  let finished = false;
  const finish = (ok: boolean) => {
    if (finished || mine !== token) return;
    finished = true;
    onDone(ok);
  };
  try {
    speech.speak(text, {
      language: 'fr-FR',
      rate,
      ...(voiceId ? { voice: voiceId } : {}),
      onDone: () => finish(true),
      onStopped: () => finish(true),
      onError: () => finish(false),
    });
  } catch {
    finish(false);
  }
}

export function cancelSpeech(): void {
  token++;
  try {
    void speech?.stop();
  } catch {
    // rien à couper
  }
}
