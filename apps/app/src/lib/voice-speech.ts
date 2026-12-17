// Lecture à voix haute (web et application PC) : la synthèse vocale du navigateur, gratuite et sur l'appareil.
// Android a son propre fichier (voice-speech.native.ts, expo-speech). Même interface des deux côtés.
import type { DeviceVoice } from '@ia-master/core';

export type SpeakOptions = {
  voiceId: string | null;
  /** 1 = vitesse normale. */
  rate: number;
  /** Appelé une fois, quand la phrase est finie ou ne peut pas être lue. `ok` vaut false en cas d'échec. */
  onDone: (ok: boolean) => void;
};

function synth(): SpeechSynthesis | null {
  if (typeof window === 'undefined' || typeof window.speechSynthesis === 'undefined') return null;
  if (typeof SpeechSynthesisUtterance === 'undefined') return null;
  return window.speechSynthesis;
}

/** L'appareil sait-il parler ? */
export function speechOutputAvailable(): boolean {
  return synth() !== null;
}

function toDeviceVoice(v: SpeechSynthesisVoice): DeviceVoice {
  return { id: v.voiceURI || v.name, name: v.name, lang: v.lang, local: v.localService };
}

/** Les voix de l'appareil. Le navigateur les charge parfois après coup : on attend un instant. */
export function listDeviceVoices(): Promise<DeviceVoice[]> {
  const s = synth();
  if (!s) return Promise.resolve([]);
  const now = s.getVoices();
  if (now.length > 0) return Promise.resolve(now.map(toDeviceVoice));
  return new Promise((resolve) => {
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      s.removeEventListener?.('voiceschanged', finish);
      resolve(s.getVoices().map(toDeviceVoice));
    };
    s.addEventListener?.('voiceschanged', finish);
    setTimeout(finish, 1500);
  });
}

let token = 0;
let watchdog: ReturnType<typeof setTimeout> | null = null;
// Chrome garde parfois une référence faible : on retient l'énoncé en cours jusqu'à sa fin.
let current: SpeechSynthesisUtterance | null = null;

function clearWatchdog() {
  if (watchdog) clearTimeout(watchdog);
  watchdog = null;
}

/** Dit une phrase. Une nouvelle phrase remplace celle en cours : l'appelant enchaîne depuis `onDone`. */
export function speakNow(text: string, { voiceId, rate, onDone }: SpeakOptions): void {
  const s = synth();
  if (!s) {
    onDone(false);
    return;
  }
  const mine = ++token;
  clearWatchdog();
  let finished = false;
  const finish = (ok: boolean) => {
    if (finished || mine !== token) return;
    finished = true;
    clearWatchdog();
    if (current) current = null;
    onDone(ok);
  };
  try {
    s.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = 'fr-FR';
    u.rate = rate;
    if (voiceId) {
      const voice = s.getVoices().find((v) => (v.voiceURI || v.name) === voiceId);
      if (voice) {
        u.voice = voice;
        u.lang = voice.lang || 'fr-FR';
      }
    }
    u.onend = () => finish(true);
    u.onerror = (e) => {
      const code = (e as SpeechSynthesisErrorEvent).error;
      // « interrupted » / « canceled » : coupé volontairement, ce n'est pas un échec.
      finish(code === 'interrupted' || code === 'canceled');
    };
    current = u;
    s.speak(u);
    // Filet : certains navigateurs ne signalent jamais la fin. Durée large selon la longueur du texte.
    watchdog = setTimeout(() => finish(true), Math.max(8000, (text.length * 120) / Math.max(rate, 0.5) + 4000));
  } catch {
    finish(false);
  }
}

/** Coupe la voix tout de suite. Ne rappelle pas `onDone` de la phrase coupée. */
export function cancelSpeech(): void {
  token++;
  clearWatchdog();
  if (current) current = null;
  try {
    synth()?.cancel();
  } catch {
    // rien à couper
  }
}
