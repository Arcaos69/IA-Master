/** Plateformes de l'app (valeurs de `Platform.OS` de React Native). */
export type LayoutPlatform = 'ios' | 'android' | 'web' | 'windows' | 'macos';

/**
 * Marge à laisser sous le contenu d'un écran, sans compter le web (géré à part).
 *
 * Sur Android, les onglets natifs placent déjà le contenu AU-DESSUS de la barre :
 * ajouter la hauteur de la barre (`tabInset`) compterait la marge deux fois
 * (vide noir sous la zone de texte). On ne garde donc que `extra`.
 * Ailleurs (iOS…), la marge de la barre est conservée.
 */
export function bottomInset(platform: LayoutPlatform | string, tabInset: number, extra: number): number {
  return platform === 'android' ? extra : tabInset + extra;
}
