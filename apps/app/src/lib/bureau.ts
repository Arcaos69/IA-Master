// L'application PC (dossier desktop/) affiche ce même site dans sa fenêtre et s'annonce par window.iaMasterBureau.
import { Platform } from 'react-native';

export const WINDOWS_APP_URL = 'https://github.com/Arcaos69/IA-Master/releases/download/bureau/IA-Master-Installation.exe';

// L'application Android (APK) est fabriquée par GitHub et publiée dans la release « android » (pré-version).
const ANDROID_RELEASE_URL = 'https://github.com/Arcaos69/IA-Master/releases/download/android';
export const ANDROID_APP_URL = `${ANDROID_RELEASE_URL}/IA-Master.apk`;
export const ANDROID_VERSION_URL = `${ANDROID_RELEASE_URL}/version.json`;

/** Version installée dans l'application PC, ou null sur le site web et le mobile. */
export function desktopVersion(): string | null {
  if (Platform.OS !== 'web' || typeof window === 'undefined') return null;
  return (window as unknown as { iaMasterBureau?: { version: string } }).iaMasterBureau?.version ?? null;
}
