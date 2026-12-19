// Le fouet du Master (clin d'œil du Plateau) : un petit sprite en View, à côté du Master, qui déborde vers la ligne de
// production. Trois images : fouet levé (repos), fouet tendu, claquement avec son éclat. Aucune violence montrée.
import { useEffect, useState } from 'react';
import { View } from 'react-native';

const PX = 4;
const HANDLE = '#785A3C'; // le brun du manche (palette du sprite)
const SPARK = '#E6B422'; // l'éclat du claquement (or de la scène)

// 5 colonnes × 7 lignes. H : manche, L : lanière (encre du thème), g : éclat.
const FRAMES: readonly (readonly string[])[] = [
  ['.LLL.', 'L...L', 'L....', 'H....', 'H....', '.....', '.....'],
  ['.....', '.....', '.....', 'HLLLL', 'H....', '.....', '.....'],
  ['.....', '.....', '.....', 'HLLL.', 'H..gL', '..ggg', '...g.'],
];

export const WHIP_COLS = 5;
export const WHIP_ROWS = 7;

/** Pose du claquement : 0 = levé (repos), 1 = tendu, 2 = claque avec l'éclat. */
export type WhipFrame = 0 | 1 | 2;

/** Le fouet, image figée. `ink` : la couleur de la lanière (lisible en thème clair comme en thème sombre). */
export function MasterWhip({ frame, ink, left, top }: { frame: WhipFrame; ink: string; left: number; top: number }) {
  const colors: Record<string, string> = { H: HANDLE, L: ink, g: SPARK };
  return (
    <View
      aria-hidden
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{ position: 'absolute', left, top, width: WHIP_COLS * PX, height: WHIP_ROWS * PX, pointerEvents: 'none' }}>
      {FRAMES[frame].flatMap((row, y) =>
        [...row].map((c, x) =>
          colors[c] ? <View key={`${x}-${y}`} style={{ position: 'absolute', left: x * PX, top: y * PX, width: PX, height: PX, backgroundColor: colors[c] }} /> : null,
        ),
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
