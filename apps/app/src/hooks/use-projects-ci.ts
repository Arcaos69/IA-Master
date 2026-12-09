import { parseRepoUrl, repoFullName } from '@ia-master/core';
import { useFocusEffect } from 'expo-router';
import { useCallback, useMemo, useState } from 'react';

import { type CiLine, getGithubCi } from '@/lib/github';

/** Au plus 6 projets en cours sont affichés sur l'accueil : pas plus de dépôts interrogés. */
const MAX_REPOS = 6;

/**
 * État des tests (CI) des projets de l'accueil, en une seule demande à la fonction « github » (60 s de cache).
 * Sans GitHub relié, ou si GitHub ne répond pas, il n'y a simplement pas de pastille : aucune erreur affichée.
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
  const [ci, setCi] = useState<Record<string, CiLine>>({});

  useFocusEffect(
    useCallback(() => {
      if (!key) return;
      let alive = true;
      getGithubCi(key.split(','))
        .then((result) => alive && setCi(result))
        .catch(() => alive && setCi({}));
      return () => {
        alive = false;
      };
    }, [key]),
  );
  return key ? ci : {};
}
