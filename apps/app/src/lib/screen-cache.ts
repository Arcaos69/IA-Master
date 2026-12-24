import '@/lib/storage-polyfill';

import { createScreenCache, type ScreenCacheStorage } from '@ia-master/core';
import { AppState } from 'react-native';

/** Absent au rendu statique du web, et parfois interdit par le navigateur : le cache reste alors en mémoire. */
function deviceStorage(): ScreenCacheStorage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

/** Le cache des écrans de l'app. AuthProvider lui dit quel compte est connecté. */
export const screenCache = createScreenCache({ storage: deviceStorage() });

// App mise en arrière-plan ou fermée : ce qui attendait d'être écrit l'est tout de suite.
AppState.addEventListener?.('change', (state) => {
  if (state !== 'active') screenCache.flush();
});
if (typeof window !== 'undefined') window.addEventListener?.('pagehide', () => screenCache.flush());
