import type { ViewStyle } from 'react-native';
import { cubicBezier, type CSSAnimationProperties } from 'react-native-reanimated';

/**
 * Les mouvements en boucle de l'atelier, en animations CSS de Reanimated : de vraies animations CSS sur le web, sur le fil
 * natif sur téléphone. Le JavaScript ne calcule rien pendant qu'elles tournent. On n'anime que transform et opacity.
 */

/** Ce qu’un mouvement a le droit d’animer. */
type Frame = Pick<ViewStyle, 'transform' | 'opacity'>;

export type Motion = Frame & Partial<CSSAnimationProperties<ViewStyle>>;

/** Instants échantillonnés d'un cycle : assez pour suivre un sinus, rebonds compris. */
const STOPS = Array.from({ length: 17 }, (_, i) => i / 16);

type Loop = {
  /** Durée d'un cycle, en ms. */
  period: number;
  /** Nombre de cycles ; -1 = en boucle. */
  reps?: number;
  stops?: number[];
};

/**
 * Le mouvement `frame(t)`, t de 0 à 1. À l'arrêt (`run` faux) : l'image de repos `frame(0)`, sans animation.
 * Un nombre de cycles fini garde l'image d'arrivée.
 */
export function motion(run: boolean, frame: (t: number) => Frame, { period, reps = -1, stops = STOPS }: Loop): Motion {
  const rest = frame(0);
  if (!run || period <= 0) return rest;
  const frames = stops.map((t) => [`${Math.round(t * 10000) / 100}%`, frame(t)] as const);
  const still = JSON.stringify(rest);
  // Rien ne bouge dans ce calque : pas d'animation à entretenir.
  if (frames.every(([, f]) => JSON.stringify(f) === still)) return rest;
  return {
    ...rest,
    animationName: Object.fromEntries(frames),
    animationDuration: period,
    animationTimingFunction: 'linear',
    animationIterationCount: reps < 0 ? 'infinite' : reps,
    animationFillMode: 'forwards',
  };
}

const INHALE: Frame = { transform: [{ scaleY: 1 }, { scaleX: 1 }] };

/** La respiration : un aller-retour de 1,5 s, chaque agent partant avec son propre retard. */
export function breathing(run: boolean, delay: number): Motion {
  if (!run) return INHALE;
  return {
    ...INHALE,
    animationName: { from: INHALE, to: { transform: [{ scaleY: 1.028 }, { scaleX: 0.992 }] } },
    animationDuration: 1500,
    animationDelay: delay,
    animationDirection: 'alternate',
    animationIterationCount: 'infinite',
    animationTimingFunction: cubicBezier(0.455, 0.03, 0.515, 0.955),
  };
}

const OPEN: Frame = { transform: [{ scaleY: 1 }] };

/** Le clignement : yeux ouverts 2,9 s, fermeture en 70 ms, réouverture en 110 ms. */
export function blinking(run: boolean, delay: number): Motion {
  if (!run) return OPEN;
  return {
    ...OPEN,
    animationName: { '0%': OPEN, '94.16%': OPEN, '96.43%': { transform: [{ scaleY: 0.12 }] }, '100%': OPEN },
    animationDuration: 3080,
    animationDelay: delay,
    animationIterationCount: 'infinite',
    animationTimingFunction: 'linear',
  };
}
