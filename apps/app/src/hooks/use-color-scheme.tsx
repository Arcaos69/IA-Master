// Point d'entrée unique du thème : le choix de l'utilisateur (Automatique, Clair, Sombre), gardé dans le stockage local,
// et le thème réellement appliqué. Tous les écrans lisent useColorScheme() d'ici, jamais celui de react-native
// (sauf ce fichier, qui lit le thème de l'appareil).
import {
  parseThemePreference,
  resolveScheme,
  THEME_STORAGE_KEY,
  type ResolvedScheme,
  type ThemePreference,
} from '@ia-master/core';
import { StatusBar } from 'expo-status-bar';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Appearance, Platform, useColorScheme as useDeviceColorScheme } from 'react-native';

type ThemeContextValue = {
  preference: ThemePreference;
  setPreference: (preference: ThemePreference) => void;
  scheme: ResolvedScheme;
};

const ThemeContext = createContext<ThemeContextValue>({ preference: 'system', setPreference: () => {}, scheme: 'light' });

const isWeb = Platform.OS === 'web';

/** Choix gardé dans le stockage local (absent pendant le rendu statique du web, ou refusé : « system »). */
function readPreference(): ThemePreference {
  try {
    return parseThemePreference(typeof localStorage !== 'undefined' ? localStorage.getItem(THEME_STORAGE_KEY) : null);
  } catch {
    return 'system';
  }
}

function writePreference(preference: ThemePreference) {
  try {
    if (typeof localStorage === 'undefined') return;
    if (preference === 'system') localStorage.removeItem(THEME_STORAGE_KEY);
    else localStorage.setItem(THEME_STORAGE_KEY, preference);
  } catch {
    // Stockage plein ou refusé : le choix vaut pour cette session seulement.
  }
}

/** Web : l'attribut data-theme de <html> pilote global.css ; +html.tsx le pose avant le premier rendu. */
function applyWebTheme(scheme: ResolvedScheme) {
  const root = document.documentElement;
  root.setAttribute('data-theme', scheme);
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', scheme === 'dark' ? '#16140F' : '#F4EFE4');
}

/** À placer tout en haut de l'application (_layout.tsx). */
export function ThemePreferenceProvider({ children }: { children: ReactNode }) {
  const device = useDeviceColorScheme();
  // Web : le rendu statique ne connaît ni le stockage ni le thème du navigateur ; on les lit après l'hydratation.
  // Mobile : le stockage est lisible tout de suite (SQLite), pas d'éclair du mauvais thème.
  const [hydrated, setHydrated] = useState(!isWeb);
  const [preference, setPreferenceState] = useState<ThemePreference>(() => (isWeb ? 'system' : readPreference()));

  useEffect(() => {
    if (!isWeb) return;
    // Volontaire : on attend l'hydratation côté client avant de lire le stockage du navigateur.
    /* eslint-disable react-hooks/set-state-in-effect */
    setPreferenceState(readPreference());
    setHydrated(true);
    /* eslint-enable react-hooks/set-state-in-effect */
  }, []);

  const scheme = hydrated ? resolveScheme(preference, device) : 'light';

  // Mobile : le choix s'applique aussi au système (fenêtres, clavier, barres). « unspecified » = retour au thème de l'appareil.
  useEffect(() => {
    if (isWeb) return;
    Appearance.setColorScheme(preference === 'system' ? 'unspecified' : preference);
  }, [preference]);

  // Web : seulement une fois hydraté, pour ne pas écraser ce que le script de +html.tsx a posé.
  useEffect(() => {
    if (isWeb && hydrated) applyWebTheme(scheme);
  }, [hydrated, scheme]);

  const setPreference = useCallback((next: ThemePreference) => {
    setPreferenceState(next);
    writePreference(next);
  }, []);

  const value = useMemo(() => ({ preference, setPreference, scheme }), [preference, setPreference, scheme]);
  return (
    <ThemeContext.Provider value={value}>
      {/* Icônes de la barre d'état claires sur fond sombre, et inversement. */}
      <StatusBar style={scheme === 'dark' ? 'light' : 'dark'} />
      {children}
    </ThemeContext.Provider>
  );
}

/** Le thème appliqué : « light » ou « dark ». */
export function useColorScheme(): ResolvedScheme {
  return useContext(ThemeContext).scheme;
}

/** Le choix de l'utilisateur et de quoi le changer (écran Réglages). */
export function useThemePreference() {
  const { preference, setPreference } = useContext(ThemeContext);
  return { preference, setPreference };
}
