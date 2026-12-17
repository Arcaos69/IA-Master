// Apparence des personnages de l'écran Agents : le choix de l'utilisateur, gardé dans le stockage local, partagé par
// toute l'application. Sur le même modèle que use-color-scheme.tsx ; les règles (palette, contraste) sont dans packages/core.
import {
  AGENT_STYLES_STORAGE_KEY,
  DEFAULT_AGENT_STYLES,
  isDefaultStyles,
  parseAgentStyle,
  parseAgentStyles,
  serializeAgentStyles,
  type AgentStyle,
  type AgentStyleKey,
  type AgentStyles,
} from '@ia-master/core';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Platform } from 'react-native';

type AgentStylesContextValue = {
  styles: AgentStyles;
  /** Change un ou plusieurs champs du style d'un personnage ; le choix est gardé tout de suite. */
  setStyle: (key: AgentStyleKey, patch: Partial<AgentStyle>) => void;
  /** Remet un personnage à son apparence d'origine. */
  resetStyle: (key: AgentStyleKey) => void;
};

const AgentStylesContext = createContext<AgentStylesContextValue>({
  styles: DEFAULT_AGENT_STYLES,
  setStyle: () => {},
  resetStyle: () => {},
});

const isWeb = Platform.OS === 'web';

/** Choix gardés dans le stockage local (absent pendant le rendu statique du web, ou refusé : apparence d'origine). */
function readStyles(): AgentStyles {
  try {
    return parseAgentStyles(typeof localStorage !== 'undefined' ? localStorage.getItem(AGENT_STYLES_STORAGE_KEY) : null);
  } catch {
    return parseAgentStyles(null);
  }
}

function writeStyles(styles: AgentStyles) {
  try {
    if (typeof localStorage === 'undefined') return;
    if (isDefaultStyles(styles)) localStorage.removeItem(AGENT_STYLES_STORAGE_KEY);
    else localStorage.setItem(AGENT_STYLES_STORAGE_KEY, serializeAgentStyles(styles));
  } catch {
    // Stockage plein ou refusé : le choix vaut pour cette session seulement.
  }
}

/** À placer tout en haut de l'application (_layout.tsx). */
export function AgentStylesProvider({ children }: { children: ReactNode }) {
  // Web : le rendu statique ne connaît pas le stockage ; on le lit après l'hydratation. Mobile : lisible tout de suite.
  const [styles, setStyles] = useState<AgentStyles>(() => (isWeb ? parseAgentStyles(null) : readStyles()));

  useEffect(() => {
    if (!isWeb) return;
    // Volontaire : on attend l'hydratation côté client avant de lire le stockage du navigateur.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setStyles(readStyles());
  }, []);

  const update = useCallback((change: (current: AgentStyles) => AgentStyles) => {
    setStyles((current) => {
      const next = change(current);
      writeStyles(next);
      return next;
    });
  }, []);

  const setStyle = useCallback(
    (key: AgentStyleKey, patch: Partial<AgentStyle>) =>
      // parseAgentStyle écarte toute valeur hors palette (et l'accessoire interdit au Master).
      update((current) => ({ ...current, [key]: parseAgentStyle({ ...current[key], ...patch }, key) })),
    [update],
  );
  const resetStyle = useCallback(
    (key: AgentStyleKey) => update((current) => ({ ...current, [key]: { ...DEFAULT_AGENT_STYLES[key] } })),
    [update],
  );

  const value = useMemo(() => ({ styles, setStyle, resetStyle }), [styles, setStyle, resetStyle]);
  return <AgentStylesContext.Provider value={value}>{children}</AgentStylesContext.Provider>;
}

/** Les styles des quatre personnages et de quoi les changer. */
export function useAgentStyles(): AgentStylesContextValue {
  return useContext(AgentStylesContext);
}
