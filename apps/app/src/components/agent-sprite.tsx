// Petits personnages en pixel art du schéma « Le Master et ses chantiers ». Tout est dessiné avec des View : une grille
// de 12×12 « pixels » décrite par des chaînes ci-dessous (aucune image). Les personnages sont originaux : un petit
// robot-ouvrier au corps sombre, aux touches vermillon, avec un « M » sur le torse.
import type { AgentPoseId } from '@ia-master/core';
import { useEffect, useMemo } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, { Easing, useAnimatedStyle, useReducedMotion, useSharedValue, withRepeat, withSequence, withTiming } from 'react-native-reanimated';

import { Accent } from '@/constants/theme';

const SIZE = 12;

/** Couleur de chaque lettre de la grille. « . » = transparent, « _ » = efface le pixel dessous (dans une surcouche). */
const PALETTE: Record<string, string> = {
  K: '#0A0908', // contour
  k: '#3D3731', // corps sombre
  o: Accent.primary, // touches vermillon
  s: '#E6C39A', // mains
  w: '#F2EBDD', // yeux, métal clair
  g: '#F2B63D', // or (couronne, sablier)
  y: '#F2B63D', // jaune (outil, loupe)
  b: '#6FB6D9', // verre
  r: '#E5503A', // rouge (échec)
};

/** Le personnage de base : casque sombre, yeux clairs, torse avec un « M » vermillon, ceinture vermillon. */
const BASE = [
  '....KKKK....',
  '...KkkkkK...',
  '...KwKKwK...',
  '...KkkkkK...',
  '..KKkkkkKK..',
  '.sKkokkokKs.',
  '.sKkooookKs.',
  '.sKkokkokKs.',
  '..KooooooK..',
  '...KkkKkkK..',
  '...KkkKkkK..',
  '..KKKK.KKKK.',
];

/** Surcouche du chef : une petite couronne dorée à la place du casque. */
const CROWN = [
  '...g.gg.g...',
  '...ggoogg...',
  '............',
  '............',
  '............',
  '............',
  '............',
  '............',
  '............',
  '............',
  '............',
  '............',
];

type Pose = {
  /** Dessinée sur le personnage, toujours visible. */
  over: string[];
  /** Éléments qui bougent (étincelles, sablier) : ils clignotent quand l'animation tourne. */
  anim?: string[];
  /** Mouvement du personnage entier. */
  motion?: 'bounce' | 'none';
};

const blank = (rows: Record<number, string>): string[] => Array.from({ length: SIZE }, (_, i) => rows[i] ?? '.'.repeat(SIZE));

const POSES: Record<AgentPoseId, Pose> = {
  // Il tape sur un ordinateur portable ; les touches vermillon clignotent.
  working: {
    over: blank({ 7: '...wKKKKw...', 8: '..wwwwwwww..' }),
    anim: blank({ 7: '....o.oo....' }),
    motion: 'bounce',
  },
  // Il attend avec un sablier doré à côté de la tête.
  queued: {
    over: blank({}),
    anim: blank({ 0: '.........ggg', 1: '.........gog', 2: '..........g.', 3: '.........gog', 4: '.........ggg' }),
  },
  // Il tient une loupe.
  review: {
    over: blank({ 3: '.........yyy', 4: '.........yby', 5: '.........yyy', 6: '..........K.', 7: '...........K' }),
  },
  // Il tient une clé à molette.
  fixing: {
    over: blank({ 2: '.........y.y', 3: '.........yyy', 4: '..........y.', 5: '..........y.', 6: '..........y.' }),
    motion: 'bounce',
  },
  // Le symbole de fusion (deux branches qui se rejoignent).
  merging: {
    over: blank({ 1: '.........o.o', 2: '.........o.o', 3: '..........o.', 4: '..........o.', 5: '..........o.' }),
  },
  // Les bras levés, des confettis.
  merged: {
    over: blank({
      0: 'y..........o',
      1: '............',
      2: '.s........s.',
      3: '.s........s.',
      4: '.s........s.',
      5: '._........_.',
      6: '._........_.',
      7: '._........_.',
    }),
  },
  // Au repos : une tasse fumante dans la main et un petit « z » qui clignote. Le chef ne rebondit pas dans cette pose.
  idle: {
    over: blank({ 6: '.........www', 7: '.........wKw', 8: '.........www' }),
    anim: blank({ 0: '.........ww.', 1: '..........w.', 2: '.........ww.' }),
    motion: 'none',
  },
  // En marche (utilisé par la nouvelle scène ; l'ancien schéma ne s'en sert pas).
  walk: {
    over: blank({}),
    motion: 'bounce',
  },
  // Une croix rouge.
  failed: {
    over: blank({ 0: '.........r.r', 1: '..........r.', 2: '.........r.r' }),
  },
};

/** Applique une surcouche sur une grille (« _ » efface, « . » laisse le dessous). */
function compose(base: readonly string[], over: readonly string[]): string[] {
  return base.map((row, y) =>
    [...row].map((c, x) => {
      const o = over[y]?.[x] ?? '.';
      return o === '.' ? c : o === '_' ? '.' : o;
    }).join(''),
  );
}

type Run = { color: string | null; len: number };

/** Regroupe les pixels voisins de même couleur : une View par bande plutôt que par pixel. */
function runsOf(row: string): Run[] {
  const runs: Run[] = [];
  for (const c of row) {
    const color = PALETTE[c] ?? null;
    const last = runs[runs.length - 1];
    if (last && last.color === color) last.len += 1;
    else runs.push({ color, len: 1 });
  }
  return runs;
}

function PixelGrid({ rows, px }: { rows: readonly string[]; px: number }) {
  return (
    <View style={{ width: SIZE * px, height: SIZE * px }}>
      {rows.map((row, y) => (
        <View key={y} style={styles.pixelRow}>
          {runsOf(row).map((r, i) => (
            <View key={i} style={{ width: r.len * px, height: px, backgroundColor: r.color ?? 'transparent' }} />
          ))}
        </View>
      ))}
    </View>
  );
}

/**
 * Un personnage : `pose` vient de agentPose() (core), `chef` ajoute la couronne du Master.
 * `animate` : le personnage bouge (rebond, clic-clac du clavier, sablier qui clignote) ; rien ne bouge en mode « moins d'animations ».
 */
export function AgentSprite({ pose, chef = false, animate = false, px = 4 }: { pose?: AgentPoseId; chef?: boolean; animate?: boolean; px?: number }) {
  const reduced = useReducedMotion();
  const def = pose ? POSES[pose] : null;
  const rows = useMemo(() => compose(chef ? compose(BASE, CROWN) : BASE, def?.over ?? []), [chef, def]);
  const run = animate && !reduced;
  const bounces = def?.motion === 'none' ? false : chef || def?.motion === 'bounce';
  const hasAnim = !!def?.anim;

  const lift = useSharedValue(0);
  const blink = useSharedValue(1);
  useEffect(() => {
    if (run && bounces) {
      lift.value = withRepeat(withSequence(withTiming(-px, { duration: 280, easing: Easing.out(Easing.quad) }), withTiming(0, { duration: 280, easing: Easing.in(Easing.quad) })), -1);
    } else lift.value = 0;
    if (run && hasAnim) {
      blink.value = withRepeat(withSequence(withTiming(0.15, { duration: 450 }), withTiming(1, { duration: 450 })), -1);
    } else blink.value = 1;
  }, [run, bounces, hasAnim, px, lift, blink]);
  const liftStyle = useAnimatedStyle(() => ({ transform: [{ translateY: lift.value }] }));
  const blinkStyle = useAnimatedStyle(() => ({ opacity: blink.value }));

  return (
    <View aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{ width: SIZE * px, height: SIZE * px }}>
      <Animated.View style={liftStyle}>
        <PixelGrid rows={rows} px={px} />
        {def?.anim && (
          <Animated.View style={[StyleSheet.absoluteFill, blinkStyle]}>
            <PixelGrid rows={def.anim} px={px} />
          </Animated.View>
        )}
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  pixelRow: { flexDirection: 'row' },
});
