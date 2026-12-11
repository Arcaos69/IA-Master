// Les questions du Master qui attendent Antoine, chargées UNE fois pour toute l'app (vue open_questions) : Atelier,
// onglets, liste des projets et conversation lisent la même liste. Marque aussi l'onglet du navigateur et l'icône de
// l'app installée.
import type { OpenQuestion } from '@ia-master/core';
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AppState, Platform } from 'react-native';

import { listOpenQuestions } from '@/lib/data';

/** Relecture régulière tant que la page est visible (pas d'abonnement temps réel à tous les messages). */
const POLL_MS = 25_000;

type Value = {
  questions: OpenQuestion[];
  /** Relit tout de suite (après un envoi, au retour sur une page). */
  refresh: () => void;
};

const OpenQuestions = createContext<Value>({ questions: [], refresh: () => {} });

export function useOpenQuestions(): Value {
  return useContext(OpenQuestions);
}

function visible(): boolean {
  return Platform.OS === 'web' ? document.visibilityState === 'visible' : AppState.currentState === 'active';
}

export function OpenQuestionsProvider({ children }: { children: ReactNode }) {
  /** null : pas encore lu (on ne touche pas à la pastille de l'icône avant de savoir). */
  const [questions, setQuestions] = useState<OpenQuestion[] | null>(null);
  // Une lecture partie avant un envoi et arrivée après ne doit pas faire réapparaître la question.
  const started = useRef(0);
  const applied = useRef(0);

  const refresh = useCallback(() => {
    const turn = ++started.current;
    listOpenQuestions().then(
      (list) => {
        if (turn < applied.current) return;
        applied.current = turn;
        setQuestions(list);
      },
      // Hors ligne ou base pas encore à jour : on garde la dernière liste connue.
      () => {},
    );
  }, []);

  useEffect(() => {
    refresh();
    const timer = setInterval(() => {
      if (visible()) refresh();
    }, POLL_MS);
    const back = AppState.addEventListener('change', (state) => {
      if (state === 'active') refresh();
    });
    return () => {
      clearInterval(timer);
      back.remove();
    };
  }, [refresh]);

  const count = questions?.length ?? null;
  useTitlePrefix(count ?? 0);
  useIconBadge(count);

  const value = useMemo(() => ({ questions: questions ?? [], refresh }), [questions, refresh]);
  return <OpenQuestions.Provider value={value}>{children}</OpenQuestions.Provider>;
}

/** « (1) » devant le titre de l'onglet, reposé à chaque fois que la navigation change le titre de la page. */
function useTitlePrefix(count: number) {
  useEffect(() => {
    if (Platform.OS !== 'web' || count === 0) return;
    const prefix = `(${count}) `;
    const apply = () => {
      if (!document.title.startsWith(prefix)) document.title = prefix + document.title;
    };
    apply();
    const observer = new MutationObserver(apply);
    observer.observe(document.head, { subtree: true, childList: true, characterData: true });
    return () => {
      observer.disconnect();
      if (document.title.startsWith(prefix.trim())) document.title = document.title.slice(prefix.length);
    };
  }, [count]);
}

type BadgeNavigator = { setAppBadge?: (count: number) => Promise<void>; clearAppBadge?: () => Promise<void> };

/** Pastille sur l'icône de l'app installée, quand l'appareil sait le faire. */
function useIconBadge(count: number | null) {
  useEffect(() => {
    if (Platform.OS !== 'web' || count === null) return;
    const nav = navigator as unknown as BadgeNavigator;
    const done = count > 0 ? nav.setAppBadge?.(count) : nav.clearAppBadge?.();
    done?.catch(() => {});
  }, [count]);
  // Déconnexion : plus de pastille.
  useEffect(
    () => () => {
      if (Platform.OS === 'web') (navigator as unknown as BadgeNavigator).clearAppBadge?.().catch(() => {});
    },
    [],
  );
}
