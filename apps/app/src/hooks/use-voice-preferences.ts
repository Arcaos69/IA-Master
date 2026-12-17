// Voix et vitesse de la conversation vocale, gardées dans le stockage local (même principe que use-color-scheme.tsx).
// Un petit magasin partagé : Réglages et l'écran de conversation voient le même choix sans fournisseur à installer.
import {
  DEFAULT_VOICE_PREFERENCES,
  parseVoicePreferences,
  serializeVoicePreferences,
  VOICE_STORAGE_KEY,
  type VoicePreferences,
} from '@ia-master/core';
import { useCallback, useEffect, useState } from 'react';

function read(): VoicePreferences {
  try {
    return parseVoicePreferences(typeof localStorage !== 'undefined' ? localStorage.getItem(VOICE_STORAGE_KEY) : null);
  } catch {
    return { ...DEFAULT_VOICE_PREFERENCES };
  }
}

function write(prefs: VoicePreferences) {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(VOICE_STORAGE_KEY, serializeVoicePreferences(prefs));
  } catch {
    // Stockage plein ou refusé : le choix vaut pour cette session seulement.
  }
}

let current: VoicePreferences | null = null;
const listeners = new Set<(p: VoicePreferences) => void>();

/** Lecture ponctuelle (hors rendu). */
export function getVoicePreferences(): VoicePreferences {
  current ??= read();
  return current;
}

/** Le choix de voix et de vitesse, et de quoi le changer. */
export function useVoicePreferences() {
  // Web : le rendu statique ne connaît pas le stockage, on le lit après l'hydratation.
  const [prefs, setPrefs] = useState<VoicePreferences>(() => current ?? DEFAULT_VOICE_PREFERENCES);
  useEffect(() => {
    // Volontaire : lecture du stockage une fois côté client.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setPrefs(getVoicePreferences());
    listeners.add(setPrefs);
    return () => {
      listeners.delete(setPrefs);
    };
  }, []);
  const update = useCallback((patch: Partial<VoicePreferences>) => {
    const next = { ...getVoicePreferences(), ...patch };
    current = next;
    write(next);
    listeners.forEach((l) => l(next));
  }, []);
  return { prefs, update };
}
