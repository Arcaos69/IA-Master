/**
 * Décalage à appliquer sous une conversation pour que la zone de texte reste au-dessus du clavier.
 *
 * `keyboardTop` : ordonnée du haut du clavier, barre de suggestions comprise (null s'il est fermé).
 * `bottom` : ordonnée du bas de la conversation, dans le même repère que `keyboardTop`.
 * On compare deux positions plutôt que de soustraire des hauteurs : la « hauteur » de clavier
 * annoncée par Android ne compte pas la barre de navigation, qui se trouve pourtant sous le clavier.
 * Jamais négatif ; 0 si le clavier est fermé ou ne dépasse pas le bas de la conversation.
 */
export function keyboardGap(keyboardTop: number | null, bottom: number): number {
  if (keyboardTop === null || !Number.isFinite(keyboardTop) || !Number.isFinite(bottom)) return 0;
  if (keyboardTop <= 0) return 0;
  return Math.max(0, bottom - keyboardTop);
}
