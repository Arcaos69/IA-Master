/** Dernières données affichées, gardées en mémoire pour qu'un écran rouvert s'affiche tout de suite. */
export function createScreenCache() {
  const entries = new Map<string, unknown>();
  let owner: string | null = null;
  // Avance à chaque changement de compte : une lecture lancée avant n'écrit plus rien.
  let epoch = 0;
  return {
    get<T>(key: string): T | null {
      return (entries.get(key) as T | undefined) ?? null;
    },
    /** À prendre au départ d'une lecture, à rendre à `set` à son arrivée. */
    ticket(): number {
      return epoch;
    },
    set(key: string, value: unknown, ticket: number): void {
      if (ticket === epoch && owner !== null) entries.set(key, value);
    },
    /** Compte connecté (null : personne). Tout ce qui appartenait à un autre compte est effacé. */
    setOwner(next: string | null): void {
      if (next === owner) return;
      owner = next;
      epoch += 1;
      entries.clear();
    },
  };
}
