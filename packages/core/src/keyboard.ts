/**
 * Décalage à appliquer sous une conversation pour que la zone de texte reste au-dessus du clavier.
 *
 * `keyboardHeight` : hauteur du clavier (0 s'il est fermé).
 * `distanceToBottom` : ce qui sépare déjà le bas de la conversation du bas de l'écran
 * (barre d'onglets, barre système). Le clavier recouvre cette zone : on ne décale que du reste,
 * sinon il resterait un vide entre la zone de texte et le clavier.
 * Jamais négatif ; 0 si le clavier est fermé ou ne dépasse pas le bas de la conversation.
 */
export function keyboardGap(keyboardHeight: number, distanceToBottom: number): number {
  if (!Number.isFinite(keyboardHeight) || keyboardHeight <= 0) return 0;
  const distance = Number.isFinite(distanceToBottom) ? Math.max(0, distanceToBottom) : 0;
  return Math.max(0, keyboardHeight - distance);
}
