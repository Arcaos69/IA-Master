import { errorMessage } from '@/lib/errors';
import { useCallback, useEffect, useRef, useState } from 'react';

type State<T> = { data: T | null; error: string | null; loading: boolean };

/** Charge une donnée asynchrone et expose `reload` pour la rafraîchir après une modification. */
export function useAsync<T>(load: () => Promise<T>) {
  const [state, setState] = useState<State<T>>({ data: null, error: null, loading: true });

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
    try {
      const data = await load();
      if (latest()) setState({ data, error: null, loading: false });
    } catch (e) {
      if (latest()) setState((s) => ({ ...s, error: errorMessage(e), loading: false }));
    }
  }, [load]);

  useEffect(() => {
    reload();
  }, [reload]);

  return { ...state, reload };
}
