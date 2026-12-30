// Le fouet du Master (clin d'œil du Plateau) : dessiné avec des vues arrondies, tenu dans sa main droite et débordant
// vers la ligne de production. Trois images : fouet levé (repos), fouet tendu, claquement avec son éclat. Aucune violence
// montrée.
import { angleDeg } from '@ia-master/core';
import { useEffect, useState } from 'react';
import { View } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';

const HANDLE = '#8A5A33';
const HANDLE_HI = '#C08A55';
const EDGE = '#0A0908';
const SPARK = '#E6B422';
const SPARK_HI = '#F7D56A';

/** Pose du claquement : 0 = levé (repos), 1 = tendu, 2 = claque avec l'éclat. */
export type WhipFrame = 0 | 1 | 2;

/** Inclinaison du manche, en degrés, pour chaque image. */
const ANGLE = [-62, -14, 8] as const;

/**
 * Le fouet. (`left`, `top`) est le centre de la main qui le tient ; `ink` : la couleur de la lanière (lisible en thème
 * clair comme en thème sombre).
 */
export function MasterWhip({ frame, ink, left, top }: { frame: WhipFrame; ink: string; left: number; top: number }) {
  const angle = useSharedValue<number>(ANGLE[frame]);
  useEffect(() => {
    angle.value = withTiming(ANGLE[frame], { duration: 110 });
  }, [angle, frame]);
  // La boîte est nulle : la rotation se fait autour de la main.
  const swing = useAnimatedStyle(() => ({ transform: [{ rotate: angleDeg(angle.value) }] }));
  return (
    <View
      aria-hidden
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{ position: 'absolute', left, top, width: 0, height: 0, pointerEvents: 'none' }}>
      <Animated.View style={[{ position: 'absolute', left: 0, top: 0, width: 0, height: 0 }, swing]}>
        <View style={{ position: 'absolute', left: -4, top: -3, width: 20, height: 6, borderRadius: 3, backgroundColor: HANDLE, borderWidth: 1, borderColor: EDGE }} />
        <View style={{ position: 'absolute', left: 0, top: -2, width: 12, height: 1.5, borderRadius: 1, backgroundColor: HANDLE_HI }} />
        <View style={{ position: 'absolute', left: 12, top: -3.5, width: 3, height: 7, borderRadius: 1.5, backgroundColor: SPARK }} />
        {frame === 0 ? (
          // Au repos, la lanière retombe en boucle.
          <>
            {/* L'attache : relie le manche au début de la boucle. */}
            <View style={{ position: 'absolute', left: 14, top: -2, width: 10, height: 2.5, borderRadius: 1.5, backgroundColor: ink }} />
            <View
              style={{
                position: 'absolute',
                left: 14,
                top: -2,
                width: 16,
                height: 20,
                borderColor: ink,
                borderWidth: 2.5,
                borderLeftColor: 'transparent',
                borderRadius: 10,
              }}
            />
          </>
        ) : (
          <>
            <View style={{ position: 'absolute', left: 15, top: -1.25, width: 14, height: 2.5, borderRadius: 1.5, backgroundColor: ink }} />
            <View style={{ position: 'absolute', left: 27, top: 0.5, width: 12, height: 2, borderRadius: 1, backgroundColor: ink, transform: [{ rotate: '14deg' }] }} />
          </>
        )}
      </Animated.View>
      {frame === 2 && (
        // L'éclat, au bout de la lanière.
        <View style={{ position: 'absolute', left: 39, top: 8, width: 0, height: 0 }}>
          {[0, 45, 90, 135].map((deg) => (
            <View
              key={deg}
              style={{ position: 'absolute', left: -8, top: -1.25, width: 16, height: 2.5, borderRadius: 1.5, backgroundColor: SPARK, transform: [{ rotate: `${deg}deg` }] }}
            />
          ))}
          <View style={{ position: 'absolute', left: -3.5, top: -3.5, width: 7, height: 7, borderRadius: 3.5, backgroundColor: SPARK_HI }} />
        </View>
      )}
    </View>
  );
}

const CRACK_MS = 150; // une image de claquement dure 150 ms (jamais en continu : un claquement toutes les 4 à 6 s)
const MIN_WAIT = 4000;
const MAX_WAIT = 6000;

/**
 * Le rythme du claquement : toutes les 4 à 6 s, le fouet se tend puis claque (≈ 300 ms au total). `count` augmente à
 * chaque claquement (les sous-agents sursautent). Inactif (hors onglet, mouvements réduits, pas de fouet) : aucun
 * minuteur, fouet levé.
 */
export function useWhipCrack(active: boolean): { frame: WhipFrame; count: number } {
  const [state, setState] = useState<{ frame: WhipFrame; count: number }>({ frame: 0, count: 0 });
  useEffect(() => {
    if (!active) return;
    const timers: ReturnType<typeof setTimeout>[] = [];
    const wait = () => {
      timers.push(
        setTimeout(() => {
          setState((s) => ({ frame: 1, count: s.count + 1 }));
          timers.push(setTimeout(() => setState((s) => ({ ...s, frame: 2 })), CRACK_MS));
          timers.push(
            setTimeout(() => {
              setState((s) => ({ ...s, frame: 0 }));
              wait();
            }, CRACK_MS * 2),
          );
        }, MIN_WAIT + Math.random() * (MAX_WAIT - MIN_WAIT)),
      );
    };
    wait();
    return () => timers.forEach(clearTimeout);
  }, [active]);
  // Inactif : fouet levé, quelle que soit l'image gardée en mémoire (les minuteurs sont déjà arrêtés).
  return active ? state : { frame: 0, count: state.count };
}
