// « Le Plateau » : la scène de l'écran Agents. Le Master et ses deux batteries en haut, la ligne de production
// au milieu (5 stations, un personnage par chantier actif), le mur des fusions en bas (7 jours au plus, une rangée par
// projet, sans défilement : seulement les briques qui tiennent).
// Tout est en View : ni canvas, ni SVG. Les données viennent de @ia-master/core (buildStage, fusionWall, diffStations…).
//
// Géométrie : tout se déduit de deux mesures (largeur de la zone, hauteur du haut) et de tailles fixes. Les traits sont
// posés sur des coordonnées entières, en 2 px, dans un seul repère (la zone, sans bordure ni marge) : ils finissent
// exactement sur les nœuds et les personnages.
import {
  AGENT_COLUMNS,
  afterLine,
  badgeOf,
  batteryView,
  buildStage,
  diffStations,
  fitWall,
  formatEstimateAt,
  formatTokens,
  fusionWall,
  masterLine,
  showMasterWhip,
  stationGroups,
  styleForLetter,
  tokenTier,
  topSmoker,
  wallCapacity,
  wallTopBrick,
  type AgentCard,
  type AgentColumnId,
  type BatterySlot,
  type BatteryView,
  type Capacity,
  type FittedWallRow,
  type QuotaReading,
  type Stage,
  type StageCharacter,
  type StagePacket,
  type WaitInfo,
} from '@ia-master/core';
import { useRouter } from 'expo-router';
import { useEffect, useMemo, useRef, useState, type ComponentRef, type ReactNode } from 'react';
import { Platform, Pressable, StyleSheet, View } from 'react-native';
import Animated, {
  cancelAnimation,
  Easing,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withSequence,
  withTiming,
  type SharedValue,
} from 'react-native-reanimated';

import { HistoryLink } from '@/components/history-link';
import { motion } from '@/components/agents-motion';
import { MasterWhip, useWhipCrack } from '@/components/master-whip';
import { MASTER_WHIP_HAND, PixelAgent } from '@/components/pixel-agent';
import { ThemedText } from '@/components/themed-text';
import { useAgentStyles } from '@/hooks/use-agent-styles';
import { useColorScheme } from '@/hooks/use-color-scheme';
import { useScreenActive } from '@/hooks/use-screen-active';
import { Accent, Fonts, projectColor, Spacing, Tap, Touch } from '@/constants/theme';

// ---------------------------------------------------------------------------
// Couleurs et mesures : la scène suit le thème (sombre = valeurs d'origine, clair = papier).
// Vermillon, personnages, or et tuyau sont identiques dans les deux.
// ---------------------------------------------------------------------------

export type StagePalette = {
  bg: string;
  el: string;
  line: string;
  ink: string;
  soft: string;
  bubble: string;
  bubbleText: string;
  fiche: string;
  glass: string;
  danger: string;
  goldText: string;
  brickBorderWidth: number;
  brickBorder: string;
  grid: string;
  panelEdge: string;
};

const STAGE_PALETTES: Record<'light' | 'dark', StagePalette> = {
  dark: {
    bg: '#16140F',
    el: '#211E18',
    line: '#3A342A',
    ink: '#F2ECE0',
    soft: '#A39A8A',
    bubble: '#F2ECE0',
    bubbleText: '#16140F',
    fiche: '#1B1812',
    glass: '#0E0C09',
    danger: '#F08A74',
    goldText: '#E6B422',
    brickBorderWidth: 0,
    brickBorder: 'transparent',
    grid: 'rgba(242,235,221,0.07)',
    panelEdge: '#322D23',
  },
  light: {
    bg: '#F4EFE4',
    el: '#FBF8F1',
    line: '#9C8F76',
    ink: '#1C1A16',
    soft: '#5F5849',
    bubble: '#1C1A16',
    bubbleText: '#F2ECE0',
    fiche: '#FBF8F1',
    glass: '#E8E0CF',
    danger: '#B02E18',
    goldText: '#8A6508',
    brickBorderWidth: 1,
    brickBorder: '#5F5849',
    grid: 'rgba(28,26,22,0.07)',
    panelEdge: '#DCD2BD',
  },
};

/** Palette de la scène pour un thème résolu. */
export function stagePalette(scheme: 'light' | 'dark'): StagePalette {
  return STAGE_PALETTES[scheme];
}

const SPR = 64; // personnage 16 × 16 à 4 px
const SLOT_H = SPR + 52; // personnage + nom (2 lignes) + jauge
const SLOT_W = 76;
const SCREEN_X = 68; // le bureau (écran) est à droite du personnage
const SCREEN_W = 48;
const SCREEN_MID = 22; // hauteur du milieu de l'écran, depuis le haut de l'emplacement
const TICK_Y = 32; // hauteur du milieu du personnage, depuis le haut de l'emplacement
const GAP = 32; // espace entre le Master et la ligne de production
const BUS = 16; // le bus horizontal, sous le Master
const HEAD = 36; // titre + nombre de chaque station
const WIDE_MIN = 840; // largeur de la zone à partir de laquelle les 5 stations s'alignent
const NARROW_MAX = 440; // en dessous, les batteries passent sous le Master
const GOLD = '#E6B422'; // brique du monument : jaune-ocre chaud, sans dégradé
const GOLD_HI = '#F7D56A';
const MAX_ANIMATED = 12;
const WALK_MS = 700;

type Pt = { x: number; y: number };

const STATION_LABEL = Object.fromEntries(AGENT_COLUMNS.map((c) => [c.id, c.label])) as Record<AgentColumnId, string>;
const who = (c: Pick<AgentCard, 'account' | 'model'>) => [c.account, c.model].filter(Boolean).join(' · ') || 'compte inconnu';
const tokensOf = (c: AgentCard) => (c.tokens === null ? '—' : formatTokens(c.tokens));
const dateOf = (c: AgentCard) => {
  const t = Date.parse(c.finishedAt ?? c.updatedAt);
  return Number.isFinite(t) ? new Date(t).toLocaleString('fr-FR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—';
};

/** « Après : titre (état) » d'une carte, d'après les cartes affichées (sinon l'identifiant court). */
const afterOf = (dependsOn: string, cards: readonly AgentCard[]) =>
  afterLine({ depends_on: dependsOn }, cards.map((k) => ({ id: k.id, title: k.title, run_state: k.state })));

/** Une ligne de la fiche : une étiquette, une valeur. */
type Fact = [label: string, value: string];
type Fiche = { id: string; wall: boolean; title: string; facts: Fact[]; badges: string[]; label: string };

function ficheOf(c: AgentCard, wall: boolean, flags: { smoker: boolean; monument: boolean }, project?: string, after?: string | null, endText?: string | null): Fiche {
  const attempt = `n° ${Math.max(1, c.attempt)}`;
  const facts: Fact[] = wall
    ? [
        ...(project ? ([['Projet', project]] as Fact[]) : []),
        ['Fusionné le', dateOf(c)],
        ['Durée', c.elapsedText],
        ['Tokens', tokensOf(c)],
        ['Compte · modèle', who(c)],
        ['Tentative', attempt],
      ]
    : [
        ['Étape', c.stateLabel],
        ['Depuis', c.elapsedText],
        ['Compte · modèle', who(c)],
        ['Tokens', tokensOf(c)],
        ['Tentative', attempt],
      ];
  if (!wall && c.state === 'failed' && c.attention) facts.push(['Raison', c.attention]);
  if (!wall && after) facts.push(['Après', after.replace(/^Après : /, '')]);
  if (!wall && endText) facts.push(['Fin estimée', endText]);
  const badges = [flags.smoker ? 'Le plus gourmand du moment' : '', flags.monument ? 'Le monument de la semaine' : ''].filter(Boolean);
  const label = `${c.title}. ${facts.map(([k, v]) => `${k} : ${v}`).join('. ')}${badges.length ? `. ${badges.join('. ')}` : ''}`;
  return { id: c.id, wall, title: c.title, facts, badges, label };
}

// ---------------------------------------------------------------------------
// Ce que la scène retient d'un changement de données (déplacements, arrivées, paquets, annonces)
// ---------------------------------------------------------------------------

type PacketRun = { key: string; id: string; packet: StagePacket };
type Events = {
  recent: { id: string; at: number }[];
  walking: string[];
  entering: string[];
  packets: PacketRun[];
  announce: string;
};
const NO_EVENTS: Events = { recent: [], walking: [], entering: [], packets: [], announce: '' };

/** Compare la scène à la précédente (pendant le rendu, sans effet) et garde ce qui doit s'animer une seule fois. */
function useStageEvents(stage: Stage, key: string, now: number): Events {
  const [seen, setSeen] = useState({ stage, key });
  const [events, setEvents] = useState<Events>(NO_EVENTS);
  if (seen.stage !== stage || seen.key !== key) {
    setSeen({ stage, key });
    if (seen.key === key) {
      const diff = diffStations(seen.stage, stage, now);
      const byId = new Map(stage.characters.map((c) => [c.id, c.card]));
      const lines = [
        ...diff.moves.map((m) => `${byId.get(m.id)?.name ?? m.id} passe ${STATION_LABEL[m.to]}`),
        ...diff.arrivals.map((a) => `${byId.get(a.id)?.name ?? a.id} arrive ${STATION_LABEL[a.station]}`),
      ];
      if (diff.moves.length + diff.arrivals.length + diff.departures.length > 0) {
        setEvents((prev) => ({
          recent: [...prev.recent.filter((r) => now - r.at < 60_000), ...diff.arrivals.map((a) => ({ id: a.id, at: a.at }))],
          walking: [...diff.moves.map((m) => m.id), ...diff.arrivals.map((a) => a.id)],
          entering: diff.arrivals.map((a) => a.id),
          packets: diff.packets.map((p) => ({ key: `${p.id}-${p.reason}-${now}`, id: p.id, packet: p })),
          announce: lines.join('. ') || prev.announce,
        }));
      }
    }
  }
  // Marche et paquets ne durent qu'une fois : on les oublie quand ils ont fini.
  const busy = events.walking.length + events.packets.length > 0;
  useEffect(() => {
    if (!busy) return;
    const id = setTimeout(() => setEvents((e) => ({ ...e, walking: [], entering: [], packets: [] })), WALK_MS + 500);
    return () => clearTimeout(id);
  }, [busy, events.packets, events.walking]);
  return events;
}

// ---------------------------------------------------------------------------
// Déplacements continus : départ et arrivée en douceur, vitesse régulière dans les coins.
// ---------------------------------------------------------------------------

const len = (a: Pt, b: Pt) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y);

/** Fait suivre à (tx, ty) un chemin en équerre, en `ms` au total. */
function runPath(tx: SharedValue<number>, ty: SharedValue<number>, pts: Pt[], ms: number) {
  const segs = pts.slice(1).map((p, i) => ({ p, d: len(pts[i], p) })).filter((g) => g.d > 0);
  const total = segs.reduce((s, g) => s + g.d, 0);
  if (segs.length === 0 || total < 1) return;
  const easing = (i: number) => {
    if (segs.length === 1) return Easing.inOut(Easing.quad);
    if (i === 0) return Easing.in(Easing.quad);
    return i === segs.length - 1 ? Easing.out(Easing.quad) : Easing.linear;
  };
  const step = (g: { d: number }, i: number) => ({ duration: Math.max(16, (ms * g.d) / total), easing: easing(i) });
  tx.value = withSequence(...segs.map((g, i) => withTiming(g.p.x, step(g, i))));
  ty.value = withSequence(...segs.map((g, i) => withTiming(g.p.y, step(g, i))));
}

/** Le personnage marche de son ancienne place à la nouvelle : d'abord de côté, puis en hauteur. */
function Walker({
  target,
  start,
  walking,
  reduced,
  children,
}: {
  target: Pt;
  start: Pt;
  walking: boolean;
  reduced: boolean;
  children: ReactNode;
}) {
  const { styles } = useStage();
  const tx = useSharedValue(start.x);
  const ty = useSharedValue(start.y);
  useEffect(() => {
    cancelAnimation(tx);
    cancelAnimation(ty);
    const here = { x: tx.value, y: ty.value };
    if (!walking || reduced || len(here, target) < 1) {
      tx.value = target.x;
      ty.value = target.y;
      return;
    }
    const ms = Math.min(WALK_MS, Math.max(400, len(here, target) * 3.5));
    runPath(tx, ty, [here, { x: target.x, y: here.y }, target], ms);
  }, [target.x, target.y]); // eslint-disable-line react-hooks/exhaustive-deps
  const style = useAnimatedStyle(() => ({ transform: [{ translateX: tx.value }, { translateY: ty.value }] }));
  return <Animated.View style={[styles.walker, style]}>{children}</Animated.View>;
}

/** Un point lumineux qui suit exactement un lien Master ↔ personnage, une seule fois. */
function Packet({ pts, color, reduced }: { pts: Pt[]; color: string; reduced: boolean }) {
  const { styles } = useStage();
  const tx = useSharedValue(pts[0].x);
  const ty = useSharedValue(pts[0].y);
  const fade = useSharedValue(1);
  useEffect(() => {
    if (reduced) {
      fade.value = 0;
      return;
    }
    runPath(tx, ty, pts, 600);
    fade.value = withDelay(600, withTiming(0, { duration: 120 }));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const style = useAnimatedStyle(() => ({ opacity: fade.value, transform: [{ translateX: tx.value - 4 }, { translateY: ty.value - 4 }] }));
  return <Animated.View aria-hidden style={[styles.packet, { backgroundColor: color }, style]} />;
}

// ---------------------------------------------------------------------------
// Traits droits de 2 px, coins fermés, flèche carrée alignée sur le dernier segment
// ---------------------------------------------------------------------------

function Poly({ pts, color, arrow = false, opacity = 1 }: { pts: Pt[]; color: string; arrow?: boolean; opacity?: number }) {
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
            ? { position: 'absolute', left: Math.min(a.x, p.x) - 1, top: a.y - 1, width: Math.abs(a.x - p.x) + 2, height: 2, borderRadius: 1, backgroundColor: color }
            : { position: 'absolute', left: a.x - 1, top: Math.min(a.y, p.y) - 1, width: 2, height: Math.abs(a.y - p.y) + 2, borderRadius: 1, backgroundColor: color }
        }
      />,
    );
  });
  if (arrow && pts.length > 1) {
    const end = pts[pts.length - 1];
    const prev = pts[pts.length - 2];
    const dx = Math.sign(end.x - prev.x);
    const dy = Math.sign(end.y - prev.y);
    const left = dx !== 0 ? (dx > 0 ? end.x - 5 : end.x - 1) : end.x - 3;
    const top = dy !== 0 ? (dy > 0 ? end.y - 5 : end.y - 1) : end.y - 3;
    out.push(<View key="head" style={{ position: 'absolute', left, top, width: 7, height: 7, borderRadius: 3.5, backgroundColor: color }} />);
  }
  // l'opacité porte sur tout le tracé : les coins ne s'additionnent pas
  return opacity < 1 ? <View style={[StyleSheet.absoluteFill, { opacity }]}>{out}</View> : <>{out}</>;
}

// ---------------------------------------------------------------------------
// Master, bulle, batteries
// ---------------------------------------------------------------------------

function Bubble({ text, idle }: { text: string; idle: boolean }) {
  const { styles } = useStage();
  return (
    <View style={styles.bubbleWrap}>
      <View style={styles.bubble}>
        <ThemedText type="code" style={[styles.bubbleText, idle && { opacity: 0.8 }]} numberOfLines={3}>
          {text}
        </ThemedText>
      </View>
      <View style={styles.tail} />
    </View>
  );
}

const TONE_COLOR = { normal: Accent.success, warning: Accent.warning, danger: Accent.danger } as const;

function Battery({ label, view, working, animate }: { label: string; view: BatteryView; working: boolean; animate: boolean }) {
  const { pal, styles } = useStage();
  const reduced = useReducedMotion();
  const blink = useSharedValue(1);
  const danger = view.tone === 'danger';
  // À 100 %, la batterie clignote une fois puis reste rouge.
  useEffect(() => {
    if (!danger || reduced || !animate) {
      blink.value = 1;
      return;
    }
    blink.value = withSequence(
      withTiming(0.25, { duration: 220, easing: Easing.inOut(Easing.quad) }),
      withTiming(1, { duration: 220, easing: Easing.inOut(Easing.quad) }),
    );
  }, [danger, reduced, animate, blink]);
  const blinkStyle = useAnimatedStyle(() => ({ opacity: blink.value }));

  const lit = view.tone === 'normal' ? (working ? Accent.primary : Accent.success) : TONE_COLOR[view.tone];
  const text =
    view.fivePct === null
      ? `${label} : consommation inconnue`
      : `${label} : ${view.fivePct} % utilisés sur 5 heures${view.weekPct === null ? '' : `, ${view.weekPct} % sur la semaine`}, ${view.resetText}${working ? ', travaille en ce moment' : ''}`;
  return (
    <View accessible aria-label={text} style={styles.batteryWrap}>
      <View style={[styles.nub, { backgroundColor: working ? Accent.primary : pal.line }]} />
      <Animated.View style={[styles.battery, { borderColor: working ? Accent.primary : pal.line, opacity: working ? 1 : 0.9 }, blinkStyle]}>
        <View style={styles.row}>
          <ThemedText type="label" style={{ color: pal.ink }}>
            {label}
          </ThemedText>
          <View style={[styles.led, { backgroundColor: working ? Accent.primary : pal.line }]} />
        </View>
        <View style={styles.segments}>
          {Array.from({ length: 10 }, (_, i) => (
            <View key={i} style={[styles.segment, { backgroundColor: view.segments !== null && i < view.segments ? lit : pal.line }]} />
          ))}
        </View>
        <ThemedText style={[styles.pct, { color: view.fivePct === null ? pal.soft : danger ? pal.danger : pal.ink }]}>
          {view.fivePct === null ? '—' : `${view.fivePct} %`}
          <ThemedText style={styles.small}>{'  5 h'}</ThemedText>
        </ThemedText>
        <View style={styles.week}>
          <View style={[styles.weekFill, { width: `${view.weekPct ?? 0}%` }]} />
        </View>
        <ThemedText style={styles.small}>{view.weekPct === null ? '7 j : inconnu' : `7 j : ${view.weekPct} %`}</ThemedText>
        {view.fivePct !== null && <ThemedText style={styles.small}>{view.resetText}</ThemedText>}
      </Animated.View>
    </View>
  );
}

// ---------------------------------------------------------------------------
// Bureau : écran avec des lignes de code qui défilent
// ---------------------------------------------------------------------------

const CODE_LINES = [22, 14, 26, 10, 18, 24, 12, 20];

/**
 * Vrai quand l'appareil ne suit pas (plus d'une image sur cinq en retard, mesuré 2 s) : le décor s'immobilise, les
 * personnages continuent.
 */
function useStruggling(active: boolean) {
  const [struggling, setStruggling] = useState(false);
  useEffect(() => {
    if (!active) return;
    let frame = 0;
    let start = 0;
    let last = 0;
    let total = 0;
    let late = 0;
    const step = (at: number) => {
      if (!start) start = at;
      else {
        total += 1;
        if (at - last > 33) late += 1;
      }
      last = at;
      if (at - start < 2000) frame = requestAnimationFrame(step);
      else if (late > total / 5) setStruggling(true);
    };
    // La mise en page du premier affichage ne compte pas.
    const wait = setTimeout(() => (frame = requestAnimationFrame(step)), 1500);
    return () => {
      clearTimeout(wait);
      cancelAnimationFrame(frame);
    };
  }, [active]);
  return struggling;
}

function Screen({ working, still, tokens }: { working: boolean; still: boolean; tokens: string | null }) {
  const { pal, styles } = useStage();
  const style = motion(working && !still, (t) => ({ transform: [{ translateY: -64 * t }] }), { period: 2600, stops: [0, 1] });
  return (
    <View aria-hidden style={styles.screenBox}>
      <View style={styles.screenGlass}>
        <Animated.View style={style}>
          {[...CODE_LINES, ...CODE_LINES].map((w, i) => (
            <View key={i} style={{ height: 4, width: w, marginBottom: 4, borderRadius: 2, backgroundColor: i % 3 === 0 ? Accent.primary : pal.soft, opacity: working ? 0.9 : 0.35 }} />
          ))}
        </Animated.View>
      </View>
      <ThemedText style={[styles.small, { color: pal.soft }]}>{tokens ?? ''}</ThemedText>
    </View>
  );
}

// ---------------------------------------------------------------------------
// Géométrie de la ligne de production (repère : la zone, sans bordure ni marge)
// ---------------------------------------------------------------------------

type Station = { ox: number; oy: number; h: number; nx: number; ny: number };
type Geo = {
  wide: boolean;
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

function computeGeo(W: number, T: number, slots: Record<AgentColumnId, number>): Geo {
  const wide = W >= WIDE_MIN;
  const cw = wide ? Math.floor(W / AGENT_COLUMNS.length) : W;
  const nodeX = wide ? 20 : 24;
  const heights = AGENT_COLUMNS.map((c) => HEAD + Math.max(1, slots[c.id]) * SLOT_H + 6);
  const tallest = Math.max(...heights);
  const railY = T + GAP;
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
    W,
    T,
    railY,
    cw,
    rh: wide ? tallest + 20 : along,
    mx: Math.round(W / 2),
    busY: T + BUS,
    titleX: wide ? 32 : 38,
    slotX: wide ? 32 : 36,
    st,
  };
}

/** Où pose le personnage n° `i` de la station (repère de la ligne de production). */
const slotAt = (g: Geo, id: AgentColumnId, i: number): Pt => ({ x: g.st[id].ox + g.slotX, y: g.st[id].oy + HEAD + i * SLOT_H });
/** Le trait Master → bus → nœud → personnage n° `i` de la station, dans le repère de la zone. */
const linkTo = (g: Geo, id: AgentColumnId, i: number): Pt[] => {
  const s = g.st[id];
  const y = g.railY + s.oy + HEAD + i * SLOT_H + TICK_Y;
  return [
    { x: g.mx, y: g.T },
    { x: g.mx, y: g.busY },
    { x: s.nx, y: g.busY },
    { x: s.nx, y },
    { x: s.ox + g.slotX + 6, y },
  ];
};

/** La boucle de correction : À relire → En correction → En cours, collée aux nœuds. */
function loopPaths(g: Geo): Pt[][] {
  const u = g.st.running;
  const r = g.st.review;
  const c = g.st.correction;
  const out = (s: Station, dy: number) => ({ x: s.nx - 6, y: s.ny + dy });
  if (g.wide) {
    const la = g.railY + g.rh - 14;
    const lb = g.railY + g.rh - 8;
    return [
      [out(r, 3), { x: r.ox + 9, y: r.ny + 3 }, { x: r.ox + 9, y: la }, { x: c.ox + 3, y: la }, { x: c.ox + 3, y: c.ny - 3 }, out(c, -3)],
      [out(c, 3), { x: c.ox + 9, y: c.ny + 3 }, { x: c.ox + 9, y: lb }, { x: u.ox + 3, y: lb }, { x: u.ox + 3, y: u.ny - 3 }, out(u, -3)],
    ];
  }
  return [
    [out(r, 3), { x: 9, y: r.ny + 3 }, { x: 9, y: c.ny - 3 }, out(c, -3)],
    [out(c, 3), { x: 3, y: c.ny + 3 }, { x: 3, y: u.ny - 3 }, out(u, -3)],
  ];
}

// ---------------------------------------------------------------------------
// La scène
// ---------------------------------------------------------------------------

export type StageProject = { id: string; name: string; color: string };

export type AgentsStageProps = {
  cards: readonly AgentCard[];
  capacity: Capacity;
  readings: QuotaReading[];
  /** Instant pour les remises à zéro des batteries. */
  quotaNow: number;
  now: number;
  /** Fin estimée de chaque chantier ouvert (calcul local) et minute courante, pour la fiche. */
  estimates?: ReadonlyMap<string, { startAt: number; endAt: number }>;
  clock?: number;
  slots: readonly [BatterySlot, BatterySlot];
  projects: readonly StageProject[];
  /** « Tous les projets » avec plusieurs projets : chaque chantier porte la couleur de son projet. */
  multi: boolean;
  /** Clé du filtre actif : un changement de filtre n'est pas un déplacement. */
  filterKey: string;
  loading: boolean;
  /** Données anciennes (pas en direct) : la scène reste immobile, personne ne paraît au travail pour de bon. */
  stale?: boolean;
  /** Largeur de la fenêtre (indicatif : la scène se met en page d'après sa propre largeur mesurée). */
  wide: boolean;
  historyCount: number | null;
  historyProjectId: string | null;
  onOpen: (id: string) => void;
  /** Pourquoi les chantiers en file attendent : le Master le dit quand rien ne tourne. */
  reasons?: ReadonlyMap<string, WaitInfo>;
};

type ViewEl = ComponentRef<typeof View>;

const LEGEND ='Un trait vermillon : le Master agit. La boucle : les corrections.';

export function AgentsStage(props: AgentsStageProps) {
  const { pal, styles } = useStage();
  const { styles: agentStyles } = useAgentStyles();
  const { cards, capacity, readings, quotaNow, now, slots, projects, multi, filterKey, loading, wide: windowWide, historyCount, historyProjectId, onOpen } = props;
  const reduced = useReducedMotion() ?? false;
  const stale = props.stale ?? false;
  // Rien ne bouge quand l'écran est caché, quand l'appli est en arrière-plan ou quand l'état est ancien.
  const visible = useScreenActive();
  const focused = visible && !stale;
  const struggling = useStruggling(focused && !reduced);
  const stage = useMemo(() => buildStage(cards, capacity), [cards, capacity]);
  const groups = useMemo(() => stationGroups(stage.characters), [stage.characters]);
  const events = useStageEvents(stage, `${filterKey}|${loading}|${stale}`, now);
  const line = masterLine(cards, events.recent, now, props.reasons);
  const info = useMemo(() => new Map(projects.map((p) => [p.id, { name: p.name, color: projectColor(p.color) }])), [projects]);
  // Le mur ne garde que les briques qui tiennent dans sa largeur mesurée (recalculée au redimensionnement).
  const [wallW, setWallW] = useState<number | null>(null);
  const capacityW = wallCapacity(wallW === null ? null : wallW - WALL_LABEL_W, Touch);
  const merges = useMemo(() => fusionWall(cards, now), [cards, now]);
  const wall = useMemo(() => fitWall(merges, capacityW), [merges, capacityW]);

  // Au plus 12 personnages animés à la fois, ceux qui travaillent d'abord ; rien ne bouge hors de l'onglet.
  const animated = useMemo(() => {
    const order = [...stage.characters].sort((a, b) => Number(b.card.working) - Number(a.card.working));
    return new Set(order.slice(0, MAX_ANIMATED).map((c) => c.id));
  }, [stage.characters]);

  // La fiche : au survol sur grand écran, en feuille de bas d'écran (Ouvrir / Fermer) sur téléphone.
  type Pick = { id: string; wall: boolean };
  const [hov, setHov] = useState<Pick | null>(null);
  // Où poser la fiche au survol : repère du Plateau (rootRef), mesuré au moment du survol.
  const rootRef = useRef<ViewEl>(null);
  const wallHeadRef = useRef<ViewEl>(null);
  const [anchor, setAnchor] = useState<FicheAnchor | null>(null);
  const [ficheH, setFicheH] = useState(220);
  const [pin, setPin] = useState<Pick | null>(null);
  const smokerId = useMemo(() => topSmoker(cards), [cards]);
  const monumentId = useMemo(() => wallTopBrick(wall), [wall]);
  const maxTokens = useMemo(() => {
    let m = 0;
    for (const c of stage.characters) m = Math.max(m, c.card.tokens ?? 0);
    for (const r of wall) for (const b of r.bricks) m = Math.max(m, b.tokens ?? 0);
    return m;
  }, [stage.characters, wall]);

  // Deux mesures seulement : la largeur de la zone, la hauteur du haut (plus la largeur du Master pour les batteries).
  const [areaW, setAreaW] = useState<number | null>(null);
  const [topH, setTopH] = useState<number | null>(null);
  const [masterW, setMasterW] = useState(0);
  const [batTop, setBatTop] = useState(0);
  const ready = areaW !== null && topH !== null;

  const slotCount = useMemo(() => {
    const out = {} as Record<AgentColumnId, number>;
    for (const c of AGENT_COLUMNS) out[c.id] = c.id === 'running' ? Math.max(groups.running.length, capacity.maxParallel) : groups[c.id].length;
    return out;
  }, [groups, capacity.maxParallel]);
  const narrow = areaW !== null && areaW < NARROW_MAX;
  const g = ready ? computeGeo(areaW, topH, slotCount) : null;
  const wide = g ? g.wide : windowWide;

  const batteryViews = slots.map((s) => (s.profileId ? batteryView(readings, s.profileId, quotaNow) : batteryView([], 'inconnu', quotaNow)));
  // Une batterie s'allume seulement pour un chantier qui travaille avec le compte du passage en cours.
  const workerSlot = (profileId: string) => slots.findIndex((s) => s.profileId === profileId);
  const lit = slots.map((s) => stage.workers.some((w) => s.profileId !== null && w.profileId === s.profileId));

  // Le Master prend la pose de ce dont parle sa bulle.
  const focus = line.focus ? stage.characters.find((c) => c.id === line.focus)?.card : undefined;
  const masterPose = line.idle ? 'idle' : focus?.state === 'merging' ? 'merging' : focus?.state === 'reported' || focus?.state === 'failed' ? 'review' : 'working';
  const bubbleText = focus?.state === 'failed' && focus.attention ? `${line.text} : ${focus.attention}` : line.text;
  // Le fouet : seulement quand un chantier travaille vraiment. Il claque (et les sous-agents sursautent) seulement
  // dans l'onglet affiché et sans réduction des animations ; sinon il reste levé, immobile.
  const whip = showMasterWhip({ pose: masterPose, running: groups.running.length, workers: stage.workers.length });
  const crack = useWhipCrack(whip && focused && !reduced);

  const hasLoop = groups.review.length + groups.correction.length > 0;
  const showSheet = !wide;
  const pick = showSheet ? pin : hov;
  const pickedCard = pick ? (pick.wall ? wall.flatMap((r) => r.bricks) : stage.characters.map((c) => c.card)).find((c) => c.id === pick.id) : undefined;
  const endOf = (id: string) => {
    const e = props.estimates?.get(id);
    return e && props.clock !== undefined ? formatEstimateAt(e.endAt, props.clock) : null;
  };
  const fiche = pickedCard && pick ? ficheOf(pickedCard, pick.wall, { smoker: !pick.wall && pickedCard.id === smokerId, monument: pick.wall && pickedCard.id === monumentId }, info.get(pickedCard.projectId)?.name, pickedCard.dependsOn ? afterOf(pickedCard.dependsOn, cards) : null, endOf(pickedCard.id)) : null;
  const onHover = (id: string | null, isWall: boolean, el?: ViewEl | null) => {
    setHov(id ? { id, wall: isWall } : null);
    if (!id) {
      setAnchor(null);
      return;
    }
    if (showSheet || !el || !rootRef.current) return;
    const root = rootRef.current;
    root.measureInWindow((rx, ry, rw, rh) => {
      el.measureInWindow((x, y, w, h) => {
        const put = (wallTop: number) => setAnchor({ wall: isWall, x: x - rx, y: y - ry, w, h, rootW: rw, rootH: rh, wallTop });
        if (isWall && wallHeadRef.current) wallHeadRef.current.measureInWindow((_hx, hy) => put(hy - ry));
        else put(y - ry);
      });
    });
  };
  const onPick = (id: string, isWall: boolean) => (showSheet ? setPin({ id, wall: isWall }) : onOpen(id));

  return (
    <View ref={rootRef}>
      <View style={styles.scene}>
        <ThemedText type="label" style={[styles.status, { color: pal.soft }]} aria-label={`Places ${capacity.running} sur ${capacity.maxParallel}, file ${capacity.queued}, ouverts ${capacity.open} sur ${capacity.maxOpen}`}>
          {`Place ${capacity.running}/${capacity.maxParallel} · File ${capacity.queued} · Ouverts ${capacity.open}/${capacity.maxOpen}`}
        </ThemedText>

        <View
          style={styles.area}
          onLayout={(e) => {
            const w = Math.round(e.nativeEvent.layout.width);
            setAreaW((p) => (p === w ? p : w));
          }}>
          {/* Haut : le Master au centre, une batterie Claude de chaque côté */}
          <View
            style={styles.top}
            onLayout={(e) => {
              const h = Math.round(e.nativeEvent.layout.height);
              setTopH((p) => (p === h ? p : h));
            }}>
            <Bubble text={bubbleText} idle={line.idle} />
            {(() => {
              const masterEl = (
                <View
                  style={styles.masterBox}
                  onLayout={(e) => {
                    const w = e.nativeEvent.layout.width;
                    setMasterW((p) => (p === w ? p : w));
                  }}
                  aria-label={line.idle && line.text === 'Rien en cours' ? 'Le Master se repose' : `Le Master : ${bubbleText}${whip ? ', fouette les sous-agents (pour rire)' : ''}`}
                  accessible>
                  <View aria-hidden style={styles.floor} />
                  <PixelAgent master px={5} pose={masterPose} animate={focused} style={agentStyles.master} />
                  {/* Dans sa main droite ; la marge de la boîte (24 de chaque côté) garde le fouet loin des batteries. */}
                  {whip && <MasterWhip frame={crack.frame} ink={pal.ink} left={24 + (MASTER_WHIP_HAND[0] + 5) * 1.25} top={(MASTER_WHIP_HAND[1] + 5) * 1.25} />}
                </View>
              );
              const bat = (i: 0 | 1) => <Battery label={slots[i].label} view={batteryViews[i]} working={lit[i]} animate={focused} />;
              if (narrow) {
                return (
                  <>
                    {masterEl}
                    <View
                      style={styles.batRow}
                      onLayout={(e) => {
                        const y = Math.round(e.nativeEvent.layout.y);
                        setBatTop((p) => (p === y ? p : y));
                      }}>
                      <View style={styles.side}>{bat(0)}</View>
                      <View style={styles.side}>{bat(1)}</View>
                    </View>
                  </>
                );
              }
              return (
                <View style={styles.topRow}>
                  <View style={styles.side}>{bat(0)}</View>
                  {masterEl}
                  <View style={styles.side}>{bat(1)}</View>
                </View>
              );
            })()}
          </View>

          <View style={{ height: GAP }} />

          {/* Milieu : la ligne de production (titres, personnages, bureaux) */}
          <View style={{ height: g ? g.rh : 160, opacity: loading ? 0.5 : 1 }}>
            {g &&
              AGENT_COLUMNS.map((col) => {
                const s = g.st[col.id];
                const members = groups[col.id];
                const n = members.length;
                const titleW = (g.wide ? g.cw : g.W) - g.titleX - 4;
                return (
                  <View key={col.id} style={StyleSheet.absoluteFill} pointerEvents="box-none">
                    <View aria-hidden style={[styles.panel, { left: s.ox + 1, top: s.oy - 4, width: (g.wide ? g.cw : g.W) - 3, height: s.h - 2 }]} />
                    <ThemedText style={[styles.stationTitle, { left: s.ox + g.titleX, top: s.oy, width: titleW, color: n > 0 ? pal.ink : pal.soft }]} numberOfLines={1}>
                      {col.label}
                    </ThemedText>
                    <ThemedText style={[styles.small, styles.stationCount, { left: s.ox + g.titleX, top: s.oy + 16, width: titleW }]} numberOfLines={1}>
                      {n === 0 ? 'vide' : n === 1 ? '1 chantier' : `${n} chantiers`}
                    </ThemedText>
                    {n === 0 && col.id !== 'running' && !loading && (
                      <View aria-hidden style={[styles.emptySlot, { left: s.ox + g.slotX + 14, top: s.oy + HEAD + 8 }]} />
                    )}
                    {(col.id === 'running' || col.id === 'correction') &&
                      Array.from({ length: slotCount[col.id] }, (_, i) => {
                        const p = slotAt(g, col.id, i);
                        const ch = members[i];
                        return (
                          <View key={`desk${i}`} style={{ position: 'absolute', left: p.x + SCREEN_X, top: p.y + 6 }}>
                            <Screen working={focused && !reduced && !!ch?.card.working && animated.has(ch.id)} still={struggling} tokens={ch ? tokensOf(ch.card) : null} />
                          </View>
                        );
                      })}
                    {members.map((ch, i) => {
                      const slot = slotAt(g, col.id, i);
                      const entering = events.entering.includes(ch.id);
                      const walking = events.walking.includes(ch.id);
                      const origin = entering ? { x: g.mx - SLOT_W / 2, y: -GAP - 20 } : slot;
                      return (
                        <Walker key={ch.id} target={slot} start={origin} walking={walking} reduced={reduced}>
                          <CharacterButton
                            ch={ch}
                            walking={walking && !reduced}
                            animate={focused && animated.has(ch.id)}
                            startle={ch.card.working ? crack.count : 0}
                            band={multi ? (info.get(ch.card.projectId)?.color ?? null) : null}
                            onPick={onPick}
                            onHover={onHover}
                            maxTokens={maxTokens}
                            smoker={ch.id === smokerId}
                          />
                        </Walker>
                      );
                    })}
                  </View>
                );
              })}
          </View>

          {/* Calque des liens, du câble et des paquets, dans le même repère que la zone */}
          {g && (
            <View style={StyleSheet.absoluteFill} pointerEvents="none" aria-hidden>
              <Poly pts={[{ x: g.mx, y: narrow ? batTop : g.T }, { x: g.mx, y: g.busY }]} color={pal.line} />
              <Poly
                pts={g.wide ? [{ x: g.st.queued.nx, y: g.busY }, { x: g.st.merging.nx, y: g.busY }] : [{ x: g.mx, y: g.busY }, { x: g.st.queued.nx, y: g.busY }]}
                color={pal.line}
              />
              {g.wide ? (
                AGENT_COLUMNS.map((c) => {
                  const s = g.st[c.id];
                  const last = groups[c.id].length > 0 ? g.railY + s.oy + HEAD + (groups[c.id].length - 1) * SLOT_H + TICK_Y : s.ny;
                  return <Poly key={c.id} pts={[{ x: s.nx, y: g.busY }, { x: s.nx, y: s.ny }, { x: s.nx, y: last }]} color={pal.line} />;
                })
              ) : (
                <Poly
                  pts={[
                    { x: g.st.queued.nx, y: g.busY },
                    { x: g.st.queued.nx, y: Math.max(g.st.merging.ny, ...AGENT_COLUMNS.map((c) => (groups[c.id].length > 0 ? g.railY + g.st[c.id].oy + HEAD + (groups[c.id].length - 1) * SLOT_H + TICK_Y : 0))) },
                  ]}
                  color={pal.line}
                />
              )}
              {AGENT_COLUMNS.flatMap((c) =>
                groups[c.id].map((ch, i) => {
                  const p = linkTo(g, c.id, i);
                  return <Poly key={`tick${ch.id}`} pts={p.slice(-2)} color={pal.line} />;
                }),
              )}

              {/* Boucle de correction : discrète au repos, allumée seulement s'il y a un chantier à relire ou à corriger */}
              {loopPaths(g).map((p, i) => (
                <Poly key={`loop${i}`} pts={p} color={hasLoop ? Accent.primary : pal.line} opacity={hasLoop ? 0.55 : 1} arrow />
              ))}

              {/* Liens allumés : seulement pendant un vrai événement (lancement, rapport, correction, fusion) */}
              {events.packets.map((run) => {
                const ch = stage.characters.find((c) => c.id === run.id);
                if (!ch) return null;
                const i = groups[ch.station].findIndex((c) => c.id === ch.id);
                return i < 0 ? null : <Poly key={`lit${run.key}`} pts={linkTo(g, ch.station, i)} color={Accent.primary} />;
              })}

              {/* Les nœuds, par-dessus les traits */}
              {AGENT_COLUMNS.map((c) => {
                const s = g.st[c.id];
                const hot = groups[c.id].some((x) => x.card.working);
                const n = groups[c.id].length;
                return <View key={`node${c.id}`} style={[styles.node, { left: s.nx - 6, top: s.ny - 6, backgroundColor: hot ? Accent.primary : n > 0 ? pal.ink : pal.line }]} />;
              })}

              {/* Câble : du compte qui travaille (passage en cours) jusqu'au bureau de la station réelle */}
              {(() => {
                const sideW = narrow ? (g.W - Spacing.three) / 2 : Math.max(0, (g.W - masterW - Spacing.two * 2) / 2);
                const perStation: Partial<Record<AgentColumnId, number>> = {};
                return stage.workers.map((w, k) => {
                  const slot = workerSlot(w.profileId);
                  const idx = groups[w.station].findIndex((c) => c.id === w.id);
                  if (slot < 0 || idx < 0) return null;
                  const nth = perStation[w.station] ?? 0;
                  perStation[w.station] = nth + 1;
                  const s = g.st[w.station];
                  const bx = Math.round(slot === 0 ? sideW / 2 : g.W - sideW / 2);
                  const cy = g.T + 4 + 4 * k;
                  const xr = s.ox + (g.wide ? g.cw : g.W) - 5 - 8 * nth;
                  const deskY = g.railY + s.oy + HEAD + idx * SLOT_H + SCREEN_MID;
                  const end = s.ox + g.slotX + SCREEN_X + SCREEN_W + 2;
                  return (
                    <Poly
                      key={`cable${w.id}`}
                      color={Accent.primary}
                      opacity={0.55}
                      arrow
                      pts={[{ x: bx, y: g.T }, { x: bx, y: cy }, { x: xr, y: cy }, { x: xr, y: deskY }, { x: end, y: deskY }]}
                    />
                  );
                });
              })()}

              {events.packets.map((run) => {
                const ch = stage.characters.find((c) => c.id === run.id);
                if (!ch) return null;
                const i = groups[ch.station].findIndex((c) => c.id === ch.id);
                if (i < 0) return null;
                const p = linkTo(g, ch.station, i);
                return (
                  <Packet
                    key={run.key}
                    pts={run.packet.direction === 'to-master' ? [...p].reverse() : p}
                    color={run.packet.color === 'vermillon' ? Accent.primary : pal.ink}
                    reduced={reduced}
                  />
                );
              })}
            </View>
          )}
        </View>

        {!loading && stage.characters.length === 0 && (
          <ThemedText type="small" style={[styles.note, { color: pal.soft }]}>
            Aucun chantier en cours : le Master se repose.
          </ThemedText>
        )}

        <ThemedText type="code" style={[styles.infoLine, { color: pal.soft }]} numberOfLines={3}>
          {LEGEND}
        </ThemedText>

        {/* Bas : le mur des fusions (7 derniers jours, une rangée par projet) */}
        <View ref={wallHeadRef} style={styles.wallHead}>
          <ThemedText type="label" style={{ color: pal.ink }}>
            Mur des fusions · 7 jours
          </ThemedText>
          <ThemedText type="code" style={{ color: pal.soft }} numberOfLines={3}>
            {wall.length === 0 ? 'Aucune fusion sur les 7 derniers jours' : wide ? 'Survole une brique pour la lire, clique pour ouvrir' : 'Touche une brique pour lire sa fiche'}
          </ThemedText>
        </View>
        <Wall rows={wall} info={info} onPick={onPick} onHover={onHover} maxTokens={maxTokens} monumentId={monumentId} measured={wallW !== null} onWidth={setWallW} />
      </View>

      <HistoryLink count={historyCount} projectId={historyProjectId} />

      {/* Annonces pour les lecteurs d'écran : un chantier change de station */}
      <View accessibilityLiveRegion="polite" aria-live="polite" style={styles.live}>
        <ThemedText type="small">{events.announce}</ThemedText>
      </View>

      {/* La fiche, rendue en dernier : opaque, au-dessus de tout, jamais coupée */}
      {fiche && (showSheet || anchor) && (
        <FicheView
          fiche={fiche}
          sheet={showSheet}
          place={showSheet || !anchor ? null : ficheSpot(anchor, ficheH)}
          onHeight={setFicheH}
          onOpen={() => {
            setPin(null);
            onOpen(fiche.id);
          }}
          onClose={() => setPin(null)}
        />
      )}
    </View>
  );
}

// ---------------------------------------------------------------------------
// Jauge de tokens : 1 à 5 crans pixel, échelle logarithmique ; sans mesure, un tiret
// ---------------------------------------------------------------------------

function Gauge({ tokens, max, small = false, color = Accent.primary }: { tokens: number | null; max: number; small?: boolean; color?: string }) {
  const { pal, styles } = useStage();
  const tier = tokenTier(tokens, max);
  const w = small ? 4 : 6;
  const h = small ? 3 : 8;
  return (
    <View aria-hidden style={[styles.gauge, !small && styles.gaugeWide]}>
      {tier === 0 ? (
        <ThemedText style={[styles.small, { color: pal.soft }]}>—</ThemedText>
      ) : (
        <>
          <View style={styles.crans}>
            {Array.from({ length: 5 }, (_, i) => (
              <View key={i} style={{ width: w, height: i < tier ? h : Math.max(2, h - 4), borderRadius: w / 2, backgroundColor: i < tier ? color : pal.line }} />
            ))}
          </View>
          {!small && <ThemedText style={[styles.small, { color: pal.soft }]}>{formatTokens(tokens ?? 0)}</ThemedText>}
        </>
      )}
    </View>
  );
}

// ---------------------------------------------------------------------------
// Un personnage
// ---------------------------------------------------------------------------

function CharacterButton({
  ch,
  walking,
  animate,
  startle,
  band,
  onPick,
  onHover,
  maxTokens,
  smoker,
}: {
  ch: StageCharacter;
  walking: boolean;
  animate: boolean;
  /** Compteur de claquements du fouet (0 : jamais, ou personnage qui ne travaille pas) : chaque hausse = un sursaut. */
  startle: number;
  band: string | null;
  onPick: (id: string, wall: boolean) => void;
  onHover: (id: string | null, wall: boolean, el?: ViewEl | null) => void;
  maxTokens: number;
  smoker: boolean;
}) {
  const { styles } = useStage();
  const ref = useRef<ViewEl>(null);
  const badge = badgeOf(ch.card);
  const { styles: agentStyles } = useAgentStyles();
  const failed = ch.card.state === 'failed';
  // Sursaut au claquement : un petit bond, puis retour en douceur.
  const jolt = useSharedValue(0);
  useEffect(() => {
    if (startle === 0 || !animate) return;
    jolt.value = withSequence(withTiming(-6, { duration: 90, easing: Easing.out(Easing.quad) }), withTiming(0, { duration: 220, easing: Easing.inOut(Easing.quad) }));
  }, [startle]); // eslint-disable-line react-hooks/exhaustive-deps
  const joltStyle = useAnimatedStyle(() => ({ transform: [{ translateY: jolt.value }] }));
  const label = `${ch.card.name}, ${ch.card.stateLabel}${failed && ch.card.attention ? ` : ${ch.card.attention}` : ''}, ${who(ch.card)}, ${ch.card.elapsedText}${smoker ? ', le plus gourmand du moment' : ''}. Ouvrir la fiche`;
  return (
    <Pressable
      ref={ref}
      role="button"
      aria-label={label}
      onPress={() => onPick(ch.id, false)}
      onHoverIn={() => onHover(ch.id, false, ref.current)}
      onHoverOut={() => onHover(null, false)}
      onFocus={() => onHover(ch.id, false, ref.current)}
      onBlur={() => onHover(null, false)}
      style={styles.character}>
      <Animated.View style={joltStyle}>
        <PixelAgent pose={walking ? 'walk' : ch.pose} digit={badge.digit} letter={badge.letter} band={band} animate={animate} live={ch.card.working} style={styleForLetter(agentStyles, badge.letter)} smoking={smoker && !walking} />
      </Animated.View>
      <ThemedText style={[styles.small, styles.nameText]} numberOfLines={2}>
        {ch.rank ? `n° ${ch.rank} · ` : ''}
        {ch.card.name}
      </ThemedText>
      <Gauge tokens={ch.card.tokens} max={maxTokens} />
    </Pressable>
  );
}

// ---------------------------------------------------------------------------
// La fiche : fond opaque, texte contrasté, une ligne par information
// ---------------------------------------------------------------------------

/** Rectangle de l'élément survolé et taille du Plateau, dans le repère du Plateau. `wallTop` : haut du titre du mur (brique) ou de l'élément. */
type FicheAnchor = { wall: boolean; x: number; y: number; w: number; h: number; rootW: number; rootH: number; wallTop: number };
type FichePlace = { left: number; width: number; top?: number; bottom?: number };

const FICHE_W = 340;
const FICHE_MARGIN = 8;

/**
 * Où poser la fiche au survol, toujours dans le cadre du Plateau et jamais sur l'élément survolé :
 * brique du mur → au-dessus du titre du mur, alignée sur la brique ; personnage → à côté, du côté où il y a de la place.
 */
function ficheSpot(a: FicheAnchor, h: number): FichePlace {
  const width = Math.min(FICHE_W, Math.max(0, a.rootW - FICHE_MARGIN * 2));
  const clampX = (x: number) => Math.max(FICHE_MARGIN, Math.min(x, a.rootW - width - FICHE_MARGIN));
  if (a.wall) return { left: clampX(a.x), width, bottom: a.rootH - a.wallTop + 6 };
  const right = a.x + a.w + FICHE_MARGIN;
  const left = right + width <= a.rootW - FICHE_MARGIN ? right : a.x - FICHE_MARGIN - width;
  return { left: clampX(left), width, top: Math.max(FICHE_MARGIN, Math.min(a.y, a.rootH - h - FICHE_MARGIN)) };
}

function FicheView({
  fiche,
  sheet,
  place,
  onHeight,
  onOpen,
  onClose,
}: {
  fiche: Fiche;
  sheet: boolean;
  place: FichePlace | null;
  onHeight: (h: number) => void;
  onOpen: () => void;
  onClose: () => void;
}) {
  const { pal, styles } = useStage();
  return (
    <View
      accessible
      aria-label={fiche.label}
      pointerEvents={sheet ? 'auto' : 'none'}
      onLayout={(e) => onHeight(Math.round(e.nativeEvent.layout.height))}
      style={[styles.fiche, sheet ? styles.ficheSheet : styles.ficheFloat, !sheet && place && place, { zIndex: 50, elevation: 24 }]}>
      <ThemedText style={styles.ficheTitle}>{fiche.title}</ThemedText>
      {fiche.badges.map((b) => (
        <ThemedText key={b} style={styles.ficheBadge}>
          {b}
        </ThemedText>
      ))}
      {fiche.facts.map(([k, v]) => (
        <View key={k} style={styles.factRow}>
          <ThemedText style={styles.factLabel}>{k}</ThemedText>
          <ThemedText style={styles.factValue}>{v}</ThemedText>
        </View>
      ))}
      {sheet && (
        <View style={styles.ficheButtons}>
          <Pressable role="button" aria-label="Ouvrir le chantier" onPress={onOpen} style={[styles.btn, { backgroundColor: Accent.primary }]}>
            <ThemedText style={[styles.btnText, { color: '#16140F' }]}>Ouvrir</ThemedText>
          </Pressable>
          <Pressable role="button" aria-label="Fermer la fiche" onPress={onClose} style={[styles.btn, { borderWidth: 2, borderColor: pal.soft }]}>
            <ThemedText style={[styles.btnText, { color: pal.ink }]}>Fermer</ThemedText>
          </Pressable>
        </View>
      )}
    </View>
  );
}

// ---------------------------------------------------------------------------
// Le mur des fusions : une rangée par projet, sans défilement (le reste est dans l'Historique)
// ---------------------------------------------------------------------------

/** Largeur de la colonne des noms de projet, à gauche des briques. */
const WALL_LABEL_W = 96;

/** Nom de rangée : entier s'il tient en 10 caractères, sinon le premier mot, sinon 9 caractères et « … ». */
const projectShort = (name: string) => {
  const full = name.trim();
  if (full.length <= 10) return full;
  const first = full.split(/\s+/)[0] ?? full;
  return first.length >= 3 && first.length <= 10 ? first : `${full.slice(0, 9)}…`;
};

function Wall({
  rows,
  info,
  onPick,
  onHover,
  maxTokens,
  monumentId,
  measured,
  onWidth,
}: {
  rows: FittedWallRow[];
  info: Map<string, { name: string; color: string }>;
  onPick: (id: string, wall: boolean) => void;
  onHover: (id: string | null, wall: boolean, el?: ViewEl | null) => void;
  maxTokens: number;
  monumentId: string | null;
  /** Tant que la largeur n'est pas mesurée, on n'annonce aucune brique « en trop ». */
  measured: boolean;
  onWidth: (width: number) => void;
}) {
  const { pal, styles } = useStage();
  const router = useRouter();
  return (
    <View onLayout={(e) => onWidth(e.nativeEvent.layout.width)}>
      {rows.length === 0 ? (
        <View style={styles.wallEmpty} aria-hidden>
          {Array.from({ length: 4 }, (_, i) => (
            <View key={i} style={styles.brickEmpty} />
          ))}
        </View>
      ) : (
        rows.map((row) => {
          const p = info.get(row.projectId);
          const name = p?.name ?? 'Projet';
          return (
            <View key={row.projectId}>
              <View style={styles.wallLine}>
                <View style={styles.wallLabel}>
                  <View style={[styles.chip, { backgroundColor: p?.color ?? pal.soft }]} />
                  <ThemedText style={[styles.small, { color: pal.ink, flex: 1 }]} numberOfLines={1}>
                    {projectShort(name)}
                  </ThemedText>
                </View>
                <View style={styles.wallRow}>
                  {row.bricks.map((c) => (
                    <Brick key={c.id} card={c} color={p?.color ?? pal.soft} gold={c.id === monumentId} maxTokens={maxTokens} onPick={onPick} onHover={onHover} />
                  ))}
                </View>
              </View>
              {measured && row.hidden > 0 && (
                <Pressable
                  role="link"
                  aria-label={`+ ${row.hidden} dans l’Historique : fusions de ${name} qui ne tiennent pas sur le mur`}
                  onPress={() => router.push(`/projets/historique?projet=${row.projectId}`)}
                  style={styles.wallMore}>
                  <ThemedText style={[styles.small, { color: pal.soft }]}>+ {row.hidden} dans l’Historique →</ThemedText>
                </Pressable>
              )}
            </View>
          );
        })
      )}
    </View>
  );
}

function Brick({
  card,
  color,
  gold,
  maxTokens,
  onPick,
  onHover,
}: {
  card: AgentCard;
  color: string;
  gold: boolean;
  maxTokens: number;
  onPick: (id: string, wall: boolean) => void;
  onHover: (id: string | null, wall: boolean, el?: ViewEl | null) => void;
}) {
  const { pal, styles } = useStage();
  const ref = useRef<ViewEl>(null);
  const label = `${card.name}, fusionné le ${dateOf(card)}, ${who(card)}, ${card.elapsedText}${gold ? ', le monument de la semaine' : ''}. Ouvrir la fiche`;
  return (
    <Pressable
      ref={ref}
      role="button"
      aria-label={label}
      onPress={() => onPick(card.id, true)}
      onHoverIn={() => onHover(card.id, true, ref.current)}
      onHoverOut={() => onHover(null, true)}
      onFocus={() => onHover(card.id, true, ref.current)}
      onBlur={() => onHover(null, true)}
      style={styles.brickTouch}>
      <View aria-hidden style={[styles.brick, { backgroundColor: gold ? GOLD : color }]}>
        <View style={[styles.brickTop, gold && { backgroundColor: GOLD_HI }]} />
        <View style={styles.brickBottom} />
        {gold && (
          <View style={styles.crown}>
            {[0, 6, 12].map((x) => (
              <View key={x} style={{ position: 'absolute', left: x, top: 0, width: 4, height: 4, backgroundColor: GOLD_HI }} />
            ))}
            <View style={{ position: 'absolute', left: 0, top: 4, width: 16, height: 4, backgroundColor: GOLD_HI }} />
          </View>
        )}
      </View>
      <View style={styles.brickGauge}>
        <Gauge tokens={card.tokens} max={maxTokens} small color={gold ? GOLD : pal.soft} />
      </View>
    </Pressable>
  );
}

function makeStyles(p: StagePalette) {
  return StyleSheet.create({
  scene: { backgroundColor: p.bg, borderWidth: 1, borderColor: p.line, borderRadius: 18, padding: Spacing.three, gap: Spacing.two, overflow: 'hidden' },
  area: { position: 'relative' },
  status: { letterSpacing: 1, alignSelf: 'flex-start', backgroundColor: p.el, borderWidth: 1, borderColor: p.panelEdge, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 4, overflow: 'hidden' },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: Spacing.one },
  top: { alignItems: 'center', gap: 0 },
  topRow: { flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'center', gap: Spacing.two, width: '100%' },
  side: { flex: 1, alignItems: 'center', minWidth: 0 },
  masterBox: { alignItems: 'center', paddingHorizontal: 24, paddingBottom: 2 },
  bubbleWrap: { alignItems: 'center', marginBottom: 6, maxWidth: '100%' },
  bubble: { backgroundColor: p.bubble, borderRadius: 16, paddingHorizontal: Spacing.three, paddingVertical: Spacing.two, maxWidth: 300 },
  bubbleText: { color: p.bubbleText, textAlign: 'center' },
  tail: { width: 10, height: 10, marginTop: -6, borderRadius: 2, backgroundColor: p.bubble, transform: [{ rotate: '45deg' }] },
  batteryWrap: { alignItems: 'center', width: '100%', maxWidth: 190 },
  nub: { width: 28, height: 5, borderTopLeftRadius: 4, borderTopRightRadius: 4 },
  battery: { width: '100%', backgroundColor: p.el, borderWidth: 2, borderRadius: 12, padding: Spacing.two, gap: 4 },
  led: { width: 8, height: 8, borderRadius: 4 },
  segments: { flexDirection: 'row', gap: 2, height: 14 },
  segment: { flex: 1, borderRadius: 3 },
  pct: { fontFamily: Fonts.monoBold, fontSize: 18, lineHeight: 22 },
  small: { fontFamily: Fonts.mono, fontSize: 11, lineHeight: 14, color: p.soft },
  centerText: { textAlign: 'center' },
  week: { height: 4, borderRadius: 2, backgroundColor: p.line, overflow: 'hidden' },
  weekFill: { height: 4, borderRadius: 2, backgroundColor: p.soft },
  stationTitle: { position: 'absolute', fontFamily: Fonts.monoBold, fontSize: 11, lineHeight: 16, letterSpacing: 0 },
  stationCount: { position: 'absolute' },
  node: { position: 'absolute', width: 12, height: 12, borderRadius: 6, borderWidth: 2, borderColor: p.el },
  walker: { position: 'absolute', left: 0, top: 0 },
  character: { width: SLOT_W, height: SLOT_H, alignItems: 'center', minHeight: Touch },
  // Plus large que sa place, mais pas assez pour atteindre le rail à sa gauche.
  nameText: { width: SLOT_W + 16, maxWidth: SLOT_W + 16, flexShrink: 0, textAlign: 'center', color: p.ink, marginTop: 2 },
  gauge: { height: 12, marginTop: 2, flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'center', gap: Spacing.one },
  gaugeWide: { width: 108, maxWidth: 108, flexShrink: 0, justifyContent: 'center' },
  crans: { flexDirection: 'row', alignItems: 'flex-end', gap: 2 },
  batRow: { flexDirection: 'row', width: '100%', gap: Spacing.three, marginTop: Spacing.two },
  fiche: { backgroundColor: p.fiche, borderWidth: 2, borderColor: Accent.primary, borderRadius: 14, padding: Spacing.three, gap: Spacing.one },
  ficheFloat: { position: 'absolute', width: FICHE_W },
  ficheSheet: { position: (Platform.OS === 'web' ? 'fixed' : 'absolute') as 'absolute', left: 0, right: 0, bottom: 0, borderLeftWidth: 0, borderRightWidth: 0, borderBottomWidth: 0, paddingBottom: Spacing.four },
  ficheTitle: { fontFamily: Fonts.monoBold, fontSize: 14, lineHeight: 20, color: p.ink, marginBottom: Spacing.one },
  ficheBadge: { fontFamily: Fonts.monoBold, fontSize: 12, lineHeight: 16, color: p.goldText },
  factRow: { flexDirection: 'row', gap: Spacing.two, alignItems: 'flex-start' },
  factLabel: { fontFamily: Fonts.mono, fontSize: 12, lineHeight: 18, color: p.soft, width: 112 },
  factValue: { fontFamily: Fonts.mono, fontSize: 12, lineHeight: 18, color: p.ink, flex: 1 },
  ficheButtons: { flexDirection: 'row', gap: Spacing.two, marginTop: Spacing.two },
  btn: { flex: 1, minHeight: Touch, alignItems: 'center', justifyContent: 'center', borderRadius: 10 },
  btnText: { fontFamily: Fonts.monoBold, fontSize: 14 },
  crown: { position: 'absolute', left: 10, top: -8, width: 16, height: 8 },
  brickGauge: { position: 'absolute', bottom: 3, left: 0, right: 0, alignItems: 'center' },
  packet: { position: 'absolute', left: 0, top: 0, width: 8, height: 8, borderRadius: 4, borderWidth: 1.5, borderColor: p.bg },
  screenBox: { width: SCREEN_W, gap: 2 },
  screenGlass: { width: SCREEN_W, height: 32, backgroundColor: p.glass, borderWidth: 2, borderColor: p.line, borderRadius: 7, padding: 3, overflow: 'hidden' },
  emptySlot: { position: 'absolute', width: 48, height: 48, borderRadius: 24, borderWidth: 1.5, borderStyle: 'dashed', borderColor: p.soft, opacity: 0.45 },
  panel: { position: 'absolute', backgroundColor: p.el, borderRadius: 14, borderWidth: 1, borderBottomWidth: 3, borderColor: p.panelEdge },
  note: { textAlign: 'center', alignSelf: 'center', backgroundColor: p.el, borderColor: p.panelEdge, borderWidth: 1, borderRadius: 14, paddingHorizontal: Spacing.three, paddingVertical: Spacing.two, overflow: 'hidden' },
  floor: { position: 'absolute', bottom: -4, width: 124, height: 30, borderRadius: 62, backgroundColor: p.grid },
  infoLine: { minHeight: 32 },
  wallHead: { gap: 2, minHeight: 38, borderTopWidth: 1, borderTopColor: p.panelEdge, paddingTop: Spacing.two },
  wallLine: { flexDirection: 'row' },
  wallLabel: { width: WALL_LABEL_W, height: Touch, flexDirection: 'row', alignItems: 'center', gap: Spacing.one, paddingRight: Spacing.one },
  chip: { width: 10, height: 10, borderRadius: 5, borderWidth: p.brickBorderWidth, borderColor: p.brickBorder },
  // Si la largeur rétrécit, la brique en trop passe à la ligne, cachée, jusqu'à la nouvelle mesure : jamais coupée.
  wallRow: { flex: 1, minWidth: 0, flexDirection: 'row', flexWrap: 'wrap', height: Touch, overflow: 'hidden' },
  wallMore: { ...Tap, alignSelf: 'flex-start', maxWidth: '100%', marginLeft: WALL_LABEL_W },
  brickTouch: { width: Touch, height: Touch, justifyContent: 'center', alignItems: 'center', paddingBottom: 4 },
  brick: { width: 36, height: 22, borderRadius: 7, borderWidth: p.brickBorderWidth, borderColor: p.brickBorder },
  brickTop: { position: 'absolute', left: 5, right: 5, top: 2, height: 3, borderRadius: 2, backgroundColor: 'rgba(255,255,255,0.4)' },
  brickBottom: { position: 'absolute', left: 0, right: 0, bottom: 0, height: 4, borderBottomLeftRadius: 6, borderBottomRightRadius: 6, backgroundColor: 'rgba(0,0,0,0.25)' },
  wallEmpty: { flexDirection: 'row', height: Touch, alignItems: 'center', gap: Spacing.two },
  brickEmpty: { width: 36, height: 22, borderRadius: 7, borderWidth: 1, borderColor: p.line, borderStyle: 'dashed' },
  live: { position: 'absolute', width: 1, height: 1, overflow: 'hidden', opacity: 0, pointerEvents: 'none' },
  });
}

const STAGE_STYLES = {
  light: makeStyles(STAGE_PALETTES.light),
  dark: makeStyles(STAGE_PALETTES.dark),
};

/** Palette et styles de la scène, selon le thème résolu (Automatique, Clair ou Sombre). */
function useStage() {
  const scheme = useColorScheme();
  return { pal: STAGE_PALETTES[scheme], styles: STAGE_STYLES[scheme] };
}
