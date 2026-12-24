// Tracés de la scène Agents : places des stations, traits gris du Master, câbles des comptes et ponts.
// Calcul pur (aucune vue) : l'appli ne fait que dessiner ce qui sort d'ici.

import { AGENT_COLUMNS, accountLabel, type AgentColumnId, type BatterySlot } from './agents.ts';
import { FREE_AI_CATALOG } from './free-ai.ts';

export type Pt = { x: number; y: number };

/** Mesures de la scène, partagées entre le calcul des tracés et le dessin. */
export const SCENE = {
  /** Place d'un personnage : largeur, hauteur (personnage, nom, jauge). */
  slotW: 76,
  slotH: 116,
  /** Écran du bureau : décalage depuis la place, largeur, hauteur de sa vitre. */
  screenX: 68,
  screenW: 48,
  screenTop: 18,
  screenH: 32,
  /** Étiquette du compte, au-dessus de l'écran. */
  tagTop: 2,
  tagW: 58,
  tagH: 14,
  /** Hauteur, dans la place, du trait gris vers le personnage. */
  tickY: 32,
  /** Entre le haut (batteries) et la ligne de production : de quoi loger les couloirs et le bus. */
  gap: 44,
  /** Couloirs horizontaux des câbles (un par compte), puis le bus gris, sous le bas des batteries. */
  lanes: [8, 18],
  bus: 30,
  head: 36,
  /** Largeur de zone à partir de laquelle les stations sont côte à côte, et sous laquelle les batteries passent sous le Master. */
  wideMin: 840,
  narrowMax: 440,
} as const;

/** Compte : 0 et 1 sont les emplacements de batterie. */
export type AccountIndex = 0 | 1;

export type AccountLink = { slot: AccountIndex | null; name: string };

/** Compte d'un passage en cours : son emplacement de batterie et son nom. Inconnu : rien, on n'invente pas de lien. */
export function accountLink(profileId: string | null, slots: readonly BatterySlot[]): AccountLink | null {
  if (!profileId) return null;
  const i = slots.findIndex((s) => s.profileId === profileId);
  if (i === 0 || i === 1) return { slot: i, name: slots[i].label };
  const known = /^claude-\d+$/.test(profileId) || profileId === 'antigravity' || FREE_AI_CATALOG.some((a) => a.id === profileId);
  const name = known ? accountLabel(profileId) : null;
  return name ? { slot: null, name } : null;
}

export type Station = { ox: number; oy: number; h: number; nx: number; ny: number };
export type SceneGeo = {
  wide: boolean;
  narrow: boolean;
  W: number;
  T: number;
  railY: number;
  cw: number;
  rh: number;
  mx: number;
  busY: number;
  titleX: number;
  slotX: number;
  st: Record<AgentColumnId, Station>;
};

/** `W` : largeur de la zone ; `T` : hauteur du haut ; `slots` : nombre de places de chaque station. */
export function sceneGeo(W: number, T: number, slots: Record<AgentColumnId, number>): SceneGeo {
  const wide = W >= SCENE.wideMin;
  const cw = wide ? Math.floor(W / AGENT_COLUMNS.length) : W;
  const nodeX = wide ? 20 : 24;
  const heights = AGENT_COLUMNS.map((c) => SCENE.head + Math.max(1, slots[c.id]) * SCENE.slotH + 6);
  const tallest = Math.max(...heights);
  const railY = T + SCENE.gap;
  const st = {} as Record<AgentColumnId, Station>;
  let along = 0;
  AGENT_COLUMNS.forEach((c, i) => {
    const ox = wide ? i * cw : 0;
    const oy = wide ? 0 : along;
    st[c.id] = { ox, oy, h: wide ? tallest : heights[i], nx: ox + nodeX, ny: railY + oy + 8 };
    along += heights[i];
  });
  return {
    wide,
    narrow: W < SCENE.narrowMax,
    W,
    T,
    railY,
    cw,
    rh: wide ? tallest : along,
    mx: Math.round(W / 2),
    busY: T + SCENE.bus,
    titleX: wide ? 32 : 38,
    slotX: wide ? 32 : 36,
    st,
  };
}

/** Où se pose le personnage n° `i` de la station (repère de la ligne de production). */
export const slotAt = (g: SceneGeo, id: AgentColumnId, i: number): Pt => ({ x: g.st[id].ox + g.slotX, y: g.st[id].oy + SCENE.head + i * SCENE.slotH });

const tickAt = (g: SceneGeo, id: AgentColumnId, i: number) => g.railY + slotAt(g, id, i).y + SCENE.tickY;

/** Le trait Master → bus → nœud → personnage n° `i` de la station, dans le repère de la zone. */
export function masterLink(g: SceneGeo, id: AgentColumnId, i: number): Pt[] {
  const s = g.st[id];
  const y = tickAt(g, id, i);
  return [
    { x: g.mx, y: g.T },
    { x: g.mx, y: g.busY },
    { x: s.nx, y: g.busY },
    { x: s.nx, y },
    { x: s.ox + g.slotX + 6, y },
  ];
}

/** Les traits gris du Master au repos : tronc, bus, rails et départs vers chaque personnage. */
export function masterLines(g: SceneGeo, counts: Record<AgentColumnId, number>, trunkTop: number): Pt[][] {
  const out: Pt[][] = [
    [
      { x: g.mx, y: trunkTop },
      { x: g.mx, y: g.busY },
    ],
    [
      { x: g.wide ? g.st.queued.nx : g.mx, y: g.busY },
      { x: g.wide ? g.st.merging.nx : g.st.queued.nx, y: g.busY },
    ],
  ];
  const last = (id: AgentColumnId) => (counts[id] > 0 ? tickAt(g, id, counts[id] - 1) : g.st[id].ny);
  if (g.wide) {
    for (const c of AGENT_COLUMNS) {
      out.push([
        { x: g.st[c.id].nx, y: g.busY },
        { x: g.st[c.id].nx, y: last(c.id) },
      ]);
    }
  } else {
    out.push([
      { x: g.st.queued.nx, y: g.busY },
      { x: g.st.queued.nx, y: Math.max(...AGENT_COLUMNS.map((c) => last(c.id))) },
    ]);
  }
  for (const c of AGENT_COLUMNS) {
    for (let i = 0; i < counts[c.id]; i++) out.push(masterLink(g, c.id, i).slice(-2));
  }
  return out;
}

/** Les deux descentes d'une colonne : celle du compte 1 (près des écrans), celle du compte 2 (au bord). */
export function trunkXs(g: SceneGeo, id: AgentColumnId): [number, number] {
  const ox = g.st[id].ox;
  if (g.wide) {
    const inner = ox + Math.min(g.cw - 4, 172);
    return [inner, inner + 8];
  }
  const inner = ox + Math.min(g.W - 12, 184);
  return [inner, inner + 10];
}

/** Point de départ sous une batterie : au plus près de son centre, à 10 px au moins de toute autre verticale. */
export function departureX(center: number, half: number, avoid: readonly number[]): number {
  const c = Math.round(center);
  const reach = Math.max(0, Math.floor(half) - 8);
  for (let d = 0; d <= reach; d += 2) {
    for (const x of [c - d, c + d]) if (avoid.every((a) => Math.abs(a - x) >= 10)) return x;
  }
  return c;
}

/** Un chantier qui travaille avec le compte d'une batterie ; `index` : sa place dans la station. */
export type CableWorker = { id: string; account: AccountIndex; station: AgentColumnId; index: number };
export type Cable = { id: string; account: AccountIndex; pts: Pt[] };

/**
 * Un câble par chantier : sous la batterie, dans le couloir du compte, puis sa descente dans la colonne, jusqu'au
 * bord droit de l'écran. Les câbles d'un même compte se recouvrent exactement : un tronc qui se divise.
 * `masterW` : largeur du Master entre les deux batteries (ignorée quand elles sont dessous).
 */
export function cablePlan(g: SceneGeo, masterW: number, workers: readonly CableWorker[]): { cables: Cable[]; departures: [number | null, number | null] } {
  // Mêmes mesures que la mise en page du haut : 16 px entre les batteries étroites, 8 px de part et d'autre du Master.
  const sideW = g.narrow ? (g.W - 16) / 2 : Math.max(0, (g.W - masterW - 16) / 2);
  const centers = [sideW / 2, g.W - sideW / 2];
  const half = Math.min(190, sideW) / 2;
  const taken = [g.mx, ...workers.map((w) => trunkXs(g, w.station)[w.account])];
  const departures: [number | null, number | null] = [null, null];
  for (const a of [0, 1] as const) {
    if (!workers.some((w) => w.account === a)) continue;
    const x = departureX(centers[a], half, taken);
    departures[a] = x;
    taken.push(x);
  }
  const cables = workers.map((w) => {
    const p = slotAt(g, w.station, w.index);
    const x = departures[w.account] as number;
    const lane = g.T + SCENE.lanes[w.account];
    const tx = trunkXs(g, w.station)[w.account];
    const y = g.railY + p.y + SCENE.screenTop + SCENE.screenH / 2;
    return {
      id: w.id,
      account: w.account,
      pts: [
        { x, y: g.T },
        { x, y: lane },
        { x: tx, y: lane },
        { x: tx, y },
        { x: p.x + SCENE.screenX + SCENE.screenW + 2, y },
      ],
    };
  });
  return { cables, departures };
}

/** `net` : ce qui est relié ensemble (le Master, un compte). Deux tracés de réseaux différents ne se raccordent jamais. */
export type NetLine = { net: string; pts: Pt[] };
export type Bridge = Pt & { over: string; under: string };

type Segment = { net: string; horizontal: boolean; at: number; from: number; to: number };

export function segmentsOf(lines: readonly NetLine[]): Segment[] {
  return lines.flatMap(({ net, pts }) =>
    pts.slice(1).flatMap((b, i) => {
      const a = pts[i];
      if (a.x === b.x && a.y === b.y) return [];
      const horizontal = a.y === b.y;
      const [u, v] = horizontal ? [a.x, b.x] : [a.y, b.y];
      return [{ net, horizontal, at: horizontal ? a.y : a.x, from: Math.min(u, v), to: Math.max(u, v) }];
    }),
  );
}

/** Croisements de deux réseaux : le trait horizontal (`over`) saute par-dessus le vertical (`under`). */
export function findBridges(lines: readonly NetLine[]): Bridge[] {
  const segs = segmentsOf(lines);
  const out = new Map<string, Bridge>();
  for (const h of segs) {
    if (!h.horizontal) continue;
    for (const v of segs) {
      if (v.horizontal || v.net === h.net) continue;
      if (v.at > h.from && v.at < h.to && h.at > v.from && h.at < v.to) out.set(`${v.at},${h.at}`, { x: v.at, y: h.at, over: h.net, under: v.net });
    }
  }
  return [...out.values()];
}
