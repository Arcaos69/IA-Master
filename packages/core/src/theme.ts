// Apparence de l'application : le choix de l'utilisateur (Automatique, Clair, Sombre) et le thème réellement appliqué.
// Fonctions pures : la lecture et l'écriture du stockage restent dans l'application.

/** Le choix fait dans Réglages. « system » suit le thème de l'appareil. */
export type ThemePreference = 'system' | 'light' | 'dark';
/** Le thème réellement appliqué à l'écran. */
export type ResolvedScheme = 'light' | 'dark';

export const THEME_PREFERENCES: readonly ThemePreference[] = ['system', 'light', 'dark'];
export const DEFAULT_THEME_PREFERENCE: ThemePreference = 'system';

/** Clé du stockage local (localStorage). Reprise telle quelle par le petit script de la page web (+html.tsx). */
export const THEME_STORAGE_KEY = 'ia-master:apparence';

export const THEME_LABELS: Record<ThemePreference, string> = {
  system: 'Automatique (comme l’appareil)',
  light: 'Clair',
  dark: 'Sombre',
};

/** Valeur stockée → choix. Absente, vide ou inconnue : « system ». */
export function parseThemePreference(raw: unknown): ThemePreference {
  return raw === 'light' || raw === 'dark' || raw === 'system' ? raw : DEFAULT_THEME_PREFERENCE;
}

/** Le thème à appliquer : le choix s'il est explicite, sinon celui de l'appareil (clair si on ne le connaît pas). */
export function resolveScheme(preference: ThemePreference, system: string | null | undefined): ResolvedScheme {
  if (preference === 'light' || preference === 'dark') return preference;
  return system === 'dark' ? 'dark' : 'light';
}
