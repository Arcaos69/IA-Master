import type { EngineCommand } from '@ia-master/core';
import { useEffect, useState } from 'react';

import { useScreenActive } from '@/hooks/use-screen-active';
import { errorMessage } from '@/lib/errors';
import { listCommands, watchCommands } from '@/lib/server';

/** Commandes récentes envoyées aux serveurs (`ids` séparés par des virgules), et `act` pour en envoyer une. */
export function useServerCommands(ids: string, reload: () => Promise<void>) {
  const [commands, setCommands] = useState<EngineCommand[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const active = useScreenActive();

  useEffect(() => {
    if (!active) return;
    let alive = true;
    const load = async () => {
      try {
        const list = await listCommands(ids ? ids.split(',') : []);
        if (alive) setCommands(list);
      } catch (e) {
        if (alive) setError(errorMessage(e));
      }
    };
    const first = setTimeout(load, 0);
    const stop = watchCommands(load);
    return () => {
      alive = false;
      clearTimeout(first);
      stop();
    };
  }, [active, ids, tick]);

  async function act(action: () => Promise<void>) {
    setError(null);
    try {
      await action();
      setTick((t) => t + 1);
      await reload();
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  return { commands, error, tick, act };
}
