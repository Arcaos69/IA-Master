import { Platform } from 'react-native';
import { FadeInDown, ReduceMotion } from 'react-native-reanimated';

/**
 * Entrée des cartes d'un écran : courte, en opacité et translation, coupée si l'appareil demande moins d'animations. Le
 * décalage est plafonné pour qu'une longue liste n'attende pas.
 */
export const enter = (rank: number) =>
  FadeInDown.duration(200)
    .delay(Math.min(rank, 4) * 30)
    .reduceMotion(ReduceMotion.System);

/**
 * Retour à l'appui, commun à tous les boutons, lignes et puces : appliqué dès le contact (style de `pressed`, sans
 * attente). Sur le web, global.css adoucit le relâchement et ajoute le survol et le contour clavier.
 */
export const PRESSED = {
  /** Lignes, puces, liens, cartes. */
  soft: { opacity: 0.7 },
  /** Boutons pleins ou encadrés : ils s'enfoncent un peu. */
  button: { opacity: 0.75, transform: [{ scale: 0.98 }] },
};

/** À étaler sur un `Pressable` : pose `data-appui` sur le web (voir global.css), rien sur téléphone. */
export const WEB_PRESS: object = Platform.OS === 'web' ? { dataSet: { appui: '' } } : {};
