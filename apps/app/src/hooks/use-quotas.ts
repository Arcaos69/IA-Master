import type { QuotaReading } from '@ia-master/core';
import { useCallback, useEffect, useState } from 'react';

import { errorMessage } from '@/lib/errors';
import { listQuotas, watchQuotas } from '@/lib/quotas';

/** Mesures de quotas tenues à jour ; `now` avance chaque minute pour les comptes à rebours. */
export function useQuotas() {
  const [readings, setReadings] = useState<QuotaReading[] | null>(null);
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

  useEffect(() => {
    const first = setTimeout(reload, 0);
    const stop = watchQuotas(reload);
    const tick = setInterval(() => setNow(Date.now()), 60_000);
    return () => {
      clearTimeout(first);
      stop();
      clearInterval(tick);
    };
  }, [reload]);

  return { readings: readings ?? [], loading: readings === null && !error, error, now, reload };
}
