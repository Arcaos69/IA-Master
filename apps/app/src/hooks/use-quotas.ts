import type { QuotaReading, ScheduledResume } from '@ia-master/core';
import { useCallback, useEffect, useState } from 'react';

import { errorMessage } from '@/lib/errors';
import { cancelResume, listQuotas, listResumes, watchQuotas, watchResumes } from '@/lib/quotas';

/** Mesures de quotas et reprises programmées tenues à jour ; `now` avance chaque minute pour les comptes à rebours. */
export function useQuotas() {
  const [readings, setReadings] = useState<QuotaReading[] | null>(null);
  const [resumes, setResumes] = useState<ScheduledResume[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const reload = useCallback(async () => {
    try {
      setReadings(await listQuotas());
      setError(null);
    } catch (e) {
      setError(errorMessage(e));
    }
    setNow(Date.now());
  }, []);

  // Les reprises sont un plus : sans elles (base pas encore à jour), l'écran des quotas marche quand même.
  const reloadResumes = useCallback(async () => {
    try {
      setResumes(await listResumes());
    } catch {
      setResumes([]);
    }
  }, []);

  const cancel = useCallback(
    async (id: string) => {
      try {
        await cancelResume(id);
        setError(null);
      } catch (e) {
        setError(errorMessage(e));
      }
      await reloadResumes();
    },
    [reloadResumes],
  );

  useEffect(() => {
    const first = setTimeout(() => {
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
  }, [reload, reloadResumes]);

  return { readings: readings ?? [], resumes, cancel, loading: readings === null && !error, error, now, reload };
}
