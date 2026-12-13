// « Le Plateau » : le personnage d'un chantier. Un petit ouvrier ORIGINAL de 16×16 « pixels » décrits par des chaînes
// (aucune image) et dessinés avec des View, une par bande de pixels voisins de même couleur (runsOf). Corps vermillon
// ombré, contour sombre, deux yeux crème, une antenne, une tête plus haute que le corps, quatre pattes et un tablier
// d'atelier qui porte le badge du compte (« 1 » ou « 2 ») et l'initiale du modèle (O, S ou H).
//
// Le mouvement se fait par images alternées (jamais d'interpolation molle) : un petit minuteur change d'image.
// Rien ne bouge quand `animate` est faux ou en mode « moins d'animations » : la pose et les couleurs racontent l'état.
import type { AgentPoseId } from '@ia-master/core';
import { useEffect, useMemo, useState } from 'react';
import { View } from 'react-native';
import { useReducedMotion } from 'react-native-reanimated';

const SIZE = 16;

/** Couleur de chaque lettre. « . » = transparent, « _ » (dans une surcouche) = efface le pixel dessous. */
const PALETTE: Record<string, string> = {
  K: '#0A0908', // contour
  o: '#FF5A1F', // corps vermillon
  d: '#C2410C', // ombre du corps
  w: '#F2ECE0', // crème : yeux, papier, tasse
  a: '#E2D6BE', // tablier
  k: '#3D3731', // encre sombre
  g: '#F2B63D', // or
  r: '#D6452B', // rouge
  m: '#B8B0A0', // métal, clavier
  b: '#7A5A3A', // bois du bureau
  f: '#5C574D', // banc, gris sombre
  s: '#5E8C61', // vert (confettis)
};

/** Palette grisée du chantier en échec. */
const GRAY: Record<string, string> = { o: '#8A8377', d: '#5C574D', a: '#A8A294', p: '#8A8377' };

const HEAD = [
  '.......g........',
  '.......K........',
  '....KKKKKKKK....',
  '...KppppppppK...', // bandeau de la couleur du projet (vermillon sans projet)
  '...KooooooooK...',
  '...KowwoowwoK...',
  '...KowwoowwoK...',
  '...KooooooooK...',
  '...KddddddddK...',
  '....KKKKKKKK....',
];
const BODY = [
  '.KoKaaaaaaaaKoK.',
  '.KoKaaaaaaaaKoK.',
  '..KKaaaaaaaaKK..',
  '...KaaaaaaaaK...',
];
const LEGS = ['...KoKoKKoKoK...', '...KKKKKKKKKK...'];

const GLYPHS: Record<string, string[]> = {
  '1': ['.x.', 'xx.', '.x.', 'xxx'],
  '2': ['xx.', '..x', '.x.', 'xxx'],
  O: ['xxx', 'x.x', 'x.x', 'xxx'],
  S: ['xxx', 'xx.', '.xx', 'xxx'],
  H: ['x.x', 'xxx', 'x.x', 'x.x'],
};

/** Pose un petit glyphe de 3×4 sur la grille (les « x » prennent la lettre de couleur `ch`). */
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
  if (digit) stamp(rows, 5, 10, GLYPHS[digit], 'o');
  if (letter) stamp(rows, 9, 10, GLYPHS[letter], 'k');
  return rows;
}

/** Une surcouche : seules les lignes données changent (complétées ou coupées à 16 colonnes). */
const over = (map: Record<number, string>): string[] =>
  Array.from({ length: SIZE }, (_, i) => (map[i] ?? '').padEnd(SIZE, '.').slice(0, SIZE));

/** Applique une surcouche (« . » laisse le dessous, « _ » efface). */
function compose(base: readonly string[], layer: readonly string[]): string[] {
  return base.map((row, y) =>
    [...row].map((c, x) => {
      const o = layer[y]?.[x] ?? '.';
      return o === '.' ? c : o === '_' ? '.' : o;
    }).join(''),
  );
}

const CROWN = over({ 0: '....g..gg..g....', 1: '....gggggggg....' });

const LEGS_STEP = { 14: '...K.KoKKoK.K...', 15: '...K.KKKKKK.K...' };

type Frames = {
  frames: string[][];
  /** Durée d'une image, en ms. */
  ms: number;
  /** loop : en boucle ; once : une seule fois puis on garde la dernière image ; static : une seule image. */
  mode: 'loop' | 'once' | 'static';
  /** Image montrée quand rien ne bouge. */
  still: number;
  /** Hauteur du saut par image, en pixels de la grille. */
  lift?: number[];
  /** Boucle seulement si le chantier travaille vraiment (étincelles d'une correction). */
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
  // Assis au bureau, il tape : les touches du clavier clignotent, 2 images.
  working: {
    frames: [
      over({ 13: '..mmmwmmmwmmmm..', 14: '.bbbbbbbbbbbbbb.', 15: '.bKbbbbbbbbbbKb.' }),
      over({ 13: '..mmmmwmmmwmmm..', 14: '.bbbbbbbbbbbbbb.', 15: '.bKbbbbbbbbbbKb.' }),
    ],
    ms: 160,
    mode: 'loop',
    still: 0,
  },
  // Debout, un sablier doré qui se retourne.
  queued: {
    frames: [hourglass('g', 'w'), hourglass('w', 'g')],
    ms: 2000,
    mode: 'loop',
    still: 0,
  },
  // Il brandit une feuille ; un « ? » à côté de la tête.
  review: {
    frames: [
      over({
        2: 'gg..............',
        3: '..g..........www',
        4: '.g...........wkw',
        5: '.............www',
        6: '.g...........wkw',
        7: '.............www',
        8: '.............oK.',
        9: '.............oK.',
      }),
    ],
    ms: 1000,
    mode: 'static',
    still: 0,
  },
  // Une clé à molette ; trois étincelles qui ne tournent que si la correction travaille vraiment.
  fixing: {
    frames: [
      over({ 2: '..............g.', 3: '.............gmg', 4: '.............mmm', 5: '..............m.', 6: '..............m.', 7: '..............m.' }),
      over({ 2: '.............g.g', 3: '..............m.', 4: '.............mmm', 5: '..............m.', 6: '..............m.', 7: '..............m.' }),
    ],
    ms: 420,
    mode: 'loop',
    still: 0,
    needsLive: true,
  },
  // Il marche vers la porte « main » ; deux branches se rejoignent, une seule fois.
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
  // Il saute, bras levés ; des confettis, une seule fois (900 ms).
  merged: {
    frames: [
      over({
        0: '.g....o....s..g.',
        2: '..s......g......',
        6: '.Ko.........oK..',
        7: '.Ko.........oK..',
        8: '.Ko.........oK..',
        10: '.__.........__..',
        11: '.__.........__..',
      }),
      over({
        1: '....g.....o....s',
        3: '.s.........g....',
        6: '.Ko.........oK..',
        7: '.Ko.........oK..',
        8: '.Ko.........oK..',
        10: '.__.........__..',
        11: '.__.........__..',
      }),
      over({
        6: '.Ko.........oK..',
        7: '.Ko.........oK..',
        8: '.Ko.........oK..',
        10: '.__.........__..',
        11: '.__.........__..',
      }),
    ],
    ms: 300,
    mode: 'once',
    still: 2,
    lift: [2, 1, 0],
  },
  // Assis, la tête basse, gris, une croix rouge fixe.
  failed: {
    frames: [
      over({
        3: '.............r.r',
        4: '..............r.',
        5: '...KooooooooK.r.',
        7: '...KowwoowwoK...',
        14: '...KKKKKKKKKK...',
        15: '...ffffffffff...',
      }),
    ],
    ms: 1000,
    mode: 'static',
    still: 0,
  },
  // Le Master au repos : une tasse fumante et un « z » qui clignote lentement.
  idle: {
    frames: [
      over({ 1: 'ggg.............', 2: '.g..............', 3: 'ggg.............', 6: '.............w..', 7: '.............w..', 9: '.............www', 10: '.............www', 11: '.............KKK' }),
      over({ 6: '..............w.', 7: '..............w.', 9: '.............www', 10: '.............www', 11: '.............KKK' }),
    ],
    ms: 1100,
    mode: 'loop',
    still: 0,
  },
  // Il marche : deux images.
  walk: {
    frames: [over({}), over(LEGS_STEP)],
    ms: 160,
    mode: 'loop',
    still: 0,
  },
};

/** Toutes les poses (planche des poses des captures). */
export const PIXEL_POSES = Object.keys(POSES) as AgentPoseId[];

type Run = { color: string | null; len: number };

/** Regroupe les pixels voisins de même couleur : une View par bande plutôt que par pixel. */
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

/** Image à montrer : un minuteur change d'image quand `run` est vrai, sinon la pose reste figée sur son image de repos. */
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
  /** Taille d'un pixel : 3, 4 ou 5 px (entier). */
  px?: 3 | 4 | 5;
  /** « 1 » ou « 2 » sur le badge du tablier ; null = badge vide (rien n'est inventé). */
  digit?: '1' | '2' | null;
  /** O, S ou H sur le badge du tablier. */
  letter?: 'O' | 'S' | 'H' | null;
  /** Couleur du projet : bandeau sur la tête. */
  band?: string | null;
  /** Le Master : couronne dorée et estrade. */
  master?: boolean;
  /** Le personnage a le droit de bouger (écran affiché, plafond d'animés respecté). */
  animate?: boolean;
  /** Le chantier travaille vraiment (les étincelles d'une correction ne tournent que dans ce cas). */
  live?: boolean;
};

/** Une pose = une instance : la pose qui change repart de sa première image (merging, merged : une seule fois). */
export function PixelAgent(props: PixelAgentProps) {
  return <PixelAgentPose key={props.pose} {...props} />;
}

function PixelAgentPose({ pose, px = 4, digit = null, letter = null, band = null, master = false, animate = true, live = true }: PixelAgentProps) {
  const reduced = useReducedMotion();
  const def = POSES[pose];
  const run = animate && !reduced && (!def.needsLive || live);
  const index = useFrame(def, run);
  const frame = Math.min(index, def.frames.length - 1);

  const palette = useMemo(() => ({ ...PALETTE, p: band ?? PALETTE.o, ...(pose === 'failed' ? GRAY : {}) }), [band, pose]);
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
        // L'estrade : une marche sombre sous les pieds du Master.
        <View style={{ position: 'absolute', left: -px, right: -px, bottom: 0, height: 2 * px, backgroundColor: '#3A342A', borderTopWidth: px / 2, borderTopColor: '#5A4F3E' }} />
      )}
    </View>
  );
}
