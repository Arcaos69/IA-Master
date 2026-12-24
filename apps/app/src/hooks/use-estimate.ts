import {
  accuracyLine,
  buildCards,
  costsFrom,
  estimateFinish,
  historySamples,
  mergeSamples,
  replayAccuracy,
  type AgentInput,
  type ClaudeFocus,
  type ClaudeUrgence,
  type CostRow,
  type Estimate,
  type HistoryInput,
  type QuotaReading,
} from '@ia-master/core';
import { useEffect, useMemo, useState } from 'react';

import { loadEstimateHistory } from '@/lib/historique';
import { screenCache } from '@/lib/screen-cache';

const MINUTE = 60_000;
const HISTORY_KEY = 'estimate-history';

type Loaded = { input: HistoryInput; at: number };

/**
 * Heure de fin estimée des chantiers ouverts. Calcul local (fonctions pures de @ia-master/core) : aucune IA. L'historique
 * des 30 jours est lu une fois au chargement ; les coûts et la justesse mesurée ne sont calculés qu'à ce moment-là.
 * Ensuite on ne recalcule l'heure que quand les données, les quotas ou la minute changent (pas à chaque seconde).
 */
export function useEstimate(
  data: AgentInput | null,
  readings: QuotaReading[],
  projectId: string | null,
  now: number,
  slots: number,
  focus: ClaudeFocus | null,
  urgence: ClaudeUrgence | null,
): { estimate: Estimate | null; minuteNow: number; accuracy: string | null } {
  // Sans cet historique (requête en échec), on se contente des chantiers déjà chargés et de coûts par défaut.
  // Le dernier historique lu sert tout de suite à la réouverture, le temps de le relire.
  const [loaded, setLoaded] = useState<Loaded | null>(() => screenCache.get<Loaded>(HISTORY_KEY));
  useEffect(() => {
    let alive = true;
    const at = Date.now();
    const ticket = screenCache.ticket();
    loadEstimateHistory(at).then(
      (input) => {
        screenCache.set(HISTORY_KEY, { input, at }, ticket);
        if (alive) setLoaded({ input, at });
      },
      // En échec, l'historique déjà lu reste utilisé.
      () => {},
    );
    return () => {
      alive = false;
    };
  }, []);

  const past = useMemo(() => {
    if (!loaded) return null;
    const { input } = loaded;
    const kindOf = new Map(input.chats.map((c) => [c.id, c.kind as string]));
    const rows: CostRow[] = input.messages.map((m) => ({
      kind: kindOf.get(m.chat_id) ?? null,
      created_at: m.created_at,
      updated_at: m.updated_at,
      profile_id: m.profile_id,
      model: m.model,
      usage: m.usage,
    }));
    const history = historySamples(input, loaded.at);
    return { history, costs: costsFrom(rows, loaded.at), accuracy: accuracyLine(replayAccuracy(history)) };
  }, [loaded]);

  const fallbackCosts = useMemo(() => costsFrom([], 0), []);
  const minuteNow = Math.floor(now / MINUTE) * MINUTE;
  const estimate = useMemo(() => {
    if (!data) return null;
    // Les cartes de tous les projets : l'ordre de passage est celui du serveur, tous projets confondus.
    const cards = buildCards(data, { now: minuteNow });
    // Les chantiers déjà à l'écran complètent l'historique (fusionnés depuis son chargement).
    const history = mergeSamples(past?.history ?? [], historySamples(data, minuteNow));
    const quota = { costs: past?.costs ?? fallbackCosts, focus, urgence };
    return estimateFinish({ cards, history, readings, now: minuteNow, projectId, quota, slots });
  }, [data, past, fallbackCosts, readings, projectId, minuteNow, slots, focus, urgence]);
  return { estimate, minuteNow, accuracy: past?.accuracy ?? null };
}
