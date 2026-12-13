// Entrée d'un NOUVEAU message dans la conversation : léger glissement de bas en haut avec fondu (fil d'interface de
// Reanimated, aucun setState par image). Les messages déjà là à l'ouverture ou chargés plus haut n'ont aucune animation,
// et la réduction des animations du système est respectée.
import { useState, type ReactNode } from 'react';
import Animated, { Easing, FadeInDown, ReduceMotion } from 'react-native-reanimated';

const DURATION = 220;
const CURVE = Easing.out(Easing.cubic);

const FOR_ME = FadeInDown.duration(DURATION).easing(CURVE).reduceMotion(ReduceMotion.System);
/** La réponse de l'IA apparaît juste après le message d'Antoine. */
const FOR_AI = FadeInDown.duration(DURATION).delay(90).easing(CURVE).reduceMotion(ReduceMotion.System);

/**
 * La nouveauté n'est jugée qu'une fois, au montage : le message qui passe de « local » à « vrai » garde la même clé, ne se
 * remonte pas et ne rejoue donc jamais l'animation.
 */
export function MessageEntrance({
  known,
  ids,
  mine,
  children,
}: {
  /** Ids déjà affichés (présents à l'ouverture, chargés plus haut ou déjà vus) : ils ne s'animent pas. */
  known: { current: Set<string> };
  ids: string[];
  mine: boolean;
  children: ReactNode;
}) {
  const [entering] = useState(() => (ids.some((id) => known.current.has(id)) ? undefined : mine ? FOR_ME : FOR_AI));
  return <Animated.View entering={entering}>{children}</Animated.View>;
}
