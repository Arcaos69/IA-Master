import {
  CROWN_ROWS,
  DEFAULT_MASTER_STYLE,
  DEFAULT_WORKER_STYLE,
  resolveAgentLook,
  type AgentPoseId,
  type AgentStyle,
} from '@ia-master/core';
import { useEffect, useMemo, useState } from 'react';
import { View } from 'react-native';
import { useReducedMotion } from 'react-native-reanimated';

const SIZE = 16;

const PALETTE: Record<string, string> = {
  K: '#0A0908', // contour sombre net
  o: '#F97316', // orange mascotte
  d: '#EA580C', // ombre orange
  w: '#FFFFFF', // blanc pur (tasse, reflets clavier)
  a: '#E2D6BE', // tablier d'atelier
  k: '#292524', // encre sombre (papier, poteau des poses)
  i: '#292524', // initiale du modèle O/S/H (claire ou foncée selon le tablier)
  n: '#F97316', // chiffre du compte (couleur du corps, ou encre si illisible)
  c: '#DC2626', // accessoire : couleur principale
  q: '#991B1B', // accessoire : contour ou ombre
  g: '#FACC15', // or (couronne, étincelles, sablier)
  y: '#D97706', // ambre (zzz lisible sur fond clair)
  r: '#DC2626', // rouge (croix échec)
  m: '#78716C', // métal clé / clavier
  b: '#785A3C', // bois du bureau
  f: '#57534E', // banc
  s: '#16A34A', // vert (confettis)
};

// Pose « failed » : tout en gris, accessoire compris ; l'initiale garde l'encre d'origine (le tablier gris est clair).
const GRAY: Record<string, string> = {
  o: '#78716C',
  d: '#57534E',
  a: '#A8A29E',
  p: '#78716C',
  n: '#78716C',
  i: '#292524',
  c: '#78716C',
  q: '#57534E',
};

const HEAD = [
  '................',
  '................',
  '..KKKKKKKKKKKK..',
  '..KppppppppppK..',
  '..KooooooooooK..',
  'KKKoKooooooKoKKK',
  'KooooKooooKooooK',
  'KKKoKooooooKoKKK',
  '..KooooooooooK..',
];

const BODY = [
  '..KaaaaaaaaaaK..',
  '..KaaaaaaaaaaK..',
  '..KaaaaaaaaaaK..',
  '..KaaaaaaaaaaK..',
];

// 4 pattes nettes et fermées en bas
const LEGS = [
  '..KoK.KKKK.KoK..',
  '..KoK.K..K.KoK..',
  '..KKK.K..K.KKK..',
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
  if (digit) stamp(rows, 4, 9, GLYPHS[digit], 'n');
  if (letter) stamp(rows, 9, 9, GLYPHS[letter], 'i');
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

// Couronne centrée (x=4..11) sans toucher les bords x=0..2 ni x=14..15
const CROWN = over(CROWN_ROWS);

const LEGS_STEP = {
  14: '..KKK.K..K.KKK..',
  15: '..___..KK..___..',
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
        0: 'yy............ww',
        1: '.y............kw',
        2: 'y.............ww',
        3: '..............kw',
        4: 'y.............ww',
      }),
    ],
    ms: 1000,
    mode: 'static',
    still: 0,
  },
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
  failed: {
    frames: [
      over({
        0: '.............r.r',
        1: '..............r.',
        2: '.............r.r',
        5: 'KKKooooooooooKKK',
        6: 'KooKooooooooKooK',
        7: 'KKKooooooooooKKK',
        13: '..KKKKKKKKKKKK..',
        14: '..ffffffffffff..',
        15: '..____________..',
      }),
    ],
    ms: 1000,
    mode: 'static',
    still: 0,
  },
  // Le "zz" tient sur 2 colonnes (x=0..1) et la tasse sur x=14..15 : aucune collision avec la couronne ni la tête !
  idle: {
    frames: [
      over({ 0: 'yy..............', 1: '.y............m.', 2: 'yy..............', 3: '..............ww', 4: '..............KK' }),
      over({ 1: '...............m', 3: '..............ww', 4: '..............KK' }),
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
  /** Apparence choisie (corps, tablier, accessoire). Absente : l'apparence d'origine. */
  style?: AgentStyle;
};

export function PixelAgent(props: PixelAgentProps) {
  return <PixelAgentPose key={props.pose} {...props} />;
}

function PixelAgentPose({ pose, px = 4, digit = null, letter = null, band = null, master = false, animate = true, live = true, style }: PixelAgentProps) {
  const reduced = useReducedMotion();
  const def = POSES[pose];
  const run = animate && !reduced && (!def.needsLive || live);
  const index = useFrame(def, run);
  const frame = Math.min(index, def.frames.length - 1);

  // Les règles de contraste (tablier, initiale, chiffre) et l'accessoire permis au Master sont appliqués ici.
  const bodyId = style?.body;
  const apronId = style?.apron;
  const accessoryId = style?.accessory;
  const look = useMemo(() => {
    const base = master ? DEFAULT_MASTER_STYLE : DEFAULT_WORKER_STYLE;
    return resolveAgentLook(
      { body: bodyId ?? base.body, apron: apronId ?? base.apron, accessory: accessoryId ?? base.accessory },
      master,
    );
  }, [master, bodyId, apronId, accessoryId]);

  const palette = useMemo(
    () => ({
      ...PALETTE,
      o: look.body,
      d: look.shade,
      a: look.apron,
      i: look.ink,
      n: look.digit,
      c: look.accessory.c,
      q: look.accessory.q,
      p: band ?? look.body,
      ...(pose === 'failed' ? GRAY : {}),
    }),
    [band, look, pose],
  );

  // Ordre des calques : tête et corps, couronne, accessoire, puis la pose. L'accessoire reste dans la zone sûre
  // (x=3..12, lignes 0-1 et 4) : aucun pixel commun avec la couronne ni avec les calques des poses.
  const accessoryRows = look.accessory.rows;
  const rows = useMemo(() => {
    let grid = baseRows(digit, letter);
    if (master) grid = compose(grid, CROWN);
    grid = compose(grid, over(accessoryRows));
    return compose(grid, def.frames[frame]);
  }, [digit, letter, master, def, frame, accessoryRows]);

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
