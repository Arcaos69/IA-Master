import {
  buildCards,
  estimateFinish,
  historySamples,
  mergeSamples,
  samplesFromRows,
  type AgentInput,
  type Estimate,
  type HistoryRow,
  type QuotaReading,
} from '@ia-master/core';
import { useEffect, useMemo, useState } from 'react';

import { listMergedForEstimate } from '@/lib/historique';

const MINUTE = 60_000;

/**
 * Heure de fin estimée des chantiers ouverts. Calcul local (fonction pure de @ia-master/core) : aucune IA. Une seule
 * requête légère au chargement (chantiers fusionnés des 30 derniers jours) ; ensuite on ne recalcule que quand les
 * données, les quotas ou la minute changent (pas à chaque seconde).
 */
export function useEstimate(
  data: AgentInput | null,
  readings: QuotaReading[],
  projectId: string | null,
  now: number,
): { estimate: Estimate | null; minuteNow: number } {
  const [rows, setRows] = useState<HistoryRow[]>([]);
  useEffect(() => {
    let alive = true;
    listMergedForEstimate(Date.now()).then(
      (r) => alive && setRows(r),
      () => alive && setRows([]), // sans cette requête, on se contente des chantiers déjà chargés
    );
    return () => {
      alive = false;
    };
  }, []);

  const minuteNow = Math.floor(now / MINUTE) * MINUTE;
  const estimate = useMemo(() => {
    if (!data) return null;
    // Les cartes de tous les projets : l'ordre de passage est celui du serveur, tous projets confondus.
    const cards = buildCards(data, { now: minuteNow });
    const history = mergeSamples(historySamples(data, minuteNow), samplesFromRows(rows));
    return estimateFinish({ cards, history, readings, now: minuteNow, projectId });
  }, [data, rows, readings, projectId, minuteNow]);
  return { estimate, minuteNow };
}
