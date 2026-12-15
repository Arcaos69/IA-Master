import type { AgentInput, Project } from '@ia-master/core';
import { useIsFocused } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Platform } from 'react-native';

import { loadAgentsData, watchAgents } from '@/lib/agents';
import { listProjects } from '@/lib/data';
import { errorMessage } from '@/lib/errors';

/**
 * Écart minimal entre deux rechargements complets. Un rechargement lit des centaines de messages : le refaire à chaque
 * changement (toutes les secondes quand une IA travaille, sur chaque appareil) a dépassé le quota de trafic gratuit de
 * Supabase le 15/12/2026.
 */
export const AGENTS_RELOAD_MIN_MS = 15_000;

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
 * Chantiers, messages et projets de l'écran « Agents », tenus à jour en direct, mais seulement quand l'écran est
 * affiché et l'app au premier plan : ailleurs, aucun abonnement ni rechargement. Les changements sont regroupés en un
 * rechargement au plus toutes les 15 s. `now` avance chaque seconde pour les temps écoulés.
 */
export function useAgents() {
  const [data, setData] = useState<AgentInput | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inFlight = useRef(false);
  const again = useRef(false);
  const lastLoad = useRef(0);
  const focused = useIsFocused();
  const visible = useAppVisible();
  const active = focused && visible;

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
    const stop = watchAgents(schedule);
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
      stop();
      clearInterval(tick);
    };
  }, [active, reload]);

  return { data, projects, error, loading: data === null && !error, now, reload };
}
