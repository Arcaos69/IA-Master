/**
 * Fenêtre d'affichage d'une longue conversation : on ne monte à l'écran que les derniers messages, et on en ajoute par
 * paquets à la demande (une conversation de plusieurs centaines de longues réponses en markdown gèle un téléphone).
 */

/** Messages affichés à l'ouverture, et ajoutés à chaque appui sur « Voir les messages précédents ». */
export const MESSAGES_PAGE = 30;

/** Messages lus au départ (les plus récents) ; les plus anciens se chargent à la demande. */
export const MESSAGES_LOAD = 80;

/** Les `shown` derniers messages (la liste est triée du plus ancien au plus récent). */
export function visibleMessages<T>(messages: readonly T[], shown: number): T[] {
  const count = Math.max(0, Math.floor(shown));
  return count >= messages.length ? [...messages] : messages.slice(messages.length - count);
}

/**
 * Messages affichés quand la fenêtre commence au message `firstId` : tout ce qui suit, nouveautés comprises (la fenêtre
 * ne glisse pas quand un message arrive). Début inconnu ou disparu : les `fallback` derniers.
 */
export function visibleFrom<T extends { id: string }>(messages: readonly T[], firstId: string | null, fallback: number): T[] {
  const at = firstId === null ? -1 : messages.findIndex((m) => m.id === firstId);
  return at >= 0 ? messages.slice(at) : visibleMessages(messages, fallback);
}

/** Identifiant du premier message d'une fenêtre qui montre les `count` derniers (null : liste vide). */
export function windowStartId(messages: readonly { id: string }[], count: number): string | null {
  return visibleMessages(messages, count)[0]?.id ?? null;
}

/** Messages encore cachés : ceux déjà lus mais non affichés, plus ceux restés sur le serveur. */
export function hiddenCount(loaded: number, shown: number, olderOnServer: number): number {
  return Math.max(0, loaded - shown) + Math.max(0, olderOnServer);
}

/** Nombre de messages affichés après un appui sur le bouton (jamais plus que ce qui existe). */
export function nextShown(shown: number, loaded: number, olderOnServer: number): number {
  return Math.min(shown + MESSAGES_PAGE, loaded + Math.max(0, olderOnServer));
}

/** Combien de messages plus anciens aller chercher sur le serveur pour afficher `target` messages (0 : déjà lus). */
export function olderToFetch(loaded: number, target: number, olderOnServer: number): number {
  return Math.min(Math.max(0, target - loaded), Math.max(0, olderOnServer));
}

/** Texte du bouton du haut de la liste. */
export function previousLabel(hidden: number): string {
  return `Voir les messages précédents (${hidden})`;
}
