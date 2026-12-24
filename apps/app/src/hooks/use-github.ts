import { useCallback, useEffect, useRef, useState } from 'react';

import { GithubError } from '@/lib/github';
import { screenCache } from '@/lib/screen-cache';

type State<T> = { data: T | null; error: GithubError | null; loading: boolean };

/**
 * Comme useAsync, mais garde l'erreur GitHub entière (son code dit s'il faut connecter GitHub).
 * `load` doit garder la même identité d'un rendu à l'autre (sinon la lecture se relance en boucle) ;
 * `null` : rien à lire pour l'instant.
 * `key` (facultative) : la dernière réponse s'affiche tout de suite à la réouverture de l'écran, puis est relue.
 */
export function useGithub<T>(load: (() => Promise<T>) | null, key?: string) {
  const [state, setState] = useState<State<T>>(() => {
    const data = key ? screenCache.get<T>(key) : null;
    return { data, error: null, loading: data === null };
  });
  const generation = useRef(0);

  const run = useCallback(async () => {
    if (!load) return;
    const id = ++generation.current;
    const ticket = screenCache.ticket();
    try {
      const data = await load();
      if (id !== generation.current) return;
      if (key) screenCache.set(key, data, ticket);
      setState({ data, error: null, loading: false });
    } catch (e) {
      if (id !== generation.current) return;
      // Lecture refusée ou impossible : la réponse gardée ne doit plus être montrée comme vraie.
      if (key) screenCache.set(key, null, ticket);
      const error = e instanceof GithubError ? e : new GithubError(e instanceof Error ? e.message : String(e), 'network');
      setState({ data: null, error, loading: false });
    }
  }, [load, key]);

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
