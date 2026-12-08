import { isEngineOnline, listTargets, type Engine } from '@ia-master/core';
import { useCallback, useEffect, useState } from 'react';

import { listEngines, watchEngines } from '@/lib/chat';
import { errorMessage } from '@/lib/errors';

/** Moteurs d'Antoine, tenus à jour en temps réel (et réévalués chaque minute pour « hors ligne »). */
export function useEngines() {
  const [engines, setEngines] = useState<Engine[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const reload = useCallback(async () => {
    try {
      setEngines(await listEngines());
      setError(null);
    } catch (e) {
      setError(errorMessage(e));
    }
    setNow(Date.now());
  }, []);

  useEffect(() => {
    const first = setTimeout(reload, 0);
    const stop = watchEngines(reload);
    const timer = setInterval(reload, 30_000);
    return () => {
      clearTimeout(first);
      stop();
      clearInterval(timer);
    };
  }, [reload]);

  const list = engines ?? [];
  return {
    engines: list,
    loading: engines === null && !error,
    error,
    reload,
    targets: listTargets(list, now),
    anyOnline: list.some((e) => isEngineOnline(e, now)),
    isOnline: (e: Engine) => isEngineOnline(e, now),
  };
}
