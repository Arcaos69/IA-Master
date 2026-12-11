import { useCallback, useEffect, useRef, useState } from 'react';

import { type DeviceCode, GithubError, pollGithubConnect, startGithubConnect } from '@/lib/github';

export type ConnectPhase =
  | { kind: 'idle' }
  | { kind: 'starting' }
  /** Le code est affiché : Antoine le tape sur github.com/login/device. */
  | { kind: 'waiting'; code: DeviceCode }
  | { kind: 'connected'; login: string; avatar_url: string }
  | { kind: 'expired' }
  | { kind: 'denied' }
  | { kind: 'error'; message: string };

/** Interrogations ratées de suite (réseau) avant d'abandonner. */
const MAX_FAILURES = 3;

/**
 * Connexion à GitHub par code : demande le code, puis interroge la fonction toutes les `interval` secondes
 * (le délai donné par GitHub) jusqu'à l'accord, au refus ou à l'expiration. S'arrête si l'écran se ferme.
 */
export function useGithubConnect(onConnected: () => void) {
  const [phase, setPhase] = useState<ConnectPhase>({ kind: 'idle' });
  const generation = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const done = useRef(onConnected);
  useEffect(() => {
    done.current = onConnected;
  });

  const stop = useCallback(() => {
    generation.current++;
    clearTimeout(timer.current);
  }, []);

  useEffect(() => stop, [stop]);

  const cancel = useCallback(() => {
    stop();
    setPhase({ kind: 'idle' });
  }, [stop]);

  const start = useCallback(async () => {
    stop();
    const id = generation.current;
    setPhase({ kind: 'starting' });
    let code: DeviceCode;
    try {
      code = await startGithubConnect();
    } catch (e) {
      if (id === generation.current) setPhase({ kind: 'error', message: e instanceof Error ? e.message : String(e) });
      return;
    }
    if (id !== generation.current) return;
    setPhase({ kind: 'waiting', code });

    let failures = 0;
    const wait = (seconds: number) => {
      // Une seconde de marge : mieux vaut une réponse un peu tardive qu'un « slow_down » de GitHub.
      timer.current = setTimeout(check, (seconds + 1) * 1000);
    };
    const check = async () => {
      if (id !== generation.current) return;
      try {
        const result = await pollGithubConnect(code.flow);
        if (id !== generation.current) return;
        failures = 0;
        if (result.status === 'pending') return wait(result.interval);
        if (result.status === 'connected') {
          setPhase({ kind: 'connected', login: result.login, avatar_url: result.avatar_url });
          done.current();
        } else {
          setPhase({ kind: result.status });
        }
      } catch (e) {
        if (id !== generation.current) return;
        const transient = e instanceof GithubError && (e.code === 'network' || e.code === 'github_down');
        if (transient && ++failures < MAX_FAILURES) return wait(code.interval);
        setPhase({ kind: 'error', message: e instanceof Error ? e.message : String(e) });
      }
    };
    wait(code.interval);
  }, [stop]);

  return { phase, start, cancel };
}
