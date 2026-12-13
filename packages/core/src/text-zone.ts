/** Attribut posé (web) sur chaque zone de texte lisible de la conversation : bulle, rapport, information automatique. */
export const TEXT_ZONE_ATTR = 'data-bubble';

/** Zones où un double ou triple clic doit garder son comportement normal (sélection, saisie, liens, boutons). */
export const KEEP_SELECTOR = `[${TEXT_ZONE_ATTR}],input,textarea,select,a,button,[contenteditable="true"],[role="button"],[role="link"]`;

/** Ce qu'il faut d'un élément du DOM : `closest`. */
export type ClosestTarget = { closest(selector: string): unknown };

/**
 * Faut-il retenir (preventDefault) ce mousedown ? `detail` = nombre de clics rapprochés.
 * Oui seulement à partir du 2e clic, quand la cible n'est dans aucune zone à garder.
 */
export function shouldBlockMultiClick(detail: number, target: ClosestTarget | null): boolean {
  if (detail < 2 || !target) return false;
  return !target.closest(KEEP_SELECTOR);
}
