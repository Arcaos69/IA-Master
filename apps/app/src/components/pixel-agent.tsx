import {
  AGENT_OUTLINE,
  DEFAULT_MASTER_STYLE,
  DEFAULT_WORKER_STYLE,
  resolveAgentLook,
  type AgentPoseId,
  type AgentStyle,
} from '@ia-master/core';
import { useEffect, useMemo, useState } from 'react';
import { Text, View, type ViewStyle } from 'react-native';
import Animated, {
  cancelAnimation,
  Easing,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withRepeat,
  withSequence,
  withTiming,
  type SharedValue,
} from 'react-native-reanimated';

import { Fonts } from '@/constants/theme';

// Les mini-agents : un petit personnage d'atelier dessiné avec des vues arrondies.
// Toutes les mesures sont en unités d'une grille de 64 x 64 (une unité = px / 4 points).

const GOLD = '#E6B422';
const GOLD_HI = '#F7D56A';
const GOLD_LINE = '#8A6508';
const WOOD = '#8A5A33';
const WOOD_HI = '#AD7748';
const METAL = '#9A938B';
const METAL_HI = '#D6D0C8';
const PAPER = '#FBF8F1';
const RED = '#DC2626';
const GREEN = '#16A34A';
const CAPE = '#8E2F22';
const CAPE_HI = '#B5432F';

type PoseDef = {
  /** Durée d'un cycle du mouvement propre à la pose ; 0 = aucun. */
  period: number;
  /** Nombre de cycles ; -1 = en boucle. */
  reps: number;
  /** La pose ne bouge que si le chantier travaille. */
  needsLive?: boolean;
  eyes: 'open' | 'happy' | 'closed' | 'sad';
  mouth: 'smile' | 'o' | 'flat' | 'frown' | 'grin';
  /** Coin haut gauche des deux mains. */
  hands: [[number, number], [number, number]];
  /** Décalage du regard. */
  look?: [number, number];
};

const POSES: Record<AgentPoseId, PoseDef> = {
  working: { period: 420, reps: -1, eyes: 'open', mouth: 'smile', hands: [[8, 46], [46, 46]], look: [0, 1] },
  queued: { period: 3200, reps: -1, eyes: 'open', mouth: 'flat', hands: [[5, 37], [47, 38]], look: [1.2, 0] },
  review: { period: 2600, reps: -1, eyes: 'open', mouth: 'o', hands: [[4, 36], [49, 35]], look: [-1.2, 0.5] },
  fixing: { period: 700, reps: -1, needsLive: true, eyes: 'open', mouth: 'flat', hands: [[5, 38], [48, 34]], look: [1.2, 0] },
  merging: { period: 420, reps: 6, eyes: 'open', mouth: 'smile', hands: [[5, 39], [46, 43]], look: [1.2, 0] },
  merged: { period: 900, reps: 1, eyes: 'happy', mouth: 'grin', hands: [[3, 17], [51, 17]] },
  failed: { period: 0, reps: 1, eyes: 'sad', mouth: 'frown', hands: [[8, 43], [46, 43]] },
  idle: { period: 3000, reps: -1, eyes: 'closed', mouth: 'flat', hands: [[7, 41], [46, 40]] },
  walk: { period: 460, reps: -1, eyes: 'open', mouth: 'smile', hands: [[5, 37], [49, 37]], look: [1.2, 0] },
};

export const PIXEL_POSES = Object.keys(POSES) as AgentPoseId[];

/** Coin de la main qui tient le fouet (grille de 64) ; son centre est à +5 unités. */
export const MASTER_WHIP_HAND: [number, number] = [49, 36];

type Palette = { body: string; shade: string; apron: string; ink: string; digit: string; band: string | null };

/** Fabrique de styles : rectangle placé sur la grille de 64 unités. */
type Box = (x: number, y: number, w: number, h: number, extra?: ViewStyle) => ViewStyle;

function boxes(u: number): Box {
  return (x, y, w, h, extra) => ({ position: 'absolute', left: x * u, top: y * u, width: w * u, height: h * u, ...extra });
}

/** Phase 0 → 1 répétée ; 0 (image de repos) quand le mouvement est arrêté. */
function usePhase(period: number, reps: number, run: boolean) {
  const t = useSharedValue(0);
  useEffect(() => {
    cancelAnimation(t);
    t.value = 0;
    if (run && period > 0) t.value = withRepeat(withTiming(1, { duration: period, easing: Easing.linear }), reps, false);
    return () => cancelAnimation(t);
  }, [t, period, reps, run]);
  return t;
}

/** Respiration, clignement et apparition en douceur, communs à toutes les poses. */
function useLife(run: boolean, appear: boolean, blinks: boolean) {
  const breath = useSharedValue(0);
  const lid = useSharedValue(1);
  const enter = useSharedValue(appear ? 0 : 1);
  // Départs décalés : les agents ne respirent ni ne clignent tous ensemble.
  const [offset] = useState(() => Math.floor(Math.random() * 1800));
  useEffect(() => {
    enter.value = withTiming(1, { duration: 240, easing: Easing.out(Easing.cubic) });
  }, [enter]);
  useEffect(() => {
    cancelAnimation(breath);
    cancelAnimation(lid);
    breath.value = 0;
    lid.value = 1;
    if (run) {
      breath.value = withDelay(offset % 700, withRepeat(withTiming(1, { duration: 1500, easing: Easing.inOut(Easing.quad) }), -1, true));
      if (blinks) {
        lid.value = withDelay(
          offset,
          withRepeat(
            withSequence(withDelay(2900, withTiming(0.12, { duration: 70 })), withTiming(1, { duration: 110 })),
            -1,
            false,
          ),
        );
      }
    }
    return () => {
      cancelAnimation(breath);
      cancelAnimation(lid);
    };
  }, [breath, lid, offset, run, blinks]);
  return { breath, lid, enter };
}

/** Calque animé occupant tout le dessin : on n'anime que transform et opacity. */
const FILL: ViewStyle = { position: 'absolute', left: 0, top: 0, right: 0, bottom: 0 };

function Feet({ box, color, line, t, u, moving, side }: { box: Box; color: string; line: number; t: SharedValue<number>; u: number; moving: boolean; side: -1 | 1 }) {
  const style = useAnimatedStyle(() => {
    const s = moving ? Math.sin(t.value * Math.PI * 2) * side : 0;
    return { transform: [{ translateX: s * 2.5 * u }, { translateY: -Math.max(0, s) * 3.5 * u }] };
  });
  return (
    <Animated.View style={[FILL, style]}>
      <View style={box(side < 0 ? 18 : 33, 52, 13, 9, { backgroundColor: color, borderRadius: 5 * u, borderWidth: line, borderColor: AGENT_OUTLINE })} />
    </Animated.View>
  );
}

function Hand({ box, u, line, at, side, pose, t, palette }: { box: Box; u: number; line: number; at: [number, number]; side: -1 | 1; pose: AgentPoseId; t: SharedValue<number>; palette: Palette }) {
  const style = useAnimatedStyle(() => {
    const a = t.value * Math.PI * 2;
    let x = 0;
    let y = 0;
    if (pose === 'working') y = -Math.max(0, Math.sin(a) * side) * 3.5;
    else if (pose === 'walk') y = Math.sin(a) * side * 3;
    else if (pose === 'fixing' && side > 0) {
      x = Math.sin(a) * 1.5;
      y = Math.cos(a) * 2;
    } else if (pose === 'merged') y = -Math.abs(Math.sin(a * 2)) * 3;
    else if (pose === 'merging') y = Math.sin(a * 2) * 0.8;
    return { transform: [{ translateX: x * u }, { translateY: y * u }] };
  });
  return (
    <Animated.View style={[FILL, style]}>
      <View style={box(at[0], at[1], 10, 10, { backgroundColor: palette.body, borderRadius: 5 * u, borderWidth: line, borderColor: AGENT_OUTLINE, overflow: 'hidden' })}>
        <View style={box(1.5, 1, 4, 3, { backgroundColor: 'rgba(255,255,255,0.3)', borderRadius: 2 * u })} />
      </View>
    </Animated.View>
  );
}

function Eyes({ box, u, kind, look, lid }: { box: Box; u: number; kind: PoseDef['eyes']; look: [number, number]; lid: SharedValue<number>; }) {
  const style = useAnimatedStyle(() => ({ transform: [{ scaleY: lid.value }] }));
  if (kind === 'happy' || kind === 'closed') {
    // Arc : vers le haut quand l'agent est ravi, vers le bas quand il dort.
    const up = kind === 'happy';
    return (
      <>
        {[21, 36].map((x) => (
          <View
            key={x}
            style={box(x, up ? 26 : 28, 7, 4.5, {
              borderColor: AGENT_OUTLINE,
              borderWidth: 2 * u,
              borderTopWidth: up ? 2 * u : 0,
              borderBottomWidth: up ? 0 : 2 * u,
              borderTopLeftRadius: up ? 4 * u : 0,
              borderTopRightRadius: up ? 4 * u : 0,
              borderBottomLeftRadius: up ? 0 : 4 * u,
              borderBottomRightRadius: up ? 0 : 4 * u,
            })}
          />
        ))}
      </>
    );
  }
  const sad = kind === 'sad';
  return (
    <>
      {[21.5, 36].map((x, i) => (
        <Animated.View key={x} style={[box(x + look[0], 24 + look[1] + (sad ? 2 : 0), 6.5, sad ? 6 : 8.5), style]}>
          <View style={box(0, 0, 6.5, sad ? 6 : 8.5, { backgroundColor: AGENT_OUTLINE, borderRadius: 3.25 * u })} />
          <View style={box(3, 1, 2.6, 2.6, { backgroundColor: '#FFFFFF', borderRadius: 1.3 * u })} />
          <View style={box(1.2, sad ? 3.8 : 5.6, 1.4, 1.4, { backgroundColor: 'rgba(255,255,255,0.75)', borderRadius: u })} />
          {sad && <View style={box(-0.5, -3.5, 7.5, 1.8, { backgroundColor: AGENT_OUTLINE, borderRadius: u, transform: [{ rotate: i === 0 ? '-20deg' : '20deg' }] })} />}
        </Animated.View>
      ))}
    </>
  );
}

function Mouth({ box, u, kind }: { box: Box; u: number; kind: PoseDef['mouth'] }) {
  if (kind === 'o') return <View style={box(29.8, 34, 4.4, 4.4, { backgroundColor: AGENT_OUTLINE, borderRadius: 2.2 * u })} />;
  if (kind === 'flat') return <View style={box(28.5, 35, 7, 1.8, { backgroundColor: AGENT_OUTLINE, borderRadius: u })} />;
  if (kind === 'frown') {
    return <View style={box(28, 35, 8, 4, { borderColor: AGENT_OUTLINE, borderTopWidth: 1.8 * u, borderTopLeftRadius: 4 * u, borderTopRightRadius: 4 * u })} />;
  }
  const grin = kind === 'grin';
  return (
    <View
      style={box(grin ? 26.5 : 28, 33, grin ? 11 : 8, grin ? 6 : 4, {
        backgroundColor: AGENT_OUTLINE,
        borderBottomLeftRadius: 6 * u,
        borderBottomRightRadius: 6 * u,
        overflow: 'hidden',
      })}>
      {grin && <View style={box(2.5, 3.5, 6, 3, { backgroundColor: '#F28B82', borderRadius: 3 * u })} />}
    </View>
  );
}

function Accessory({ box, u, line, id, c, q }: { box: Box; u: number; line: number; id: string; c: string; q: string }) {
  const edge = { borderWidth: line, borderColor: AGENT_OUTLINE };
  switch (id) {
    case 'cap':
      return (
        <>
          <View style={box(34, 15, 22, 5.5, { backgroundColor: q, borderRadius: 3 * u, ...edge })} />
          <View style={box(17, 6, 30, 13, { backgroundColor: c, borderTopLeftRadius: 15 * u, borderTopRightRadius: 15 * u, ...edge })} />
          <View style={box(22, 8.5, 8, 3.5, { backgroundColor: 'rgba(255,255,255,0.35)', borderRadius: 2 * u, transform: [{ rotate: '-18deg' }] })} />
          <View style={box(30, 4.5, 4, 3, { backgroundColor: q, borderRadius: 2 * u })} />
        </>
      );
    case 'beanie':
      return (
        <>
          <View style={box(16, 6, 32, 13, { backgroundColor: c, borderTopLeftRadius: 16 * u, borderTopRightRadius: 16 * u, ...edge })} />
          <View style={box(14, 15, 36, 6.5, { backgroundColor: q, borderRadius: 3 * u, ...edge })} />
          {[20, 27, 34, 41].map((x) => (
            <View key={x} style={box(x, 16.5, 1.5, 3.5, { backgroundColor: c, borderRadius: u })} />
          ))}
          <View style={box(27.5, 0.5, 9, 9, { backgroundColor: c, borderRadius: 4.5 * u, ...edge })} />
        </>
      );
    case 'bow':
      return (
        <>
          <View style={box(31, 7, 11, 9, { backgroundColor: c, borderRadius: 4 * u, transform: [{ rotate: '20deg' }], ...edge })} />
          <View style={box(43, 9.5, 11, 9, { backgroundColor: c, borderRadius: 4 * u, transform: [{ rotate: '-18deg' }], ...edge })} />
          <View style={box(39.5, 9, 6.5, 7.5, { backgroundColor: q, borderRadius: 3 * u, ...edge })} />
        </>
      );
    case 'headphones':
      return (
        <>
          <View
            style={box(9, 7, 46, 22, {
              borderColor: q,
              borderWidth: 3.5 * u,
              borderBottomWidth: 0,
              borderTopLeftRadius: 22 * u,
              borderTopRightRadius: 22 * u,
            })}
          />
          {[6, 49].map((x) => (
            <View key={x} style={box(x, 22, 9, 14, { backgroundColor: c, borderRadius: 4.5 * u, ...edge })}>
              <View style={box(1.5, 2, 2.5, 4, { backgroundColor: 'rgba(255,255,255,0.4)', borderRadius: u })} />
            </View>
          ))}
        </>
      );
    case 'glasses':
      return (
        <>
          {[18.5, 33].map((x) => (
            <View key={x} style={box(x, 22, 12.5, 12.5, { borderRadius: 6.25 * u, borderWidth: 1.8 * u, borderColor: q, overflow: 'hidden' })}>
              <View style={box(0, 0, 12.5, 12.5, { backgroundColor: c, opacity: 0.22 })} />
              <View style={box(1, 1.5, 4, 1.6, { backgroundColor: '#FFFFFF', borderRadius: u, transform: [{ rotate: '-35deg' }] })} />
            </View>
          ))}
          <View style={box(30.5, 27, 3, 1.8, { backgroundColor: q })} />
        </>
      );
    default:
      return null;
  }
}

function Crown({ box, u, line }: { box: Box; u: number; line: number }) {
  return (
    <>
      {[
        [18.5, 5],
        [28.5, 2],
        [38.5, 5],
      ].map(([x, y]) => (
        <View key={x} style={box(x, y, 7, 7, { backgroundColor: GOLD, borderWidth: line, borderColor: GOLD_LINE, transform: [{ rotate: '45deg' }] })} />
      ))}
      <View style={box(18, 9, 28, 8, { backgroundColor: GOLD, borderRadius: 2.5 * u, borderWidth: line, borderColor: GOLD_LINE })} />
      <View style={box(20, 10.5, 24, 1.8, { backgroundColor: GOLD_HI, borderRadius: u })} />
      <View style={box(30, 11.5, 4, 4, { backgroundColor: RED, borderRadius: 2 * u })} />
    </>
  );
}

/** Coin droit de chaque bouche : le point où le tuyau de la pipe est tenu. */
const PIPE_CORNER: Record<PoseDef['mouth'], [number, number]> = {
  smile: [34.5, 34.6],
  flat: [34.5, 35.4],
  o: [33.2, 35.4],
  frown: [34.6, 36.4],
  grin: [36, 34.6],
};

/** Avec la pipe, la main droite (et ce qu'elle tient) s'écarte pour ne jamais toucher le fourneau, mouvements compris. */
const PIPE_HAND: Partial<Record<AgentPoseId, [number, number]>> = {
  review: [50, 32],
  fixing: [51, 34],
  merging: [49, 43],
};

/** La pipe du mini-agent le plus gourmand : un tuyau tenu au coin de la bouche, qui descend vers un petit fourneau. */
function Pipe({ box, u, line, mouth, grey }: { box: Box; u: number; line: number; mouth: PoseDef['mouth']; grey: boolean }) {
  const edge = { borderWidth: line, borderColor: AGENT_OUTLINE };
  const [x, y] = PIPE_CORNER[mouth];
  const wood = grey ? '#8C847C' : WOOD;
  return (
    <>
      <View style={box(x - 0.5, y - 0.3, 9, 4, { backgroundColor: wood, borderRadius: 2 * u, transform: [{ rotate: '22deg' }], ...edge })} />
      <View
        style={box(x + 6, y + 0.8, 7, 6.5, {
          backgroundColor: wood,
          borderTopLeftRadius: u,
          borderTopRightRadius: u,
          borderBottomLeftRadius: 3.5 * u,
          borderBottomRightRadius: 3.5 * u,
          ...edge,
        })}
      />
      {/* La braise, au ras du fourneau. */}
      <View style={box(x + 7.5, y + 0.3, 4, 2.2, { backgroundColor: grey ? '#57534E' : '#F97316', borderRadius: 1.1 * u })} />
    </>
  );
}

/** Trois bouffées qui montent du fourneau en s'écartant du visage : la seule animation de la pipe. */
function Smoke({ box, u, mouth, run }: { box: Box; u: number; mouth: PoseDef['mouth']; run: boolean }) {
  const t = usePhase(2200, -1, run);
  const style = useAnimatedStyle(() => ({ opacity: 1 - t.value * 0.85, transform: [{ translateX: t.value * 3 * u }, { translateY: -t.value * 6 * u }] }));
  const [x, y] = PIPE_CORNER[mouth];
  return (
    <Animated.View style={[FILL, style]}>
      {[
        [9.5, -5, 4.5],
        [12, -11, 5.5],
        [14.5, -18.5, 7],
      ].map(([dx, dy, size]) => (
        <View key={size} style={box(x + dx, y + dy, size, size, { backgroundColor: '#D6D3D1', borderRadius: (size / 2) * u })} />
      ))}
    </Animated.View>
  );
}

/** Le meuble ou l'objet propre à la pose. */
function Prop({ box, u, line, pose, t, smoking }: { box: Box; u: number; line: number; pose: AgentPoseId; t: SharedValue<number>; smoking: boolean }) {
  const edge = { borderWidth: line, borderColor: AGENT_OUTLINE };
  const move = useAnimatedStyle(() => {
    const a = t.value * Math.PI * 2;
    if (pose === 'queued') {
      // Le sablier attend, puis se retourne d'un geste.
      const flip = Math.max(0, (t.value - 0.8) / 0.2);
      return { transform: [{ rotate: `${flip * flip * (3 - 2 * flip) * 180}deg` }] };
    }
    if (pose === 'fixing') return { transform: [{ rotate: `${Math.sin(a) * 22}deg` }] };
    if (pose === 'review') return { transform: [{ translateX: Math.sin(a) * 2.5 * u }, { translateY: Math.cos(a) * 1.5 * u }] };
    if (pose === 'merging') return { transform: [{ translateY: Math.sin(a * 2) * 0.8 * u }] };
    return { transform: [] };
  });

  switch (pose) {
    case 'working':
      return (
        <>
          <View style={box(2, 56, 60, 5, { backgroundColor: WOOD, borderRadius: 2 * u, ...edge })} />
          <View style={box(5, 57, 54, 1.2, { backgroundColor: WOOD_HI })} />
          <View style={box(7, 61, 3.5, 3, { backgroundColor: WOOD })} />
          <View style={box(53.5, 61, 3.5, 3, { backgroundColor: WOOD })} />
          <View style={box(13, 52.5, 38, 4, { backgroundColor: METAL, borderRadius: 1.5 * u, ...edge })} />
          {[17, 22, 27, 32, 37, 42, 46].map((x) => (
            <View key={x} style={box(x, 53.6, 2.6, 1.4, { backgroundColor: METAL_HI })} />
          ))}
        </>
      );
    case 'queued':
      return (
        <Animated.View style={[box(49, 22, 13, 18), move]}>
          <View style={box(0, 0, 13, 3, { backgroundColor: WOOD, borderRadius: u, ...edge })} />
          <View style={box(2, 3, 9, 6, { backgroundColor: PAPER, borderBottomLeftRadius: 4.5 * u, borderBottomRightRadius: 4.5 * u, ...edge })} />
          <View style={box(2, 9, 9, 6, { backgroundColor: PAPER, borderTopLeftRadius: 4.5 * u, borderTopRightRadius: 4.5 * u, ...edge })} />
          <View style={box(3.5, 4, 6, 3, { backgroundColor: GOLD, borderBottomLeftRadius: 3 * u, borderBottomRightRadius: 3 * u })} />
          <View style={box(3.5, 12, 6, 2.5, { backgroundColor: GOLD, borderTopLeftRadius: 3 * u, borderTopRightRadius: 3 * u })} />
          <View style={box(0, 15, 13, 3, { backgroundColor: WOOD, borderRadius: u, ...edge })} />
        </Animated.View>
      );
    case 'review': {
      // La loupe monte un peu au-dessus du fourneau.
      const [dx, dy] = smoking ? [1, -3] : [0, 0];
      return (
        <>
          <View style={box(0.5, 27, 14, 17, { backgroundColor: PAPER, borderRadius: 2 * u, ...edge })}>
            {[3, 6.5, 10].map((y) => (
              <View key={y} style={box(2.5, y, y === 10 ? 5 : 8, 1.4, { backgroundColor: METAL, borderRadius: u })} />
            ))}
          </View>
          <Animated.View style={[FILL, move]}>
            <View style={box(54.5 + dx, 34 + dy, 3.5, 10, { backgroundColor: WOOD, borderRadius: 2 * u, transform: [{ rotate: '-35deg' }], ...edge })} />
            <View style={box(45 + dx, 23 + dy, 14, 14, { borderRadius: 7 * u, borderWidth: 2.5 * u, borderColor: GOLD, backgroundColor: 'rgba(186,230,253,0.55)' })} />
            <View style={box(48.5 + dx, 26 + dy, 4, 2, { backgroundColor: '#FFFFFF', borderRadius: u, transform: [{ rotate: '-35deg' }] })} />
          </Animated.View>
        </>
      );
    }
    case 'fixing':
      return (
        <Animated.View style={[box(48, 17, 14, 26, { transformOrigin: 'bottom' }), move]}>
          <View style={box(4.5, 8, 5, 18, { backgroundColor: METAL, borderRadius: 2.5 * u, ...edge })} />
          <View
            style={box(0.5, 0, 13, 12, {
              borderRadius: 6 * u,
              borderWidth: 4 * u,
              borderColor: METAL,
              borderTopColor: 'transparent',
            })}
          />
          <View style={box(5.8, 11, 1.4, 11, { backgroundColor: METAL_HI, borderRadius: u })} />
        </Animated.View>
      );
    case 'merging':
      return (
        <Animated.View style={[FILL, move]}>
          {/* Avec la pipe, le carton est plus étroit et poussé à droite, à distance du fourneau. */}
          <View style={box(smoking ? 51 : 46, 31, smoking ? 12 : 17, 15, { backgroundColor: WOOD_HI, borderRadius: 2.5 * u, ...edge })} />
          <View style={box(smoking ? 55.5 : 52.5, 31.8, smoking ? 3 : 4, 13.4, { backgroundColor: GOLD })} />
          <View style={box(smoking ? 52 : 47, 34, smoking ? 10 : 15, 1.2, { backgroundColor: WOOD })} />
        </Animated.View>
      );
    case 'idle':
      return (
        <>
          <View style={box(55, 37, 7, 7, { borderRadius: 3.5 * u, borderWidth: 1.8 * u, borderColor: AGENT_OUTLINE })} />
          <View style={box(46, 34, 12, 12, { backgroundColor: PAPER, borderBottomLeftRadius: 5 * u, borderBottomRightRadius: 5 * u, ...edge })} />
          <View style={box(47.5, 35, 9, 2.5, { backgroundColor: WOOD, borderRadius: u })} />
        </>
      );
    default:
      return null;
  }
}

/** Effets légers autour du personnage : confettis, sommeil, réflexion, vapeur, échec. */
function Effects({ box, u, line, pose, t }: { box: Box; u: number; line: number; pose: AgentPoseId; t: SharedValue<number> }) {
  const first = useAnimatedStyle(() => {
    const p = t.value;
    if (pose === 'merged') return { opacity: 1, transform: [{ translateY: p * 9 * u }, { rotate: `${p * 14}deg` }] };
    if (pose === 'idle') return { opacity: 0.6 + 0.4 * Math.cos(p * Math.PI * 2), transform: [{ translateY: -Math.sin(p * Math.PI) * 4 * u }] };
    if (pose === 'review') return { opacity: 0.55 + 0.45 * Math.cos(p * Math.PI * 2), transform: [] };
    return { opacity: 1, transform: [] };
  });

  if (pose === 'merged') {
    const bits: [number, number, string, string][] = [
      [4, 2, GOLD, '20deg'],
      [14, 8, RED, '-30deg'],
      [49, 3, GREEN, '45deg'],
      [58, 10, GOLD_HI, '-15deg'],
      [1, 36, GREEN, '60deg'],
      [59, 34, RED, '10deg'],
      [31, 0, '#3B82F6', '-45deg'],
    ];
    return (
      <Animated.View style={[FILL, first]}>
        {bits.map(([x, y, color, rotate]) => (
          <View key={`${x}-${y}`} style={box(x, y, 3.5, 5.5, { backgroundColor: color, borderRadius: u, transform: [{ rotate }] })} />
        ))}
      </Animated.View>
    );
  }
  if (pose === 'idle') {
    return (
      <Animated.View style={[FILL, first]}>
        {[
          [47, 13, 9],
          [56, 3, 7],
        ].map(([x, y, size]) => (
          <Text
            key={x}
            allowFontScaling={false}
            style={{ position: 'absolute', left: x * u, top: y * u, fontFamily: Fonts.bold, fontSize: size * u * 1.2, lineHeight: size * u * 1.4, color: '#D97706' }}>
            z
          </Text>
        ))}
      </Animated.View>
    );
  }
  if (pose === 'review') {
    return (
      <Animated.View style={[FILL, first]}>
        {[
          [48, 14, 3.5],
          [53, 9, 4.5],
          [58.5, 2.5, 5.5],
        ].map(([x, y, size]) => (
          <View key={x} style={box(x, y, size, size, { backgroundColor: GOLD, borderRadius: size * u })} />
        ))}
      </Animated.View>
    );
  }
  if (pose === 'failed') {
    return (
      <View style={box(47, 5, 16, 16, { backgroundColor: RED, borderRadius: 8 * u, borderWidth: line, borderColor: AGENT_OUTLINE })}>
        {['45deg', '-45deg'].map((rotate) => (
          <View key={rotate} style={box(2.5, 5.7, 9, 2.4, { backgroundColor: '#FFFFFF', borderRadius: u, transform: [{ rotate }] })} />
        ))}
      </View>
    );
  }
  return null;
}

export type PixelAgentProps = {
  pose: AgentPoseId;
  px?: 3 | 4 | 5;
  digit?: '1' | '2' | null;
  letter?: 'O' | 'S' | 'H' | null;
  band?: string | null;
  master?: boolean;
  animate?: boolean;
  live?: boolean;
  style?: AgentStyle;
  /** La pipe du plus gourmand du moment. */
  smoking?: boolean;
};

function Figure({ pose, px = 4, digit = null, letter = null, band = null, master = false, animate = true, live = true, style, smoking = false, appear }: PixelAgentProps & { appear: boolean }) {
  const reduced = useReducedMotion();
  const def = POSES[pose];
  const run = animate && !reduced && (!def.needsLive || live);
  const u = px / 4;
  const box = useMemo(() => boxes(u), [u]);
  const line = Math.max(1, 1.4 * u);

  const look = useMemo(() => {
    const fallback = master ? DEFAULT_MASTER_STYLE : DEFAULT_WORKER_STYLE;
    return resolveAgentLook(
      { body: style?.body ?? fallback.body, apron: style?.apron ?? fallback.apron, accessory: style?.accessory ?? fallback.accessory },
      master,
    );
  }, [style?.body, style?.apron, style?.accessory, master]);

  // Pose « failed » : tout en gris, accessoire compris ; les repères gardent une encre sombre.
  const failed = pose === 'failed';
  const palette: Palette = failed
    ? { body: '#8C847C', shade: '#5F5953', apron: '#B5AFA9', ink: '#1C1917', digit: '#1C1917', band: band ? '#78716C' : null }
    : { body: look.body, shade: look.shade, apron: look.apron, ink: look.ink, digit: look.digit, band };
  const accessory = failed ? { id: look.accessory.id, c: '#8C847C', q: '#57534E' } : look.accessory;

  const t = usePhase(def.period, def.reps, run && appear);
  const { breath, lid, enter } = useLife(run && !failed, appear && !reduced, def.eyes === 'open' || def.eyes === 'sad');
  const walking = pose === 'walk' || pose === 'merging';

  const appearStyle = useAnimatedStyle(() => ({
    opacity: 0.25 + 0.75 * enter.value,
    transform: [{ scale: 0.9 + 0.1 * enter.value }],
  }));
  const bodyStyle = useAnimatedStyle(() => {
    const a = t.value * Math.PI * 2;
    let y = 0;
    let tilt = 0;
    if (walking) {
      y = -Math.abs(Math.sin(a)) * 2.2;
      tilt = Math.sin(a) * 2.5;
    } else if (pose === 'merged') y = -Math.abs(Math.sin(a)) * 7;
    else if (pose === 'working') y = Math.abs(Math.sin(a)) * 0.6;
    return { transform: [{ translateY: y * u }, { rotate: `${tilt}deg` }, { scaleY: 1 + breath.value * 0.028 }, { scaleX: 1 - breath.value * 0.008 }] };
  });

  const glyph = (value: string, x: number, color: string) => (
    <Text
      allowFontScaling={false}
      style={{
        position: 'absolute',
        left: x * u - line,
        top: 28 * u - line,
        width: 13 * u,
        textAlign: 'center',
        fontFamily: Fonts.monoBold,
        fontSize: Math.max(8, 10.5 * u),
        lineHeight: 13 * u,
        color,
      }}>
      {value}
    </Text>
  );

  return (
    <Animated.View style={[FILL, appearStyle]}>
      <View style={box(12, 57, 40, 7, { backgroundColor: 'rgba(10,9,8,0.22)', borderRadius: 20 * u })} />
      {failed && (
        <>
          <View style={box(5, 51, 54, 6, { backgroundColor: '#6B635B', borderRadius: 2 * u, borderWidth: line, borderColor: AGENT_OUTLINE })} />
          <View style={box(10, 57, 4, 6, { backgroundColor: '#57534E' })} />
          <View style={box(50, 57, 4, 6, { backgroundColor: '#57534E' })} />
        </>
      )}
      {!failed && (
        <>
          <Feet box={box} u={u} line={line} color={palette.shade} t={t} moving={walking} side={-1} />
          <Feet box={box} u={u} line={line} color={palette.shade} t={t} moving={walking} side={1} />
        </>
      )}

      <Animated.View style={[FILL, { transformOrigin: 'bottom' }, bodyStyle]}>
        {master && (
          <View style={box(6, 29, 52, 29, { backgroundColor: CAPE, borderTopLeftRadius: 22 * u, borderTopRightRadius: 22 * u, borderBottomLeftRadius: 7 * u, borderBottomRightRadius: 7 * u, borderWidth: line, borderColor: AGENT_OUTLINE, overflow: 'hidden' })}>
            <View style={box(3, 10, 4, 22, { backgroundColor: CAPE_HI, borderRadius: 2 * u })} />
            <View style={box(0, 24, 52, 2.5, { backgroundColor: GOLD })} />
          </View>
        )}
        {!master && accessory.id === 'none' && (
          // La pousse sur la tête : le signe des mini-agents.
          <>
            <View style={box(30.5, 5, 3.5, 10, { backgroundColor: palette.shade, borderRadius: 2 * u, transform: [{ rotate: '14deg' }] })} />
            <View style={box(32, 2.5, 9, 6.5, { backgroundColor: palette.body, borderRadius: 4 * u, borderWidth: line, borderColor: AGENT_OUTLINE, transform: [{ rotate: '-24deg' }] })} />
          </>
        )}

        <View
          style={box(11, 12, 42, 44, {
            backgroundColor: palette.shade,
            borderTopLeftRadius: 21 * u,
            borderTopRightRadius: 21 * u,
            borderBottomLeftRadius: 15 * u,
            borderBottomRightRadius: 15 * u,
            borderWidth: line,
            borderColor: AGENT_OUTLINE,
            overflow: 'hidden',
          })}>
          <View style={box(-5, -7, 46, 47, { backgroundColor: palette.body, borderRadius: 23 * u })} />
          <View style={box(6, 4.5, 8, 12, { backgroundColor: 'rgba(255,255,255,0.34)', borderRadius: 6 * u, transform: [{ rotate: '35deg' }] })} />
          {palette.band && (
            <>
              <View style={box(0, 6, 42, 5.5, { backgroundColor: palette.band })} />
              <View style={box(0, 6, 42, 1.3, { backgroundColor: 'rgba(255,255,255,0.35)' })} />
            </>
          )}
          <View style={box(6, 27, 30, 20, { backgroundColor: palette.apron, borderTopLeftRadius: 6 * u, borderTopRightRadius: 6 * u, borderWidth: line, borderColor: 'rgba(10,9,8,0.45)' })} />
          {master && <View style={box(9, 25.5, 22, 3, { backgroundColor: GOLD, borderRadius: 2 * u })} />}
          {digit && glyph(digit, 8, palette.digit)}
          {letter && glyph(letter, 21, palette.ink)}
        </View>

        <View style={box(15.5, 32, 7, 4, { backgroundColor: 'rgba(255,92,92,0.42)', borderRadius: 3.5 * u })} />
        <View style={box(41.5, 32, 7, 4, { backgroundColor: 'rgba(255,92,92,0.42)', borderRadius: 3.5 * u })} />
        <Eyes box={box} u={u} kind={def.eyes} look={def.look ?? [0, 0]} lid={lid} />
        <Mouth box={box} u={u} kind={def.mouth} />
        {master ? <Crown box={box} u={u} line={line} /> : null}
        {(!master || accessory.id === 'glasses') && <Accessory box={box} u={u} line={line} id={accessory.id} c={accessory.c} q={accessory.q} />}
        {smoking && <Pipe box={box} u={u} line={line} mouth={def.mouth} grey={failed} />}
      </Animated.View>

      {/* La fumée passe derrière les mains, les objets tenus et les effets, et suit les mouvements du corps. */}
      {smoking && (
        <Animated.View style={[FILL, { transformOrigin: 'bottom' }, bodyStyle]}>
          <Smoke box={box} u={u} mouth={def.mouth} run={animate && !reduced} />
        </Animated.View>
      )}
      <Prop box={box} u={u} line={line} pose={pose} t={t} smoking={smoking} />
      <Hand box={box} u={u} line={line} at={def.hands[0]} side={-1} pose={pose} t={t} palette={palette} />
      {/* Le Master au travail lève la main droite, immobile : c'est elle qui tient le fouet (MasterWhip). */}
      <Hand
        box={box}
        u={u}
        line={line}
        at={master && pose === 'working' ? MASTER_WHIP_HAND : ((smoking && PIPE_HAND[pose]) || def.hands[1])}
        side={1}
        pose={master && pose === 'working' ? 'idle' : pose}
        t={t}
        palette={palette}
      />
      <Effects box={box} u={u} line={line} pose={pose} t={t} />
    </Animated.View>
  );
}

export function PixelAgent(props: PixelAgentProps) {
  const { pose, px = 4, master = false } = props;
  // La première pose apparaît d'un coup ; seuls les changements d'état sont adoucis.
  const [initialPose] = useState(pose);
  const [changed, setChanged] = useState(false);
  if (!changed && pose !== initialPose) setChanged(true);
  const u = px / 4;
  return (
    <View
      aria-hidden
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{ width: 16 * px, height: 16 * px + (master ? 2 * px : 0), pointerEvents: 'none' }}>
      {master && (
        <View
          style={boxes(u)(8, 61, 48, 9, {
            backgroundColor: '#3A342A',
            borderTopWidth: 2 * u,
            borderColor: GOLD,
            borderRadius: 4 * u,
          })}
        />
      )}
      <Figure key={pose} {...props} appear={changed} />
    </View>
  );
}
