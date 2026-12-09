import { useCallback, useEffect, useRef, useState } from 'react';

import { GithubError } from '@/lib/github';

type State<T> = { data: T | null; error: GithubError | null; loading: boolean };

/**
 * Comme useAsync, mais garde l'erreur GitHub entière (son code dit s'il faut connecter GitHub).
 * `load` doit garder la même identité d'un rendu à l'autre (sinon la lecture se relance en boucle) ;
 * `null` : rien à lire pour l'instant.
 */
export function useGithub<T>(load: (() => Promise<T>) | null) {
  const [state, setState] = useState<State<T>>({ data: null, error: null, loading: true });
  const generation = useRef(0);

  const run = useCallback(async () => {
    if (!load) return;
    const id = ++generation.current;
    try {
      const data = await load();
      if (id === generation.current) setState({ data, error: null, loading: false });
    } catch (e) {
      if (id !== generation.current) return;
      const error = e instanceof GithubError ? e : new GithubError(e instanceof Error ? e.message : String(e), 'network');
      setState({ data: null, error, loading: false });
    }
  }, [load]);

  // Ignore la réponse d'une lecture dépassée (autre dépôt, écran fermé).
  const discard = useCallback(() => {
    generation.current++;
  }, []);

  useEffect(() => {
    // La lecture démarre ici ; l'état n'est écrit qu'à sa réponse.
    const timer = setTimeout(run, 0);
    return () => {
      clearTimeout(timer);
      discard();
    };
  }, [run, discard]);

  const reload = useCallback(() => {
    setState((s) => ({ ...s, loading: true }));
    return run();
  }, [run]);

  return load ? { ...state, reload } : { data: null, error: null, loading: false, reload };
}
