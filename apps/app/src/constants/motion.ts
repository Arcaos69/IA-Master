import { FadeInDown, ReduceMotion } from 'react-native-reanimated';

/**
 * Entrée des cartes d'un écran : courte, en opacité et translation, coupée si l'appareil demande moins d'animations. Le
 * décalage est plafonné pour qu'une longue liste n'attende pas.
 */
export const enter = (rank: number) =>
  FadeInDown.duration(200)
    .delay(Math.min(rank, 4) * 30)
    .reduceMotion(ReduceMotion.System);
