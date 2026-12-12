// Mise à jour de l'application Android : lit version.json dans la release « android » et le compare à la version installée.
import { type AndroidRelease, isAndroidUpdateAvailable, parseAndroidRelease } from '@ia-master/core';
import Constants from 'expo-constants';
import { Platform } from 'react-native';

import { ANDROID_VERSION_URL } from '@/lib/bureau';

/** Numéro de version de l'APK installé (fixé à la fabrication) ; null hors APK, par exemple en développement. */
export function installedAndroidCode(): number | null {
  const code = Constants.expoConfig?.extra?.androidVersionCode;
  return typeof code === 'number' ? code : null;
}

/**
 * Version plus récente que celle installée, ou null : pas sur Android, pas d'APK fabriqué par GitHub,
 * déjà à jour, ou réseau absent (un contrôle raté ne doit jamais gêner l'app).
 */
export async function findAndroidUpdate(signal?: AbortSignal): Promise<AndroidRelease | null> {
  if (Platform.OS !== 'android') return null;
  const installed = installedAndroidCode();
  if (installed === null) return null;
  try {
    const response = await fetch(ANDROID_VERSION_URL, { signal, headers: { 'Cache-Control': 'no-cache' } });
    if (!response.ok) return null;
    const latest = parseAndroidRelease(await response.json());
    return isAndroidUpdateAvailable(installed, latest) ? latest : null;
  } catch {
    return null;
  }
}
