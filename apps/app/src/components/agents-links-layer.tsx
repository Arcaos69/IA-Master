// Les traits de la scène Agents : gris du Master, câbles des comptes, ponts aux croisements, mise en évidence.
// Les tracés sont calculés par @ia-master/core (agents-links) ; ici on les dessine, en View.
import { findBridges, type AccountIndex, type Bridge, type Cable, type NetLine, type Pt, type SceneGeo } from '@ia-master/core';
import { useSyncExternalStore, type ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';

// ---------------------------------------------------------------------------
// Ce qui est survolé ou choisi : gardé hors de la scène, pour qu'un survol ne la redessine pas
// ---------------------------------------------------------------------------

export type StagePick = { id: string; wall: boolean };
/** Rectangle de l'élément survolé et taille du Plateau, dans le repère du Plateau. `wallTop` : haut du titre du mur (brique) ou de l'élément. */
export type FicheAnchor = { wall: boolean; x: number; y: number; w: number; h: number; rootW: number; rootH: number; wallTop: number };
export type StageUi = {
  hov: StagePick | null;
  anchor: FicheAnchor | null;
  pin: StagePick | null;
  /** Batterie survolée ou au clavier, puis batterie touchée. */
  bat: AccountIndex | null;
  batPin: AccountIndex | null;
};

export type UiStore = {
  get: () => StageUi;
  set: (next: Partial<StageUi>) => void;
  subscribe: (listener: () => void) => () => void;
};

export function createUiStore(): UiStore {
  let state: StageUi = { hov: null, anchor: null, pin: null, bat: null, batPin: null };
  const listeners = new Set<() => void>();
  return {
    get: () => state,
    set: (next) => {
      state = { ...state, ...next };
      listeners.forEach((l) => l());
    },
    subscribe: (l) => {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
  };
}

/** `select` rend une valeur stable (chaîne ou objet déjà dans l'état) : seul ce qui change se redessine. */
export function useUi<T>(store: UiStore, select: (s: StageUi) => T): T {
  const read = () => select(store.get());
  return useSyncExternalStore(store.subscribe, read, read);
}

/** « c:<chantier> », « a:<compte> » ou rien. */
const focusOf = (s: StageUi) => {
  const p = s.hov ?? s.pin;
  if (p && !p.wall) return `c:${p.id}`;
  const a = s.bat ?? s.batPin;
  return a === null ? '' : `a:${a}`;
};

// ---------------------------------------------------------------------------
// Traits droits, coins fermés
// ---------------------------------------------------------------------------

export function Poly({ pts, color, width = 2 }: { pts: Pt[]; color: string; width?: number }) {
  const off = Math.floor(width / 2);
  const out: ReactNode[] = [];
  pts.slice(1).forEach((p, i) => {
    const a = pts[i];
    if (a.x === p.x && a.y === p.y) return;
    const horizontal = a.y === p.y;
    out.push(
      <View
        key={i}
        style={
          horizontal
            ? { position: 'absolute', left: Math.min(a.x, p.x) - off, top: a.y - off, width: Math.abs(a.x - p.x) + width, height: width, borderRadius: 1, backgroundColor: color }
            : { position: 'absolute', left: a.x - off, top: Math.min(a.y, p.y) - off, width, height: Math.abs(a.y - p.y) + width, borderRadius: 1, backgroundColor: color }
        }
      />,
    );
  });
  return <>{out}</>;
}

/** Arrivée d'un câble sur un écran : une prise carrée, plus grosse que le trait. */
function Plug({ at, color }: { at: Pt; color: string }) {
  return <View style={{ position: 'absolute', left: at.x - 3, top: at.y - 4, width: 6, height: 9, borderRadius: 2, backgroundColor: color }} />;
}

/** Le pont : on efface le croisement, le vertical repasse tout droit, l'horizontal fait un dos d'âne par-dessus. */
function Hop({ at, back, over, under, overWidth, underWidth }: { at: Pt; back: string; over: string; under: string; overWidth: number; underWidth: number }) {
  return (
    <>
      <View style={{ position: 'absolute', left: at.x - 6, top: at.y - 2, width: 12, height: 5, backgroundColor: back }} />
      <View style={{ position: 'absolute', left: at.x - Math.floor(underWidth / 2), top: at.y - 3, width: underWidth, height: 7, backgroundColor: under }} />
      <View
        style={{
          position: 'absolute',
          left: at.x - 7,
          top: at.y - 7,
          width: 14,
          height: 8 + Math.floor(overWidth / 2),
          borderColor: over,
          borderTopWidth: overWidth,
          borderLeftWidth: overWidth,
          borderRightWidth: overWidth,
          borderTopLeftRadius: 7,
          borderTopRightRadius: 7,
        }}
      />
    </>
  );
}

const CABLE_W = 3;
const FADED = 0.18;

type Props = {
  store: UiStore;
  g: SceneGeo;
  master: Pt[][];
  cables: Cable[];
  /** Départ sous chaque batterie (ou rien). */
  departures: [number | null, number | null];
  /** Liens allumés pendant un événement. */
  lit: { key: string; pts: Pt[] }[];
  colors: { account: readonly [string, string]; wire: string; lit: string; bg: string; panel: string };
};

/**
 * Tous les traits. Seul ce calque écoute le survol : les câbles choisis passent devant, les autres s'estompent.
 */
export function LinksLayer({ store, g, master, cables, departures, lit, colors }: Props) {
  const focus = useUi(store, focusOf);
  const chosen = (c: Cable) => focus === `c:${c.id}` || focus === `a:${c.account}`;
  const picking = cables.some(chosen);
  const front = picking ? cables.filter(chosen) : cables;
  const back = picking ? cables.filter((c) => !chosen(c)) : [];
  const lines: NetLine[] = [...master.map((pts) => ({ net: 'master', pts })), ...cables.map((c) => ({ net: `${c.account}`, pts: c.pts }))];
  const colorOf = (net: string) => (net === 'master' ? colors.wire : colors.account[net === '1' ? 1 : 0]);
  const widthOf = (net: string) => (net === 'master' ? 2 : CABLE_W);
  const faded = (net: string) => picking && net !== 'master' && !front.some((c) => `${c.account}` === net);

  const draw = (c: Cable) => (
    <View key={c.id} style={StyleSheet.absoluteFill}>
      <Poly pts={c.pts} color={colors.account[c.account]} width={CABLE_W} />
      <Plug at={c.pts[c.pts.length - 1]} color={colors.account[c.account]} />
    </View>
  );
  const hop = (b: Bridge) => (
    <View key={`${b.x},${b.y}`} style={[StyleSheet.absoluteFill, (faded(b.over) || faded(b.under)) && { opacity: FADED }]}>
      <Hop
        at={b}
        back={b.y >= g.railY - 4 ? colors.panel : colors.bg}
        over={colorOf(b.over)}
        under={colorOf(b.under)}
        overWidth={widthOf(b.over)}
        underWidth={widthOf(b.under)}
      />
    </View>
  );

  return (
    <>
      {master.map((pts, i) => (
        <Poly key={i} pts={pts} color={colors.wire} />
      ))}
      {lit.map((l) => (
        <Poly key={`lit${l.key}`} pts={l.pts} color={colors.lit} />
      ))}
      {back.length > 0 && <View style={[StyleSheet.absoluteFill, { opacity: FADED }]}>{back.map(draw)}</View>}
      {front.map(draw)}
      {findBridges(lines).map(hop)}
      {departures.map((x, a) =>
        x === null ? null : <View key={`out${a}`} style={{ position: 'absolute', left: x - 5, top: g.T - 2, width: 11, height: 6, borderRadius: 2, backgroundColor: colors.account[a as AccountIndex] }} />,
      )}
    </>
  );
}
