import { reuseUnchanged, type QuotaReading } from '@ia-master/core';
import { useCallback, useEffect, useState } from 'react';

import { useScreenActive } from '@/hooks/use-screen-active';
import { errorMessage } from '@/lib/errors';
import { cancelResume, listQuotas, listResumes, watchQuotas, watchResumes, type ListedResume } from '@/lib/quotas';
import { screenCache } from '@/lib/screen-cache';

/**
 * Mesures de quotas et reprises programmées tenues à jour tant que l'écran est visible ; `now` avance chaque minute pour
 * les comptes à rebours.
 */
export function useQuotas() {
  const [readings, setReadings] = useState<QuotaReading[] | null>(() => screenCache.get<QuotaReading[]>('quotas'));
  const [resumes, setResumes] = useState<ListedResume[]>(() => screenCache.get<ListedResume[]>('resumes') ?? []);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const active = useScreenActive();

  const reload = useCallback(async () => {
    const ticket = screenCache.ticket();
    try {
      const next = await listQuotas();
      screenCache.set('quotas', next, ticket);
      setReadings((prev) => reuseUnchanged(prev, next));
      setError(null);
    } catch (e) {
      setError(errorMessage(e));
    }
    setNow(Date.now());
  }, []);

  // Les reprises sont un plus : sans elles (base pas encore à jour), l'écran des quotas marche quand même.
  const reloadResumes = useCallback(async () => {
    const ticket = screenCache.ticket();
    try {
      const next = await listResumes();
      screenCache.set('resumes', next, ticket);
      setResumes((prev) => reuseUnchanged(prev, next));
    } catch {
      setResumes([]);
    }
  }, []);

  /** Annule une reprise. Rend le message d'erreur, ou null. */
  const cancel = useCallback(
    async (id: string) => {
      let failed: string | null = null;
      try {
        await cancelResume(id);
      } catch (e) {
        failed = errorMessage(e);
      }
      setError(failed);
      await reloadResumes();
      return failed;
    },
    [reloadResumes],
  );

  useEffect(() => {
    if (!active) return;
    const first = setTimeout(() => {
      setNow(Date.now());
      reload();
      reloadResumes();
    }, 0);
    const stop = watchQuotas(reload);
    const stopResumes = watchResumes(reloadResumes);
    const tick = setInterval(() => setNow(Date.now()), 60_000);
    return () => {
      clearTimeout(first);
      stop();
      stopResumes();
      clearInterval(tick);
    };
  }, [active, reload, reloadResumes]);

  return { readings: readings ?? [], resumes, cancel, loading: readings === null && !error, error, now, reload };
}
