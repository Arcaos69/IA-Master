import { parseRepoUrl, repoFullName, reuseUnchanged } from '@ia-master/core';
import { useFocusEffect } from 'expo-router';
import { useCallback, useMemo, useState } from 'react';

import { type CiLine, getGithubCi } from '@/lib/github';
import { screenCache } from '@/lib/screen-cache';

/** Au plus 6 projets en cours sont affichés sur l'accueil : pas plus de dépôts interrogés. */
const MAX_REPOS = 6;

type Pills = Record<string, CiLine>;

/**
 * État des tests (CI) des projets de l'accueil, en une seule demande à la fonction « github » (60 s de cache).
 * Sans GitHub relié, il n'y a simplement pas de pastille ; si GitHub ne répond pas, les dernières connues restent.
 * Aucune erreur affichée.
 */
export function useProjectsCi(projects: { status: string; repo_url: string }[] | null) {
  const key = useMemo(() => {
    const repos = (projects ?? [])
      .filter((p) => p.status === 'active')
      .slice(0, MAX_REPOS)
      .map((p) => parseRepoUrl(p.repo_url))
      .filter((r) => r !== null)
      .map(repoFullName);
    return [...new Set(repos)].join(',');
  }, [projects]);
  const [state, setState] = useState<{ key: string; ci: Pills }>({ key: '', ci: {} });

  useFocusEffect(
    useCallback(() => {
      if (!key) return;
      let alive = true;
      const ticket = screenCache.ticket();
      getGithubCi(key.split(','))
        .then((ci) => {
          screenCache.set(`ci:${key}`, ci, ticket);
          if (alive) setState((s) => ({ key, ci: reuseUnchanged(s.ci, ci) }));
        })
        .catch(() => {});
      return () => {
        alive = false;
      };
    }, [key]),
  );
  if (!key) return {};
  return state.key === key ? state.ci : (screenCache.get<Pills>(`ci:${key}`) ?? {});
}
