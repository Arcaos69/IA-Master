import type { AgentPoseId } from '@ia-master/core';
import { useEffect, useMemo, useState } from 'react';
import { View } from 'react-native';
import { useReducedMotion } from 'react-native-reanimated';

const SIZE = 16;

/** Couleur de chaque lettre. « . » = transparent, « _ » = efface le pixel dessous. */
const PALETTE: Record<string, string> = {
  W: '#FFFFFF', // contour blanc style sticker
  K: '#0A0908', // yeux > <, détails sombres
  o: '#F97316', // orange vif (agents)
  d: '#EA580C', // ombre orange
  w: '#F2ECE0', // crème : papier, tasse, clavier
  a: '#E2D6BE', // tablier d'atelier
  k: '#3D3731', // encre sombre (initiale O/S/H)
  g: '#FACC15', // or (couronne, étincelles, sablier)
  r: '#EF4444', // rouge (croix échec)
  m: '#B8B0A0', // métal, clavier
  b: '#7A5A3A', // bois du bureau
  f: '#5C574D', // banc
  s: '#5E8C61', // vert (confettis)
};

/** Palette du Master (Agent Boss gris argenté) et de l'état en échec. */
const MASTER_PALETTE: Record<string, string> = { o: '#9CA3AF', d: '#6B7280' };
const GRAY: Record<string, string> = { o: '#6B7280', d: '#4B5563', a: '#9CA3AF', p: '#6B7280' };

// Silhouette style mascotte Claude Code : bloc carré, oreilles latérales, yeux > <, 4 pattes espacées
const HEAD = [
  '................',
  '................',
  '..WWWWWWWWWWWW..',
  '..WppppppppppW..', // bandeau projet (orange par défaut)
  '..WooooooooooW..',
  'WWWKoookkoooKWWW', // bras/oreilles + haut des yeux > <
  'WoookKooooKkoooW', // pointe des yeux > <
  'WWWKoookkoooKWWW', // bas des yeux > <
  '..WooooooooooW..',
  '..WddddddddddW..',
];

const BODY = [
  '..WoaaaaaaaaaW..',
  '..WoaaaaaaaaaW..',
  '..WoaaaaaaaaaW..',
  '..WWaaaaaaaaWW..',
];

// 4 pattes bien séparées (2 à gauche, espace central, 2 à droite)
const LEGS = [
  '..WoW.WoW.WoW...',
  '..WWW.WWW.WWW...',
];

const GLYPHS: Record<string, string[]> = {
  '1': ['.x.', 'xx.', '.x.', 'xxx'],
  '2': ['xx.', '..x', '.x.', 'xxx'],
  O: ['xxx', 'x.x', 'x.x', 'xxx'],
  S: ['xxx', 'xx.', '.xx', 'xxx'],
  H: ['x.x', 'xxx', 'x.x', 'x.x'],
};

function stamp(rows: string[], x: number, y: number, glyph: string[], ch: string): void {
  glyph.forEach((line, dy) => {
    const row = [...rows[y + dy]];
    [...line].forEach((c, dx) => {
      if (c === 'x') row[x + dx] = ch;
    });
    rows[y + dy] = row.join('');
  });
}

function baseRows(digit: string | null, letter: string | null): string[] {
  const rows = [...HEAD, ...BODY, ...LEGS];
  // Centré sur le tablier (x=4..11)
  if (digit) stamp(rows, 5, 10, GLYPHS[digit], 'o');
  if (letter) stamp(rows, 9, 10, GLYPHS[letter], 'k');
  return rows;
}

const over = (map: Record<number, string>): string[] =>
  Array.from({ length: SIZE }, (_, i) => (map[i] ?? '').padEnd(SIZE, '.').slice(0, SIZE));

function compose(base: readonly string[], layer: readonly string[]): string[] {
  return base.map((row, y) =>
    [...row].map((c, x) => {
      const o = layer[y]?.[x] ?? '.';
      return o === '.' ? c : o === '_' ? '.' : o;
    }).join(''),
  );
}

// Couronne dorée à 3 pointes posée sur le sommet plat du Boss
const CROWN = over({
  0: '...g...gg...g...',
  1: '...gggggggggg...',
  2: '...WWWWWWWWWW...',
});

// Animation de marche adaptée aux 4 pattes
const LEGS_STEP = {
  14: '..W.WoW..WoW.W..',
  15: '..W.WWW..WWW.W..',
};

type Frames = {
  frames: string[][];
  ms: number;
  mode: 'loop' | 'once' | 'static';
  still: number;
  lift?: number[];
  needsLive?: boolean;
};

const hourglass = (top: string, bottom: string) =>
  over({
    3: '.............KKK',
    4: `.............K${top}K`,
    5: '..............K.',
    6: `.............K${bottom}K`,
    7: '.............KKK',
  });

const POSES: Record<AgentPoseId, Frames> = {
  working: {
    frames: [
      over({ 13: '..mmmwmmmwmmmm..', 14: '.bbbbbbbbbbbbbb.', 15: '.bKbbbbbbbbbbKb.' }),
      over({ 13: '..mmmmwmmmwmmm..', 14: '.bbbbbbbbbbbbbb.', 15: '.bKbbbbbbbbbbKb.' }),
    ],
    ms: 160,
    mode: 'loop',
    still: 0,
  },
  queued: {
    frames: [hourglass('g', 'w'), hourglass('w', 'g')],
    ms: 2000,
    mode: 'loop',
    still: 0,
  },
  review: {
    frames: [
      over({
        1: 'gg..............',
        2: '..g..........www',
        3: '.g...........wkw',
        4: '.............www',
        5: '.g...........wkw',
        6: '.............www',
        7: '.............oW.',
        8: '.............oW.',
      }),
    ],
    ms: 1000,
    mode: 'static',
    still: 0,
  },
  fixing: {
    frames: [
      over({ 1: '..............g.', 2: '.............gmg', 3: '.............mmm', 4: '..............m.', 5: '..............m.', 6: '..............m.' }),
      over({ 1: '.............g.g', 2: '..............m.', 3: '.............mmm', 4: '..............m.', 5: '..............m.', 6: '..............m.' }),
    ],
    ms: 420,
    mode: 'loop',
    still: 0,
    needsLive: true,
  },
  merging: {
    frames: [
      over({ 1: '.............g.g', 2: '..............g.', 4: '.............KKK', 5: '.............KkK', 6: '.............KkK' }),
      over({ 1: '.............g.g', 2: '..............g.', 4: '.............KKK', 5: '.............KkK', 6: '.............KkK', ...LEGS_STEP }),
      over({ 1: '..............g.', 2: '..............g.', 4: '.............KKK', 5: '.............KkK', 6: '.............KkK' }),
      over({ 1: '..............g.', 2: '..............g.', 4: '.............KKK', 5: '.............KkK', 6: '.............KkK', ...LEGS_STEP }),
      over({ 1: '..............g.', 2: '..............g.', 3: '.............ggg', 4: '.............KKK', 5: '.............KkK', 6: '.............KkK' }),
    ],
    ms: 220,
    mode: 'once',
    still: 4,
  },
  merged: {
    frames: [
      over({
        0: '.g....o....s..g.',
        1: '..s......g......',
        4: 'Wo............oW',
        5: 'Wo............oW',
        6: 'WW............WW',
        7: '_...............',
      }),
      over({
        0: '....g.....o....s',
        1: '.s.........g....',
        4: 'Wo............oW',
        5: 'Wo............oW',
        6: 'WW............WW',
        7: '_...............',
      }),
      over({
        4: 'Wo............oW',
        5: 'Wo............oW',
        6: 'WW............WW',
        7: '_...............',
      }),
    ],
    ms: 300,
    mode: 'once',
    still: 2,
    lift: [2, 1, 0],
  },
  failed: {
    frames: [
      over({
        3: '.............r.r',
        4: '..............r.',
        6: '..WooooooooooW.r',
        7: '..WKoookkoooKW..',
        14: '..WWWWWWWWWWWW..',
        15: '..ffffffffffff..',
      }),
    ],
    ms: 1000,
    mode: 'static',
    still: 0,
  },
  idle: {
    frames: [
      over({ 0: 'ggg.............', 1: '.g..............', 2: 'ggg.............', 6: '.............w..', 7: '.............w..', 9: '.............www', 10: '.............www', 11: '.............KKK' }),
      over({ 6: '..............w.', 7: '..............w.', 9: '.............www', 10: '.............www', 11: '.............KKK' }),
    ],
    ms: 1100,
    mode: 'loop',
    still: 0,
  },
  walk: {
    frames: [over({}), over(LEGS_STEP)],
    ms: 160,
    mode: 'loop',
    still: 0,
  },
};

export const PIXEL_POSES = Object.keys(POSES) as AgentPoseId[];

type Run = { color: string | null; len: number };

function runsOf(row: string, palette: Record<string, string>): Run[] {
  const runs: Run[] = [];
  for (const c of row) {
    const color = palette[c] ?? null;
    const last = runs[runs.length - 1];
    if (last && last.color === color) last.len += 1;
    else runs.push({ color, len: 1 });
  }
  return runs;
}

function Grid({ rows, px, palette }: { rows: readonly string[]; px: number; palette: Record<string, string> }) {
  return (
    <View style={{ width: SIZE * px, height: SIZE * px }}>
      {rows.map((row, y) => (
        <View key={y} style={{ flexDirection: 'row', height: px }}>
          {runsOf(row, palette).map((r, i) => (
            <View key={i} style={{ width: r.len * px, height: px, backgroundColor: r.color ?? 'transparent' }} />
          ))}
        </View>
      ))}
    </View>
  );
}

function useFrame(def: Frames, run: boolean): number {
  const [tick, setTick] = useState(0);
  const moving = run && def.mode !== 'static' && def.frames.length > 1;
  const last = def.frames.length - 1;
  const finished = def.mode === 'once' && tick >= last;
  useEffect(() => {
    if (!moving || finished) return;
    const id = setInterval(() => setTick((t) => t + 1), def.ms);
    return () => clearInterval(id);
  }, [def.ms, moving, finished]);
  if (!moving) return def.still;
  return def.mode === 'once' ? Math.min(tick, last) : tick % def.frames.length;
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
};

export function PixelAgent(props: PixelAgentProps) {
  return <PixelAgentPose key={props.pose} {...props} />;
}

function PixelAgentPose({ pose, px = 4, digit = null, letter = null, band = null, master = false, animate = true, live = true }: PixelAgentProps) {
  const reduced = useReducedMotion();
  const def = POSES[pose];
  const run = animate && !reduced && (!def.needsLive || live);
  const index = useFrame(def, run);
  const frame = Math.min(index, def.frames.length - 1);

  const palette = useMemo(
    () => ({
      ...PALETTE,
      ...(master ? MASTER_PALETTE : {}),
      p: band ?? (master ? MASTER_PALETTE.o : PALETTE.o),
      ...(pose === 'failed' ? GRAY : {}),
    }),
    [band, master, pose],
  );

  const rows = useMemo(() => {
    let grid = baseRows(digit, letter);
    if (master) grid = compose(grid, CROWN);
    return compose(grid, def.frames[frame]);
  }, [digit, letter, master, def, frame]);

  const lift = (def.lift?.[frame] ?? 0) * px;

  return (
    <View
      aria-hidden
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{ width: SIZE * px, height: SIZE * px + (master ? 2 * px : 0), pointerEvents: 'none' }}
    >
      <View style={{ transform: [{ translateY: -lift }] }}>
        <Grid rows={rows} px={px} palette={palette} />
      </View>
      {master && (
        <View style={{ position: 'absolute', left: -px, right: -px, bottom: 0, height: 2 * px, backgroundColor: '#3A342A', borderTopWidth: px / 2, borderTopColor: '#5A4F3E' }} />
      )}
    </View>
  );
}
