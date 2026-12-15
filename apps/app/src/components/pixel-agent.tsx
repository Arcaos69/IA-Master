import type { AgentPoseId } from '@ia-master/core';
import { useEffect, useMemo, useState } from 'react';
import { View } from 'react-native';
import { useReducedMotion } from 'react-native-reanimated';

const SIZE = 16;

const PALETTE: Record<string, string> = {
  K: '#0A0908', // contour sombre net (parfait sur le fond papier beige)
  o: '#F97316', // orange mascotte
  d: '#EA580C', // ombre orange
  w: '#F2ECE0', // crème : papier, tasse, clavier
  a: '#E2D6BE', // tablier d'atelier
  k: '#292524', // encre sombre (initiale O/S/H)
  g: '#FACC15', // or (couronne, étincelles, sablier)
  r: '#DC2626', // rouge (croix échec)
  m: '#A8A29E', // métal, clavier
  b: '#785A3C', // bois du bureau
  f: '#57534E', // banc
  s: '#16A34A', // vert (confettis)
};

const MASTER_PALETTE: Record<string, string> = { o: '#9CA3AF', d: '#6B7280' };
const GRAY: Record<string, string> = { o: '#78716C', d: '#57534E', a: '#A8A29E', p: '#78716C' };

// Silhouette exacte de la mascotte :
// - Bloc carré large (colonnes 2..13)
// - Oreilles/bras latéraux (colonnes 0..1 et 14..15)
// - Yeux > < nets et espacés
// - 4 pattes séparées en peigne en bas
const HEAD = [
  '................',
  '................',
  '..KKKKKKKKKKKK..',
  '..KppppppppppK..', // bandeau projet (orange/gris par défaut)
  '..KooooooooooK..',
  'KKKoKooooooKoKKK', // haut des yeux > < + oreilles latérales
  'KooooKooooKooooK', // pointe des yeux > <
  'KKKoKooooooKoKKK', // bas des yeux > < + oreilles latérales
  '..KooooooooooK..',
];

const BODY = [
  '..KaaaaaaaaaaK..', // tablier pleine largeur (10 px intérieurs)
  '..KaaaaaaaaaaK..',
  '..KaaaaaaaaaaK..',
  '..KaaaaaaaaaaK..',
];

// 4 pattes séparées : [patte 1] [trou] [patte 2] [grand trou central] [patte 3] [trou] [patte 4]
const LEGS = [
  '..KoK.KoKKoK.KoK',
  '..KoK.KoKKoK.KoK',
  '..KKK.KKKKKK.KKK',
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
  // Centré sur le tablier (lignes 9..12, colonnes 4..11)
  if (digit) stamp(rows, 4, 9, GLYPHS[digit], 'o');
  if (letter) stamp(rows, 9, 9, GLYPHS[letter], 'k');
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

// Couronne dorée à 3 pointes posée proprement sur le toit plat (lignes 0..2)
const CROWN = over({
  0: '...g...gg...g...',
  1: '...gggggggggg...',
  2: '...KKKKKKKKKK...',
});

// Animation de marche : les pattes extérieures se lèvent d'1 pixel
const LEGS_STEP = {
  14: '..KKK.KoKKoK.KKK',
  15: '..___..KKKK..___',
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
    0: '.............KKK',
    1: `.............K${top}K`,
    2: '..............K.',
    3: `.............K${bottom}K`,
    4: '.............KKK',
  });

const POSES: Record<AgentPoseId, Frames> = {
  // Assis derrière un petit bureau avec clavier qui clignote
  working: {
    frames: [
      over({ 13: '..mmmwmmmwmmmm..', 14: '.bbbbbbbbbbbbbb.', 15: '.bKbbbbbbbbbbKb.' }),
      over({ 13: '..mmmmwmmmwmmm..', 14: '.bbbbbbbbbbbbbb.', 15: '.bKbbbbbbbbbbKb.' }),
    ],
    ms: 160,
    mode: 'loop',
    still: 0,
  },
  // Sablier en haut à droite (ne touche plus l'oreille)
  queued: {
    frames: [hourglass('g', 'w'), hourglass('w', 'g')],
    ms: 2000,
    mode: 'loop',
    still: 0,
  },
  // Point d'interrogation à gauche + feuille à droite (en haut, sans toucher le corps)
  review: {
    frames: [
      over({
        0: 'gg...........www',
        1: '..g..........wkw',
        2: '.g...........www',
        3: '.............wkw',
        4: '.g...........www',
      }),
    ],
    ms: 1000,
    mode: 'static',
    still: 0,
  },
  // Clé à molette en haut à droite (dégagée du visage)
  fixing: {
    frames: [
      over({ 0: '..............g.', 1: '.............gmg', 2: '.............mmm', 3: '..............m.', 4: '..............m.' }),
      over({ 0: '.............g.g', 1: '..............m.', 2: '.............mmm', 3: '..............m.', 4: '..............m.' }),
    ],
    ms: 420,
    mode: 'loop',
    still: 0,
    needsLive: true,
  },
  // Porte « main » en haut à droite + fusion des branches
  merging: {
    frames: [
      over({ 0: '.............g.g', 1: '..............g.', 2: '.............KKK', 3: '.............KkK', 4: '.............KkK' }),
      over({ 0: '.............g.g', 1: '..............g.', 2: '.............KKK', 3: '.............KkK', 4: '.............KkK', ...LEGS_STEP }),
      over({ 0: '..............g.', 1: '..............g.', 2: '.............KKK', 3: '.............KkK', 4: '.............KkK' }),
      over({ 0: '..............g.', 1: '..............g.', 2: '.............KKK', 3: '.............KkK', 4: '.............KkK', ...LEGS_STEP }),
      over({ 0: '..............g.', 1: '..............g.', 2: '.............ggg', 3: '.............KkK', 4: '.............KkK' }),
    ],
    ms: 220,
    mode: 'once',
    still: 4,
  },
  // Saut de joie + bras/oreilles levés + confettis
  merged: {
    frames: [
      over({
        0: '.g....o....s..g.',
        1: '..s......g......',
        4: 'KK............KK',
        5: 'Ko_.........._oK',
        6: 'KK_.........._KK',
        7: '__............__',
      }),
      over({
        0: '....g.....o....s',
        1: '.s.........g....',
        4: 'KK............KK',
        5: 'Ko_.........._oK',
        6: 'KK_.........._KK',
        7: '__............__',
      }),
      over({
        4: 'KK............KK',
        5: 'Ko_.........._oK',
        6: 'KK_.........._KK',
        7: '__............__',
      }),
    ],
    ms: 300,
    mode: 'once',
    still: 2,
    lift: [2, 1, 0],
  },
  // Échec : palette grise, yeux baissés, croix rouge en haut à droite, assis sur le banc
  failed: {
    frames: [
      over({
        0: '.............r.r',
        1: '..............r.',
        2: '.............r.r',
        5: 'KKKooooooooooKKK',
        6: 'KooKooooooooKooK',
        7: 'KKKooooooooooKKK',
        14: '..KKKKKKKKKKKK..',
        15: '..ffffffffffff..',
      }),
    ],
    ms: 1000,
    mode: 'static',
    still: 0,
  },
  // Repos (Master) : petit « z » en haut à gauche + tasse fumante en haut à droite (hors du corps)
  idle: {
    frames: [
      over({ 0: 'ggg..........w..', 1: '.g...........w..', 2: 'ggg..........www', 3: '.............www', 4: '.............KKK' }),
      over({ 0: '..............w.', 1: '..............w.', 2: '.............www', 3: '.............www', 4: '.............KKK' }),
    ],
    ms: 1100,
    mode: 'loop',
    still: 0,
  },
  // Marche normale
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
