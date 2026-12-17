// Mode focus : lecture (avec un cache court) du compte Claude à finir avant l'autre, enregistré dans ai_choices.
import { type AiChoice, type ClaudeFocus, focusFromChoice } from '@ia-master/core';

export type FocusSource = {
  /** Mode focus actuel, ou null. Une erreur de lecture donne null (comportement normal) : jamais d'exception. */
  get: () => Promise<ClaudeFocus | null>;
  /** Le focus est terminé (semaine pleine) : remet les deux colonnes à null si possible. Ne lève jamais d'erreur. */
  end: () => Promise<void>;
};

export const FOCUS_CACHE_MS = 30_000;

/**
 * `read` : ma ligne de ai_choices ; `clear` : remet focus_profile_id et focus_until à null pour cette ligne.
 * Le résultat est gardé `ttlMs` (30 s) pour ne pas interroger la base à chaque évènement.
 */
export function createFocusSource(o: {
  read: () => Promise<Pick<AiChoice, 'owner_id' | 'focus_profile_id' | 'focus_until'> | null>;
  clear: (ownerId: string) => Promise<void>;
  now?: () => number;
  ttlMs?: number;
}): FocusSource {
  const now = o.now ?? Date.now;
  const ttl = o.ttlMs ?? FOCUS_CACHE_MS;
  let cached: { at: number; ownerId: string | null; focus: ClaudeFocus | null } | null = null;
  return {
    async get() {
      if (cached && now() - cached.at < ttl) return cached.focus;
      try {
        const row = await o.read();
        cached = { at: now(), ownerId: row?.owner_id ?? null, focus: focusFromChoice(row) };
        return cached.focus;
      } catch {
        return null;
      }
    },
    async end() {
      const ownerId = cached?.ownerId;
      // Quoi qu'il arrive, le focus ne compte plus pour les 30 prochaines secondes (la semaine est pleine).
      cached = { at: now(), ownerId: ownerId ?? null, focus: null };
      if (!ownerId) return;
      try {
        await o.clear(ownerId);
      } catch {
        // La règle « semaine pleine = plus de focus » suffit : la base sera remise à zéro au prochain passage.
        cached = null;
      }
    },
  };
}
