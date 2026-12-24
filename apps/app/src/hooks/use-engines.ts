import { isEngineOnline, listTargets, reuseUnchanged, type Engine } from '@ia-master/core';
import { useCallback, useEffect, useState } from 'react';

import { useScreenActive } from '@/hooks/use-screen-active';
import { listEngines, watchEngines } from '@/lib/chat';
import { errorMessage } from '@/lib/errors';
import { screenCache } from '@/lib/screen-cache';

/**
 * Moteurs d'Antoine, tenus à jour en temps réel (et réévalués toutes les 30 s pour « hors ligne ») tant que l'écran est
 * visible.
 */
export function useEngines() {
  const [engines, setEngines] = useState<Engine[] | null>(() => screenCache.get<Engine[]>('engines'));
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  // Relus depuis l'ouverture de l'écran : le cache seul peut être périmé.
  const [fresh, setFresh] = useState(false);
  const active = useScreenActive();

  const reload = useCallback(async () => {
    const ticket = screenCache.ticket();
    try {
      const next = await listEngines();
      screenCache.set('engines', next, ticket);
      setEngines((prev) => reuseUnchanged(prev, next));
      setError(null);
      setFresh(true);
    } catch (e) {
      setError(errorMessage(e));
    }
    setNow(Date.now());
  }, []);

  useEffect(() => {
    if (!active) return;
    const first = setTimeout(reload, 0);
    const stop = watchEngines(reload);
    const timer = setInterval(reload, 30_000);
    return () => {
      clearTimeout(first);
      stop();
      clearInterval(timer);
    };
  }, [active, reload]);

  const list = engines ?? [];
  return {
    engines: list,
    loading: engines === null && !error,
    error,
    reload,
    /** Null tant que les moteurs n'ont pas été relus avec succès : pour les résumés d'état. */
    known: fresh && !error ? list : null,
    now,
    targets: listTargets(list, now),
    anyOnline: list.some((e) => isEngineOnline(e, now)),
    isOnline: (e: Engine) => isEngineOnline(e, now),
  };
}
