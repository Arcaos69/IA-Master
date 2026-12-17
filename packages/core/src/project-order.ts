// Tri des projets : le plus récemment discuté en premier.

function time(value: string | null | undefined): number {
  if (!value) return Number.NaN;
  return Date.parse(value);
}

/**
 * Trie les projets par date de dernière activité de discussion (la plus récente d'abord).
 * `lastChatActivity` : identifiant de projet → date ISO de sa dernière activité de discussion.
 * Un projet sans discussion passe après tous ceux qui en ont ; entre eux, repli sur `updated_at`.
 * À égalité : nom (insensible à la casse), puis identifiant. Ne modifie pas la liste reçue.
 */
export function sortProjectsByLastChat<T extends { id: string; name: string; updated_at: string }>(
  projects: readonly T[],
  lastChatActivity: ReadonlyMap<string, string> | Readonly<Record<string, string>>,
): T[] {
  const lookup = (id: string): string | undefined =>
    lastChatActivity instanceof Map ? lastChatActivity.get(id) : (lastChatActivity as Record<string, string>)[id];
  const keyed = projects.map((project) => {
    const chat = time(lookup(project.id));
    const hasChat = !Number.isNaN(chat);
    const fallback = time(project.updated_at);
    return { project, hasChat, at: hasChat ? chat : Number.isNaN(fallback) ? -Infinity : fallback };
  });
  keyed.sort((a, b) => {
    if (a.hasChat !== b.hasChat) return a.hasChat ? -1 : 1;
    if (a.at !== b.at) return a.at > b.at ? -1 : 1;
    const byName = a.project.name.localeCompare(b.project.name, 'fr', { sensitivity: 'base' });
    if (byName !== 0) return byName;
    return a.project.id < b.project.id ? -1 : a.project.id > b.project.id ? 1 : 0;
  });
  return keyed.map((k) => k.project);
}
