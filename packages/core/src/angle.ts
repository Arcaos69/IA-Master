/**
 * Angle CSS (« 12.5deg ») tiré d'un calcul, arrondi à 3 décimales. JavaScript écrit les très petits nombres en notation
 * scientifique (Math.sin(Math.PI) donne 1.2e-16), que Reanimated refuse sur Android : l'application se fermait.
 * « worklet » : utilisable aussi dans useAnimatedStyle, sur le fil d'animation.
 */
export function angleDeg(value: number): string {
  'worklet';
  // Au-delà de 1e15, ce n'est plus un angle, et l'écriture scientifique reviendrait.
  if (!Number.isFinite(value) || Math.abs(value) >= 1e15) return '0deg';
  // Un « -0 » issu de l'arrondi s'écrit « 0 ».
  return `${Math.round(value * 1000) / 1000}deg`;
}
