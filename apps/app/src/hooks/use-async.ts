import { reuseUnchanged } from '@ia-master/core';
import { errorMessage } from '@/lib/errors';
import { screenCache } from '@/lib/screen-cache';
import { useCallback, useEffect, useRef, useState } from 'react';

type State<T> = { key: string | undefined; data: T | null; error: string | null; loading: boolean };

/** État de départ : les dernières données connues de cette clé, s'il y en a. */
function initial<T>(key: string | undefined): State<T> {
  const data = key ? screenCache.get<T>(key) : null;
  return { key, data, error: null, loading: data === null };
}

/**
 * Charge une donnée asynchrone et expose `reload` pour la rafraîchir après une modification. Avec une `key`, l'écran
 * rouvert affiche tout de suite la dernière donnée lue, puis l'actualise sans repasser par un chargement ; une erreur
 * d'actualisation s'ajoute sans effacer ce qui est affiché.
 */
export function useAsync<T>(load: () => Promise<T>, key?: string) {
  const [state, setState] = useState<State<T>>(() => initial<T>(key));

  // Numéro des lectures lancées et de la dernière affichée : une réponse lente et plus ancienne (autre filtre, autre
  // écran) n'écrase jamais une plus récente.
  const order = useRef({ started: 0, shown: 0 });

  const reload = useCallback(async () => {
    const n = ++order.current.started;
    const latest = () => {
      if (n < order.current.shown) return false;
      order.current.shown = n;
      return true;
    };
    const ticket = screenCache.ticket();
    try {
      const data = await load();
      if (!latest()) return;
      if (key) screenCache.set(key, data, ticket);
      setState((s) => {
        // Rien n'a changé : mêmes références, aucun redessin.
        const next = s.key === key ? reuseUnchanged(s.data, data) : data;
        if (s.key === key && s.data === next && !s.error && !s.loading) return s;
        return { key, data: next, error: null, loading: false };
      });
    } catch (e) {
      if (latest()) setState((s) => ({ ...(s.key === key ? s : initial<T>(key)), error: errorMessage(e), loading: false }));
    }
  }, [load, key]);

  useEffect(() => {
    reload();
  }, [reload]);

  // La clé a changé et la lecture n'est pas revenue : jamais les données de l'ancienne clé.
  const { data, error, loading } = state.key === key ? state : initial<T>(key);
  return { data, error, loading, reload };
}
