// « Le Plateau » : la scène pixel art de l'écran Agents. Le Master et ses deux batteries en haut, la ligne de production
// au milieu (6 stations, un personnage par chantier actif), le mur des fusions en bas. Tout est en View : ni canvas,
// ni SVG. Les données viennent de @ia-master/core (buildStage, diffStations, masterLine, batteryView).
import {
  AGENT_COLUMNS,
  badgeOf,
  batteryView,
  buildStage,
  diffStations,
  formatTokens,
  masterLine,
  stationGroups,
  type AgentCard,
  type AgentColumnId,
  type BatterySlot,
  type BatteryView,
  type Capacity,
  type QuotaReading,
  type Stage,
  type StageBrick,
  type StageCharacter,
  type StagePacket,
} from '@ia-master/core';
import { useIsFocused } from 'expo-router';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Pressable, ScrollView, StyleSheet, View, type LayoutChangeEvent } from 'react-native';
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

import { GridBackdrop } from '@/components/agents-parts';
import { HistoryLink } from '@/components/history-link';
import { PixelAgent } from '@/components/pixel-agent';
import { ThemedText } from '@/components/themed-text';
import { Accent, Fonts, projectColor, Spacing, Touch } from '@/constants/theme';

// ---------------------------------------------------------------------------
// Couleurs et mesures : la scène reste sombre, même en thème clair.
// ---------------------------------------------------------------------------

const BG = '#16140F';
const EL = '#211E18';
const LINE = '#3A342A';
const INK = '#F2ECE0';
const SOFT = '#A39A8A';
const GRAY = '#6B6457';

const SPR = 64; // personnage 16 × 16 à 4 px
const SLOT_H = SPR + 20;
const SLOT_W = 76;
const DESK_W = 120;
const MAX_ANIMATED = 12;
const WALK_MS = 700;

type Pt = { x: number; y: number };
type Rect = { x: number; y: number; w: number; h: number };
const NO_RECT: Rect = { x: 0, y: 0, w: 0, h: 0 };
const rectOf =(e: LayoutChangeEvent): Rect => {
  const { x, y, width, height } = e.nativeEvent.layout;
  return { x, y, w: width, h: height };
};
const same = (a: Rect | undefined, b: Rect) => !!a && a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;

const STATION_LABEL = Object.fromEntries(AGENT_COLUMNS.map((c) => [c.id, c.label])) as Record<AgentColumnId, string>;
const who = (c: Pick<AgentCard, 'account' | 'model'>) => [c.account, c.model].filter(Boolean).join(' · ') || 'compte inconnu';
const tokensOf = (c: AgentCard) => (c.tokens === null ? '—' : formatTokens(c.tokens));
const detailOf = (c: AgentCard) =>
  `${c.elapsedText} · ${tokensOf(c)} tokens · ${who(c)} · tentative n° ${Math.max(1, c.attempt)}`;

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
        ...diff.moves.map((m) => `${byId.get(m.id)?.shortId ?? m.id} passe ${STATION_LABEL[m.to]}`),
        ...diff.arrivals.map((a) => `${byId.get(a.id)?.shortId ?? a.id} arrive ${STATION_LABEL[a.station]}`),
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
// Mouvement pas à pas : jamais d'interpolation molle sur un sprite (Easing.steps, pas de 4 px).
// ---------------------------------------------------------------------------

const len = (a: Pt, b: Pt) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y);

/** Fait suivre à (tx, ty) un chemin en équerre, par pas de 4 px, en `ms` au total. */
function runPath(tx: SharedValue<number>, ty: SharedValue<number>, pts: Pt[], ms: number) {
  const segs = pts.slice(1).map((p, i) => ({ p, d: len(pts[i], p) }));
  const total = segs.reduce((s, g) => s + g.d, 0);
  if (segs.length === 0 || total < 1) return;
  const step = (g: { d: number }) => ({ duration: Math.max(16, (ms * g.d) / total), easing: Easing.steps(Math.max(1, Math.round(g.d / 4))) });
  tx.value = withSequence(...segs.map((g) => withTiming(g.p.x, step(g))));
  ty.value = withSequence(...segs.map((g) => withTiming(g.p.y, step(g))));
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

/** Un paquet de 4 px qui suit un lien Master ↔ chantier, une seule fois. */
function Packet({ pts, color, reduced }: { pts: Pt[]; color: string; reduced: boolean }) {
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
  const style = useAnimatedStyle(() => ({ opacity: fade.value, transform: [{ translateX: tx.value - 2 }, { translateY: ty.value - 2 }] }));
  return <Animated.View aria-hidden style={[styles.packet, { backgroundColor: color }, style]} />;
}

// ---------------------------------------------------------------------------
// Traits droits en équerre
// ---------------------------------------------------------------------------

function Poly({ pts, color, w = 2, arrow = false }: { pts: Pt[]; color: string; w?: number; arrow?: boolean }) {
  const out: ReactNode[] = [];
  pts.slice(1).forEach((p, i) => {
    const a = pts[i];
    const x = Math.min(a.x, p.x) - (a.y === p.y ? 0 : w / 2);
    const y = Math.min(a.y, p.y) - (a.x === p.x ? 0 : w / 2);
    out.push(
      <View
        key={i}
        style={{ position: 'absolute', left: x, top: y, width: Math.abs(a.x - p.x) + (a.x === p.x ? w : 0), height: Math.abs(a.y - p.y) + (a.y === p.y ? w : 0), backgroundColor: color }}
      />,
    );
  });
  const end = pts[pts.length - 1];
  if (arrow && end) out.push(<View key="end" style={{ position: 'absolute', left: end.x - 3, top: end.y - 3, width: 6, height: 6, backgroundColor: color }} />);
  return <>{out}</>;
}

// ---------------------------------------------------------------------------
// Master, bulle, batteries
// ---------------------------------------------------------------------------

function Bubble({ text, idle }: { text: string; idle: boolean }) {
  return (
    <View style={styles.bubbleWrap}>
      <View style={styles.bubble}>
        <ThemedText type="code" style={[styles.bubbleText, idle && { opacity: 0.8 }]} numberOfLines={2}>
          {text}
        </ThemedText>
      </View>
      <View style={styles.tailA} />
      <View style={styles.tailB} />
    </View>
  );
}

const TONE_COLOR = { normal: Accent.success, warning: Accent.warning, danger: Accent.danger } as const;

function Battery({
  label,
  view,
  working,
  animate,
  onLayout,
}: {
  label: string;
  view: BatteryView;
  working: boolean;
  animate: boolean;
  onLayout: (e: LayoutChangeEvent) => void;
}) {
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
      withTiming(0.25, { duration: 160, easing: Easing.steps(2) }),
      withTiming(1, { duration: 160, easing: Easing.steps(2) }),
    );
  }, [danger, reduced, animate, blink]);
  const blinkStyle = useAnimatedStyle(() => ({ opacity: blink.value }));

  const lit = view.tone === 'normal' ? (working ? Accent.primary : Accent.success) : TONE_COLOR[view.tone];
  const text =
    view.fivePct === null
      ? `${label} : consommation inconnue`
      : `${label} : ${view.fivePct} % utilisés sur 5 heures${view.weekPct === null ? '' : `, ${view.weekPct} % sur la semaine`}, ${view.resetText}${working ? ', travaille en ce moment' : ''}`;
  return (
    <View onLayout={onLayout} accessible aria-label={text} style={styles.batteryWrap}>
      <View style={[styles.nub, { backgroundColor: working ? Accent.primary : LINE }]} />
      <Animated.View style={[styles.battery, { borderColor: working ? Accent.primary : LINE, opacity: working ? 1 : 0.9 }, blinkStyle]}>
        <View style={styles.row}>
          <ThemedText type="label" style={{ color: INK }}>
            {label}
          </ThemedText>
          <View style={[styles.led, { backgroundColor: working ? Accent.primary : LINE }]} />
        </View>
        <View style={styles.segments}>
          {Array.from({ length: 10 }, (_, i) => (
            <View key={i} style={[styles.segment, { backgroundColor: view.segments !== null && i < view.segments ? lit : LINE }]} />
          ))}
        </View>
        <ThemedText style={[styles.pct, { color: view.fivePct === null ? SOFT : danger ? '#F08A74' : INK }]}>
          {view.fivePct === null ? '—' : `${view.fivePct} %`}
          <ThemedText style={styles.small}>{'  5 h'}</ThemedText>
        </ThemedText>
        <View style={styles.week}>
          <View style={[styles.weekFill, { width: `${view.weekPct ?? 0}%` }]} />
        </View>
        <ThemedText style={styles.small}>{view.weekPct === null ? '7 j : inconnu' : `7 j : ${view.weekPct} %`}</ThemedText>
        <ThemedText style={styles.small}>
          {view.resetText}
        </ThemedText>
      </Animated.View>
    </View>
  );
}

// ---------------------------------------------------------------------------
// Bureau (station « En cours ») : écran avec des lignes de code qui défilent
// ---------------------------------------------------------------------------

const CODE_LINES = [22, 14, 26, 10, 18, 24, 12, 20];

function Screen({ working, tokens }: { working: boolean; tokens: string | null }) {
  const y = useSharedValue(0);
  useEffect(() => {
    cancelAnimation(y);
    y.value = 0;
    if (working) y.value = withRepeat(withTiming(-32, { duration: 1200, easing: Easing.steps(8) }), -1);
  }, [working, y]);
  const style = useAnimatedStyle(() => ({ transform: [{ translateY: y.value }] }));
  return (
    <View aria-hidden style={styles.screenBox}>
      <View style={styles.screenGlass}>
        <Animated.View style={style}>
          {[...CODE_LINES, ...CODE_LINES].map((w, i) => (
            <View key={i} style={{ height: 4, width: w, marginBottom: 4, backgroundColor: i % 3 === 0 ? Accent.primary : SOFT, opacity: working ? 0.9 : 0.35 }} />
          ))}
        </Animated.View>
      </View>
      <ThemedText style={[styles.small, { color: SOFT }]}>{tokens ?? ''}</ThemedText>
    </View>
  );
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
  slots: readonly [BatterySlot, BatterySlot];
  projects: readonly StageProject[];
  /** « Tous les projets » avec plusieurs projets : chaque chantier porte la couleur de son projet. */
  multi: boolean;
  /** Clé du filtre actif : un changement de filtre n'est pas un déplacement. */
  filterKey: string;
  loading: boolean;
  wide: boolean;
  historyCount: number | null;
  historyProjectId: string | null;
  onOpen: (id: string) => void;
};

export function AgentsStage(props: AgentsStageProps) {
  const { cards, capacity, readings, quotaNow, now, slots, projects, multi, filterKey, loading, wide, historyCount, historyProjectId, onOpen } = props;
  const reduced = useReducedMotion() ?? false;
  const focused = useIsFocused();
  const stage = useMemo(() => buildStage(cards, capacity), [cards, capacity]);
  const groups = useMemo(() => stationGroups(stage.characters), [stage.characters]);
  const events = useStageEvents(stage, `${filterKey}|${loading}`, now);
  const line = masterLine(cards, events.recent, now);
  const colorOf = useMemo(() => new Map(projects.map((p) => [p.id, projectColor(p.color)])), [projects]);

  // Au plus 12 personnages animés à la fois, ceux qui travaillent d'abord ; rien ne bouge hors de l'onglet.
  const animated = useMemo(() => {
    const order = [...stage.characters].sort((a, b) => Number(b.card.working) - Number(a.card.working));
    return new Set(order.slice(0, MAX_ANIMATED).map((c) => c.id));
  }, [stage.characters]);

  const [hover, setHover] = useState<string | null>(null);
  const [tip, setTip] = useState<string | null>(null);

  // Mesures (toutes relatives à leur parent) : la scène, le haut, le Master, les batteries, le rail et ses stations.
  const [top, setTop] = useState<Rect>();
  const [master, setMaster] = useState<Rect>();
  const [bats, setBats] = useState<(Rect | undefined)[]>([]);
  const [rail, setRail] = useState<Rect>();
  const [sizes, setCells] = useState<Partial<Record<AgentColumnId, Rect>>>({});
  // Les stations s'empilent (ou s'alignent) sans espace : leur position se déduit des tailles mesurées, car
  // la position d'une cellule ne relance pas `onLayout` quand seule celle d'une voisine change.
  const cells: Partial<Record<AgentColumnId, Rect>> = {};
  let along = 0;
  for (const col of AGENT_COLUMNS) {
    const s = sizes[col.id];
    if (!s) break;
    cells[col.id] = wide ? { x: along, y: 0, w: s.w, h: s.h } : { x: 0, y: along, w: s.w, h: s.h };
    along += wide ? s.w : s.h;
  }
  const keep = <T,>(set: (v: T) => void, prev: Rect | undefined, next: Rect, v: T) => {
    if (!same(prev, next)) set(v);
  };

  const ready = !!(top && master && rail && AGENT_COLUMNS.every((c) => cells[c.id]));
  // Rectangles de repli : le compilateur lit leurs champs avant les gardes `ready`.
  const topR = top ?? NO_RECT;
  const masterR = master ?? NO_RECT;
  const railR = rail ?? NO_RECT;
  const originX = wide ? 6 : 34;
  const headH = wide ? 44 : 26;
  const slotsOf = (id: AgentColumnId) => (id === 'running' ? Math.max(groups.running.length, capacity.maxParallel) : groups[id].length);
  const slotW = (id: AgentColumnId) => (id === 'running' ? DESK_W : SLOT_W);
  const colsOf = (id: AgentColumnId) => {
    const w = cells[id]?.w ?? 0;
    return Math.max(1, Math.floor((w - originX - (wide ? 4 : 36)) / slotW(id)));
  };
  const slotPos = (id: AgentColumnId, i: number): Pt => {
    const cell = cells[id]!;
    const cols = colsOf(id);
    return { x: cell.x + originX + (i % cols) * slotW(id), y: cell.y + headH + Math.floor(i / cols) * SLOT_H };
  };

  // Points de la scène (le Master, les stations) dans le repère du rail et dans celui de la scène.
  const masterPt = ready ? { x: topR.x + masterR.x + masterR.w / 2, y: topR.y + masterR.y + masterR.h } : null;
  const toRail = (p: Pt): Pt => ({ x: p.x - railR.x, y: p.y - railR.y });
  const nodePt = (id: AgentColumnId): Pt => {
    const c = cells[id]!;
    return wide ? { x: railR.x + c.x + c.w / 2, y: railR.y + c.y + 8 } : { x: railR.x + 11, y: railR.y + c.y + 10 };
  };
  const busY = ready ? railR.y - 8 : 0;
  const cableY = busY - 8;
  const path = (id: AgentColumnId): Pt[] => {
    const m = masterPt!;
    const n = nodePt(id);
    return wide ? [m, { x: m.x, y: busY }, { x: n.x, y: busY }, n] : [m, { x: m.x, y: busY }, { x: n.x, y: busY }, n];
  };

  const workingSlot = stage.workingProfileId ? slots.findIndex((s) => s.profileId === stage.workingProfileId) : -1;
  const batteryViews = slots.map((s) => (s.profileId ? batteryView(readings, s.profileId, quotaNow) : batteryView([], 'inconnu', quotaNow)));

  // Le mur : fusions et fermetures confondues, les plus récentes à gauche.
  const bricks = useMemo(
    () =>
      [...stage.bricks.fusion, ...stage.bricks.ferme].sort((a, b) =>
        (b.card.finishedAt ?? b.card.updatedAt).localeCompare(a.card.finishedAt ?? a.card.updatedAt),
      ),
    [stage],
  );

  const characterTip = hover ? stage.characters.find((c) => c.id === hover) : undefined;

  return (
    <View>
      <View style={styles.scene}>
        <GridBackdrop />

        <ThemedText type="label" style={[styles.status, { color: SOFT }]} aria-label={`Places ${capacity.running} sur ${capacity.maxParallel}, file ${capacity.queued}, ouverts ${capacity.open} sur ${capacity.maxOpen}`}>
          {`Place ${capacity.running}/${capacity.maxParallel} · File ${capacity.queued} · Ouverts ${capacity.open}/${capacity.maxOpen}`}
        </ThemedText>

        {/* Haut : le Master au centre, une batterie Claude de chaque côté */}
        <View style={styles.top} onLayout={(e) => keep(setTop, top, rectOf(e), rectOf(e))}>
          <Bubble text={line.text} idle={line.idle} />
          <View style={styles.topRow}>
            <View style={styles.side}>
              <Battery
                label={slots[0].label}
                view={batteryViews[0]}
                working={workingSlot === 0}
                animate={focused}
                onLayout={(e) => setBats((b) => (same(b[0], rectOf(e)) ? b : [rectOf(e), b[1]]))}
              />
            </View>
            <View
              style={styles.masterBox}
              onLayout={(e) => keep(setMaster, master, rectOf(e), rectOf(e))}
              aria-label={line.idle ? 'Le Master se repose' : `Le Master : ${line.text}`}
              accessible>
              <PixelAgent
                master
                px={5}
                pose={line.idle ? 'idle' : stage.characters.some((c) => c.card.state === 'merging') ? 'merging' : stage.characters.some((c) => c.card.state === 'reported') ? 'review' : 'working'}
                animate={focused}
              />
            </View>
            <View style={styles.side}>
              <Battery
                label={slots[1].label}
                view={batteryViews[1]}
                working={workingSlot === 1}
                animate={focused}
                onLayout={(e) => setBats((b) => (same(b[1], rectOf(e)) ? b : [b[0], rectOf(e)]))}
              />
            </View>
          </View>
        </View>

        <View style={styles.gap} />

        {/* Milieu : la ligne de production */}
        <View
          style={[styles.rail, wide ? styles.railWide : styles.railTall]}
          onLayout={(e) => keep(setRail, rail, rectOf(e), rectOf(e))}>
          {AGENT_COLUMNS.map((col) => {
            const n = groups[col.id].length;
            const rows = Math.max(1, Math.ceil(slotsOf(col.id) / colsOf(col.id)));
            const hot = groups[col.id].some((c) => c.card.working);
            const dim = loading ? 0.5 : n === 0 && stage.characters.length === 0 ? 0.55 : 1;
            return (
              <View
                key={col.id}
                onLayout={(e) => setCells((c) => (same(c[col.id], rectOf(e)) ? c : { ...c, [col.id]: rectOf(e) }))}
                style={[wide ? styles.cellWide : styles.cellTall, { minHeight: headH + rows * SLOT_H + 8, opacity: dim }]}>
                {wide ? (
                  <>
                    <View style={styles.barH} />
                    <View style={[styles.node, { left: '50%', marginLeft: -6, top: 2, backgroundColor: hot ? Accent.primary : n > 0 ? INK : LINE }]} />
                    <ThemedText type="label" style={[styles.stationLabel, { color: n > 0 ? INK : SOFT }]} numberOfLines={1}>
                      {col.label}
                    </ThemedText>
                    <ThemedText style={[styles.small, styles.centerText]}>{n === 0 ? '' : `${n}`}</ThemedText>
                  </>
                ) : (
                  <>
                    <View style={styles.barV} />
                    <View style={[styles.node, { left: 5, top: 4, backgroundColor: hot ? Accent.primary : n > 0 ? INK : LINE }]} />
                    <ThemedText type="label" style={[styles.stationLabelTall, { color: n > 0 ? INK : SOFT }]} numberOfLines={1}>
                      {col.label}
                      {n > 0 ? `  ${n}` : ''}
                    </ThemedText>
                  </>
                )}
                {col.id === 'running' &&
                  Array.from({ length: slotsOf('running') }, (_, i) => {
                    const cell = cells.running;
                    if (!cell) return null;
                    const p = slotPos('running', i);
                    const ch = groups.running[i];
                    return (
                      <View key={`desk${i}`} style={{ position: 'absolute', left: p.x - cell.x + SLOT_W - 8, top: p.y - cell.y + 6 }}>
                        <Screen working={focused && !reduced && !!ch?.card.working && animated.has(ch.id)} tokens={ch ? tokensOf(ch.card) : null} />
                      </View>
                    );
                  })}
                {n === 0 && col.id !== 'running' && !loading && (
                  <View style={[styles.empty, { top: headH + 10, left: originX }]} aria-hidden>
                    <View style={styles.emptyDot} />
                  </View>
                )}
              </View>
            );
          })}

          {/* Squelette pendant le chargement */}
          {loading && (
            <View style={styles.skeleton} aria-hidden pointerEvents="none">
              {Array.from({ length: wide ? 6 : 3 }, (_, i) => (
                <View key={i} style={[styles.skeletonBlock, { width: SLOT_W, height: SLOT_H - 8 }]} />
              ))}
            </View>
          )}

          {/* Les personnages posent à leur station, chacun un bouton. */}
          {ready && (
            <View style={StyleSheet.absoluteFill} pointerEvents="box-none">
              {AGENT_COLUMNS.flatMap((col) =>
                groups[col.id].map((ch, i) => {
                  if (!cells[col.id]) return null;
                  const slot = slotPos(col.id, i);
                  const entering = events.entering.includes(ch.id);
                  const walking = events.walking.includes(ch.id);
                  const origin = entering && masterPt ? toRail({ x: masterPt.x - SLOT_W / 2, y: masterPt.y - 20 }) : slot;
                  return (
                    <Walker key={ch.id} target={slot} start={origin} walking={walking} reduced={reduced}>
                      <CharacterButton
                        ch={ch}
                        wide={wide}
                        walking={walking && !reduced}
                        animate={focused && animated.has(ch.id)}
                        band={multi ? (colorOf.get(ch.card.projectId) ?? null) : null}
                        onOpen={onOpen}
                        onHover={setHover}
                      />
                    </Walker>
                  );
                }),
              )}
              {wide && characterTip && cells[characterTip.station] && (
                <View
                  pointerEvents="none"
                  style={[styles.tip, { left: Math.max(0, slotPos(characterTip.station, groups[characterTip.station].indexOf(characterTip)).x - 40), top: slotPos(characterTip.station, groups[characterTip.station].indexOf(characterTip)).y + SPR + 20 }]}>
                  <ThemedText style={styles.tipTitle} numberOfLines={1}>
                    {characterTip.card.title}
                  </ThemedText>
                  <ThemedText style={styles.tipText}>{detailOf(characterTip.card)}</ThemedText>
                </View>
              )}
            </View>
          )}
        </View>

        {/* Calques par-dessus la scène : liens Master ↔ chantiers, câble de la batterie, boucle de correction, paquets */}
        {ready && (
          <View style={StyleSheet.absoluteFill} pointerEvents="none" aria-hidden>
            <Poly pts={[masterPt!, { x: masterPt!.x, y: busY }, ...(wide ? [{ x: nodePt('queued').x, y: busY }] : [{ x: railR.x + 11, y: busY }, { x: railR.x + 11, y: railR.y + 4 }])]} color={LINE} />
            {wide && <Poly pts={[{ x: nodePt('queued').x, y: busY }, { x: nodePt('closed').x, y: busY }]} color={LINE} />}
            {wide &&
              AGENT_COLUMNS.filter((c) => groups[c.id].length > 0).map((c) => (
                <Poly key={c.id} pts={[{ x: nodePt(c.id).x, y: busY }, nodePt(c.id)]} color={LINE} />
              ))}
            {workingSlot >= 0 && bats[workingSlot] && cells.running && (
              <Poly
                color={Accent.primary}
                arrow
                pts={(() => {
                  // Les batteries sont alignées en bas de la rangée et centrées dans leur moitié (mesures relatives au parent).
                  const sideW = Math.max(0, (topR.w - masterR.w - Spacing.two * 2) / 2);
                  const bx = workingSlot === 0 ? topR.x + sideW / 2 : topR.x + topR.w - sideW / 2;
                  const by = topR.y + topR.h + 2;
                  const n = nodePt('running');
                  return wide
                    ? [{ x: bx, y: by }, { x: bx, y: cableY }, { x: n.x, y: cableY }, { x: n.x, y: n.y - 4 }]
                    : [{ x: bx, y: by }, { x: bx, y: cableY }, { x: railR.x + 22, y: cableY }, { x: railR.x + 22, y: n.y }, { x: railR.x + 16, y: n.y }];
                })()}
              />
            )}
            {stage.characters.length > 0 && <CorrectionLoop wide={wide} rail={railR} cells={cells} headH={headH} />}
            {events.packets.map((run) => {
              const target = stage.characters.find((c) => c.id === run.id);
              if (!target || !cells[target.station]) return null;
              const p = path(target.station);
              return (
                <Packet
                  key={run.key}
                  pts={run.packet.direction === 'to-master' ? [...p].reverse() : p}
                  color={run.packet.color === 'vermillon' ? Accent.primary : INK}
                  reduced={reduced}
                />
              );
            })}
          </View>
        )}

        {!loading && stage.characters.length === 0 && (
          <ThemedText type="small" style={[styles.note, { color: SOFT }]}>
            Aucun chantier en cours : le Master se repose.
          </ThemedText>
        )}

        {/* Bas : le mur des fusions */}
        <View style={styles.wallHead}>
          <ThemedText type="label" style={{ color: INK }}>
            Mur des fusions
          </ThemedText>
          <ThemedText type="code" style={{ color: SOFT }} numberOfLines={2}>
            {tip ?? (bricks.length === 0 ? 'Aucune fusion récente' : wide ? 'Survole une brique pour la lire' : 'Touche une brique pour ouvrir sa fiche')}
          </ThemedText>
        </View>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={wide ? styles.wall : styles.wallTwoRows}>
          {bricks.map((b) => (
            <Brick key={b.id} brick={b} compact={!wide} onOpen={onOpen} onTip={setTip} />
          ))}
          {bricks.length === 0 && Array.from({ length: 4 }, (_, i) => <View key={i} style={[styles.brick, styles.brickEmpty]} aria-hidden />)}
        </ScrollView>
      </View>

      <HistoryLink count={historyCount} projectId={historyProjectId} />

      {/* Annonces pour les lecteurs d'écran : un chantier change de station */}
      <View accessibilityLiveRegion="polite" aria-live="polite" style={styles.live}>
        <ThemedText type="small">{events.announce}</ThemedText>
      </View>
    </View>
  );
}

// ---------------------------------------------------------------------------
// Boucle de correction : un rail de retour de « À relire » vers « En cours », par « En correction »
// ---------------------------------------------------------------------------

function CorrectionLoop({ wide, rail, cells, headH }: { wide: boolean; rail: Rect; cells: Partial<Record<AgentColumnId, Rect>>; headH: number }) {
  const r = cells.review;
  const c = cells.correction;
  const u = cells.running;
  if (!r || !c || !u) return null;
  const color = '#7A6F5C';
  if (wide) {
    const loopY = rail.y + rail.h - 14;
    const rx = rail.x + r.x + r.w / 2;
    const cx = rail.x + c.x + c.w / 2;
    const ux = rail.x + u.x + u.w / 2;
    const rB = rail.y + r.y + r.h;
    const cB = rail.y + c.y + c.h;
    const uB = rail.y + u.y + u.h;
    return (
      <>
        <Poly pts={[{ x: rx, y: rB }, { x: rx, y: loopY }, { x: cx - 8, y: loopY }, { x: cx - 8, y: cB }]} color={color} arrow />
        <Poly pts={[{ x: cx + 8, y: cB }, { x: cx + 8, y: loopY + 6 }, { x: ux, y: loopY + 6 }, { x: ux, y: uB }]} color={color} arrow />
        <ThemedText type="code" style={[styles.loopLabel, { left: ux + 10, top: loopY + 8, color: SOFT }]}>
          boucle de correction
        </ThemedText>
      </>
    );
  }
  // Téléphone : deux équerres collées au rail vertical, dans la marge à gauche des personnages.
  // À relire → En correction (équerre intérieure), En correction → En cours (équerre extérieure, qui enjambe À relire).
  // La marge entre les pastilles des stations (jusqu'à +17) et leurs titres (dès +30) reste libre : les traits y passent.
  const x0 = rail.x + 18;
  const inner = rail.x + 22;
  const outer = rail.x + 27;
  const y = (cell: Rect) => rail.y + cell.y + headH / 2 - 2;
  return (
    <>
      <Poly pts={[{ x: x0, y: y(r) }, { x: inner, y: y(r) }, { x: inner, y: y(c) }, { x: x0, y: y(c) }]} color={color} arrow />
      <Poly pts={[{ x: x0, y: y(c) + 6 }, { x: outer, y: y(c) + 6 }, { x: outer, y: y(u) + 7 }, { x: x0, y: y(u) + 7 }]} color={color} arrow />
    </>
  );
}

// ---------------------------------------------------------------------------
// Un personnage, une brique
// ---------------------------------------------------------------------------

function CharacterButton({
  ch,
  wide,
  walking,
  animate,
  band,
  onOpen,
  onHover,
}: {
  ch: StageCharacter;
  wide: boolean;
  walking: boolean;
  animate: boolean;
  band: string | null;
  onOpen: (id: string) => void;
  onHover: (id: string | null) => void;
}) {
  const badge = badgeOf(ch.card);
  const label = `${ch.card.title}, ${ch.card.stateLabel}, ${who(ch.card)}, ${ch.card.elapsedText}. Ouvrir la fiche`;
  return (
    <Pressable
      role="button"
      aria-label={label}
      onPress={() => onOpen(ch.id)}
      onHoverIn={wide ? () => onHover(ch.id) : undefined}
      onHoverOut={wide ? () => onHover(null) : undefined}
      onFocus={wide ? () => onHover(ch.id) : undefined}
      onBlur={wide ? () => onHover(null) : undefined}
      style={styles.character}>
      <PixelAgent pose={walking ? 'walk' : ch.pose} digit={badge.digit} letter={badge.letter} band={band} animate={animate} live={ch.card.working} />
      <ThemedText style={[styles.small, styles.centerText, { color: INK }]} numberOfLines={1}>
        {ch.rank ? `n° ${ch.rank} · ` : ''}
        {ch.card.shortId}
      </ThemedText>
    </Pressable>
  );
}

function Brick({ brick, compact, onOpen, onTip }: { brick: StageBrick; compact: boolean; onOpen: (id: string) => void; onTip: (t: string | null) => void }) {
  const merged = brick.kind === 'fusion';
  const c = brick.card;
  const tipText = `${c.title} · ${detailOf(c)}`;
  const label = `${c.title}, ${c.stateLabel}, ${who(c)}, ${c.elapsedText}. Ouvrir la fiche`;
  return (
    <Pressable
      role="button"
      aria-label={label}
      onPress={() => onOpen(brick.id)}
      onPressIn={() => onTip(tipText)}
      onHoverIn={() => onTip(tipText)}
      onHoverOut={() => onTip(null)}
      onFocus={() => onTip(tipText)}
      onBlur={() => onTip(null)}
      style={compact ? styles.brickTouchCompact : styles.brickTouch}>
      <View aria-hidden style={[styles.brick, compact && styles.brickCompact, { backgroundColor: merged ? Accent.primary : GRAY }]}>
        <View style={[styles.brickTop, { backgroundColor: merged ? '#FF8A5C' : '#8A8172' }]} />
        <View style={[styles.brickBottom, { backgroundColor: merged ? '#B53D10' : '#4A443A' }]} />
        {!merged && <View style={styles.strike} />}
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  scene: { backgroundColor: BG, borderWidth: 2, borderColor: LINE, padding: Spacing.three, gap: Spacing.two, overflow: 'hidden' },
  status: { letterSpacing: 1 },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: Spacing.one },
  top: { alignItems: 'center', gap: 0 },
  topRow: { flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'center', gap: Spacing.two, width: '100%' },
  side: { flex: 1, alignItems: 'center', minWidth: 0 },
  masterBox: { alignItems: 'center', paddingHorizontal: 6, paddingBottom: 2 },
  gap: { height: 24 },
  bubbleWrap: { alignItems: 'center', marginBottom: 4, maxWidth: '100%' },
  bubble: { backgroundColor: INK, paddingHorizontal: Spacing.three, paddingVertical: Spacing.two, maxWidth: 300, borderBottomWidth: 4, borderBottomColor: '#B9B0A2' },
  bubbleText: { color: '#16140F', textAlign: 'center' },
  tailA: { width: 12, height: 4, backgroundColor: INK },
  tailB: { width: 4, height: 4, backgroundColor: INK },
  batteryWrap: { alignItems: 'center', width: '100%', maxWidth: 190 },
  nub: { width: 24, height: 4 },
  battery: { width: '100%', backgroundColor: EL, borderWidth: 2, padding: Spacing.two, gap: 4 },
  led: { width: 6, height: 6 },
  segments: { flexDirection: 'row', gap: 2, height: 14 },
  segment: { flex: 1 },
  pct: { fontFamily: Fonts.monoBold, fontSize: 18, lineHeight: 22 },
  small: { fontFamily: Fonts.mono, fontSize: 11, lineHeight: 14, color: SOFT },
  centerText: { textAlign: 'center' },
  week: { height: 2, backgroundColor: LINE },
  weekFill: { height: 2, backgroundColor: SOFT },
  rail: { position: 'relative' },
  railWide: { flexDirection: 'row', paddingBottom: 40 },
  railTall: { paddingBottom: 6 },
  cellWide: { flex: 1, minWidth: 0 },
  cellTall: { width: '100%' },
  barH: { position: 'absolute', left: 0, right: 0, top: 6, height: 4, backgroundColor: LINE },
  barV: { position: 'absolute', left: 9, top: 0, bottom: 0, width: 4, backgroundColor: LINE },
  node: { position: 'absolute', width: 12, height: 12 },
  stationLabel: { position: 'absolute', left: 0, right: 0, top: 18, textAlign: 'center' },
  stationLabelTall: { position: 'absolute', left: 30, top: 2 },
  walker: { position: 'absolute', left: 0, top: 0 },
  character: { width: SLOT_W, height: SLOT_H, alignItems: 'center', minHeight: Touch },
  packet: { position: 'absolute', left: 0, top: 0, width: 4, height: 4 },
  tip: { position: 'absolute', backgroundColor: EL, borderWidth: 1, borderColor: INK, padding: Spacing.two, maxWidth: 320, zIndex: 20 },
  tipTitle: { fontFamily: Fonts.monoBold, fontSize: 12, lineHeight: 16, color: INK },
  tipText: { fontFamily: Fonts.mono, fontSize: 11, lineHeight: 15, color: SOFT },
  screenBox: { width: 48, gap: 2 },
  screenGlass: { width: 48, height: 32, backgroundColor: '#0E0C09', borderWidth: 2, borderColor: LINE, padding: 3, overflow: 'hidden' },
  empty: { position: 'absolute' },
  emptyDot: { width: 8, height: 8, backgroundColor: LINE },
  skeleton: { position: 'absolute', left: 8, top: 56, flexDirection: 'row', gap: Spacing.two },
  skeletonBlock: { backgroundColor: EL, borderWidth: 1, borderColor: LINE },
  loopLabel: { position: 'absolute' },
  note: { textAlign: 'center' },
  wallHead: { marginTop: Spacing.two, gap: 2, minHeight: 38 },
  wall: { gap: 4, paddingBottom: Spacing.one, flexDirection: 'row', alignItems: 'center' },
  brickTouch: { width: 52, height: Touch, justifyContent: 'center', alignItems: 'center' },
  // Téléphone : deux rangées de zones de 44 × 44 px, défilement horizontal pour le reste.
  wallTwoRows: { flexDirection: 'column', flexWrap: 'wrap', height: Touch * 2, alignContent: 'flex-start' },
  brickTouchCompact: { width: 44, height: Touch, justifyContent: 'center', alignItems: 'center' },
  brickCompact: { width: 36 },
  brick: { width: 44, height: 24 },
  brickEmpty: { borderWidth: 1, borderColor: LINE, borderStyle: 'dashed', marginHorizontal: 4 },
  brickTop: { position: 'absolute', left: 0, right: 0, top: 0, height: 3 },
  brickBottom: { position: 'absolute', left: 0, right: 0, bottom: 0, height: 4 },
  strike: { position: 'absolute', left: -2, right: -2, top: 10, height: 3, backgroundColor: '#16140F' },
  live: { position: 'absolute', width: 1, height: 1, overflow: 'hidden', opacity: 0, pointerEvents: 'none' },
});
