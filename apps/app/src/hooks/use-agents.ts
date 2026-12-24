import type { AgentInput, Project } from '@ia-master/core';
import { useCallback, useEffect, useRef, useState } from 'react';

import { useScreenActive } from '@/hooks/use-screen-active';
import { loadAgentsData, watchAgents } from '@/lib/agents';
import { listProjects } from '@/lib/data';
import { errorMessage } from '@/lib/errors';
import { screenCache } from '@/lib/screen-cache';

/**
 * Écart minimal entre deux rechargements complets. Un rechargement lit des centaines de messages : le refaire à chaque
 * changement (toutes les secondes quand une IA travaille, sur chaque appareil) a dépassé le quota de trafic gratuit de
 * Supabase le 15/12/2026.
 */
export const AGENTS_RELOAD_MIN_MS = 15_000;

/**
 * Pas de l'horloge de l'écran. Les durées à la seconde ont leur propre horloge (`LiveElapsed`) : la scène, les
 * personnages et les estimations n'ont pas à être recalculés chaque seconde.
 */
const CLOCK_MS = 10_000;

/** Au-delà de cet âge sans être suivie en direct, une donnée est signalée comme ancienne. */
const FRESH_MS = 30_000;

type Snapshot = { data: AgentInput; projects: Project[]; confirmedAt: number };

const CACHE_KEY = 'agents';

/**
 * Chantiers, messages et projets de l'écran « Agents », tenus à jour en direct, mais seulement quand l'écran est
 * affiché et l'app au premier plan : ailleurs, aucun abonnement ni rechargement. Les changements sont regroupés en un
 * rechargement au plus toutes les 15 s. Les dernières données déjà vues s'affichent tout de suite ; `stale` dit
 * qu'elles datent et ne sont pas encore actualisées.
 */
export function useAgents() {
  const [cached] = useState(() => screenCache.get<Snapshot>(CACHE_KEY));
  const [data, setData] = useState<AgentInput | null>(cached?.data ?? null);
  const [projects, setProjects] = useState<Project[]>(cached?.projects ?? []);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  /** Dernier instant où les données affichées étaient sûres : lues, ou suivies en direct depuis. */
  const [confirmedAt, setConfirmedAt] = useState(cached?.confirmedAt ?? 0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inFlight = useRef(false);
  const again = useRef(false);
  const lastLoad = useRef(0);
  const active = useScreenActive();

  const reload = useCallback(async () => {
    if (inFlight.current) {
      again.current = true;
      return;
    }
    inFlight.current = true;
    // Un changement arrivé pendant le chargement relance un chargement (boucle : pas d'appel récursif).
    do {
      again.current = false;
      lastLoad.current = Date.now();
      const ticket = screenCache.ticket();
      try {
        const [next, list] = await Promise.all([loadAgentsData(), listProjects()]);
        const at = Date.now();
        screenCache.set(CACHE_KEY, { data: next, projects: list, confirmedAt: at }, ticket);
        setData(next);
        setProjects(list);
        setConfirmedAt(at);
        setError(null);
      } catch (e) {
        setError(errorMessage(e));
      }
      setNow(Date.now());
    } while (again.current);
    inFlight.current = false;
  }, []);

  useEffect(() => {
    if (!active) return;
    // De retour sur l'écran : rechargé tout de suite si la dernière lecture date, sinon au prochain créneau.
    const schedule = () => {
      if (timer.current) return;
      const wait = Math.max(0, lastLoad.current + AGENTS_RELOAD_MIN_MS - Date.now());
      timer.current = setTimeout(() => {
        timer.current = null;
        void reload();
      }, wait);
    };
    schedule();
    let live = false;
    let lost = false;
    const stop = watchAgents(schedule, (on) => {
      live = on;
      // Suivi rétabli après une coupure : des changements ont pu être manqués, on relit (au prochain créneau).
      if (on && lost) schedule();
      lost = !on;
    });
    const beat = () => {
      const at = Date.now();
      const followed = live;
      setNow(at);
      // Sans suivi en direct, la donnée vieillit : seule une nouvelle lecture la confirme.
      setConfirmedAt((seen) => (followed && at - seen <= FRESH_MS ? at : seen));
    };
    // Tout de suite au retour : l'heure affichée datait du départ de l'écran.
    const first = setTimeout(beat, 0);
    const tick = setInterval(beat, CLOCK_MS);
    return () => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
      stop();
      clearTimeout(first);
      clearInterval(tick);
    };
  }, [active, reload]);

  const stale = data !== null && (error !== null || now - confirmedAt > FRESH_MS);
  return { data, projects, error, loading: data === null && !error, stale, now, reload };
}
