import { useIsFocused } from 'expo-router';
import { useEffect, useState } from 'react';
import { AppState, Platform } from 'react-native';

/** Vrai tant que l'app est au premier plan (onglet web visible, appli ouverte). */
function useAppVisible(): boolean {
  const web = Platform.OS === 'web' && typeof document !== 'undefined';
  const [visible, setVisible] = useState(() => (web ? document.visibilityState === 'visible' : AppState.currentState === 'active'));
  useEffect(() => {
    if (web) {
      const on = () => setVisible(document.visibilityState === 'visible');
      document.addEventListener('visibilitychange', on);
      return () => document.removeEventListener('visibilitychange', on);
    }
    const sub = AppState.addEventListener('change', (s) => setVisible(s === 'active'));
    return () => sub.remove();
  }, [web]);
  return visible;
}

/**
 * Vrai quand l'écran est affiché et l'app au premier plan. Ailleurs, les minuteurs et les abonnements s'arrêtent ; un
 * effet qui en dépend relit tout de suite au retour.
 */
export function useScreenActive(): boolean {
  const focused = useIsFocused();
  const visible = useAppVisible();
  return focused && visible;
}
