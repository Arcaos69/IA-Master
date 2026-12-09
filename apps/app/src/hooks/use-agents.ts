import type { AgentInput, Project } from '@ia-master/core';
import { useCallback, useEffect, useRef, useState } from 'react';

import { loadAgentsData, watchAgents } from '@/lib/agents';
import { listProjects } from '@/lib/data';
import { errorMessage } from '@/lib/errors';

/**
 * Chantiers, messages et projets de l'écran « Agents », tenus à jour en direct. Les changements arrivent en rafale
 * (un message s'écrit par petits morceaux) : on regroupe en un seul rechargement. `now` avance chaque seconde pour les
 * temps écoulés.
 */
export function useAgents() {
  const [data, setData] = useState<AgentInput | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inFlight = useRef(false);
  const again = useRef(false);

  const reload = useCallback(async () => {
    if (inFlight.current) {
      again.current = true;
      return;
    }
    inFlight.current = true;
    // Un changement arrivé pendant le chargement relance un chargement (boucle : pas d'appel récursif).
    do {
      again.current = false;
      try {
        const [next, list] = await Promise.all([loadAgentsData(), listProjects()]);
        setData(next);
        setProjects(list);
        setError(null);
      } catch (e) {
        setError(errorMessage(e));
      }
      setNow(Date.now());
    } while (again.current);
    inFlight.current = false;
  }, []);

  useEffect(() => {
    const first = setTimeout(reload, 0);
    const stop = watchAgents(() => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(reload, 500);
    });
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      clearTimeout(first);
      if (timer.current) clearTimeout(timer.current);
      stop();
      clearInterval(tick);
    };
  }, [reload]);

  return { data, projects, error, loading: data === null && !error, now, reload };
}
