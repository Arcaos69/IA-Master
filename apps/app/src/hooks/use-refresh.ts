import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef } from 'react';

import { useScreenActive } from '@/hooks/use-screen-active';

/**
 * Relit quand on revient sur l'écran, pas à sa première ouverture (useAsync vient de le faire). `refresh` doit être
 * stable.
 */
export function useRefreshOnReturn(refresh: () => void) {
  const opened = useRef(false);
  useFocusEffect(
    useCallback(() => {
      if (opened.current) refresh();
      opened.current = true;
    }, [refresh]),
  );
}

/**
 * Écran qui avance tout seul : temps réel et relecture de secours, seulement tant qu'il est visible ; relu dès qu'on y
 * revient. `refresh` et `watch` doivent être stables.
 */
export function useLiveRefresh(refresh: () => void, watch: (onChange: () => void) => () => void, everyMs: number) {
  const active = useScreenActive();
  const opened = useRef(false);
  useEffect(() => {
    if (!active) return;
    if (opened.current) refresh();
    opened.current = true;
    const stop = watch(refresh);
    const timer = setInterval(refresh, everyMs);
    return () => {
      stop();
      clearInterval(timer);
    };
  }, [active, refresh, watch, everyMs]);
}
