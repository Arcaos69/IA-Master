import {
  AGENT_OUTLINE,
  BODY_COLORS,
  chooseWalkStep,
  GRID_CELL,
  gridCellKey,
  isWalkable,
  nearestWalkable,
  walkBounds,
  walkProbes,
  walkStart,
  walkToward,
  type GridCell,
  type GridStroke,
  type WalkBounds,
  type WalkHeading,
} from '@ia-master/core';
import { useEffect, useRef } from 'react';

/**
 * Le mini-agent du papier quadrillé (web et PC) : un petit élément à part, posé juste après le canvas des cases (donc
 * derrière tout le contenu) et déplacé par `transform`. Une minuterie par pas, aucun rendu React, rien d'enregistré.
 */

/** Signal d'un changement des cases : `cell` null quand tout est effacé. */
export type WallListener = (cell: GridCell | null, stroke: GridStroke) => void;

type Props = {
  walls: ReadonlyMap<string, unknown>;
  subscribe: (listener: WallListener) => () => void;
  /** La case montre-t-elle le papier nu de l'écran `root` ? */
  isBare: (root: Element, cell: GridCell) => boolean;
};

const STEP_MS = 500;
const JUMP_MS = 320;

/** En mémoire seulement, commun à tous les écrans : un seul agent. */
let memory: { cell: GridCell; heading: WalkHeading; hidden: boolean } | null = null;

export function GridWalker({ walls, subscribe, isBare }: Props) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = ref.current;
    const root = el?.parentElement;
    if (!el || !root) return;
    const jumper = el.firstElementChild as HTMLElement;

    const calm = window.matchMedia('(prefers-reduced-motion: reduce)');
    let timer: ReturnType<typeof setTimeout> | undefined;
    let goal: GridCell | null = null;
    /** Pas à attendre avant de rechercher de nouveau le fond nu. */
    let wait = 0;
    let placed = false;

    const view = (): { box: DOMRect; bounds: WalkBounds | null } => {
      const box = root.getBoundingClientRect();
      const page = document.documentElement;
      return {
        box,
        bounds: walkBounds(Math.max(0, box.left), Math.max(0, box.top), Math.min(page.clientWidth, box.right), Math.min(page.clientHeight, box.bottom)),
      };
    };
    const bare = (cell: GridCell) => isBare(root, cell);

    const clear = () => {
      clearTimeout(timer);
      timer = undefined;
    };
    const schedule = (delay: number) => {
      clear();
      if (!calm.matches && document.visibilityState === 'visible') timer = setTimeout(step, delay);
    };
    const pose = (state: 'marche' | 'pause' | 'assis') => {
      el.dataset.etat = calm.matches ? 'assis' : state;
    };

    /** Pose l'élément sur sa case, en glissant pendant `ms` millisecondes. */
    const show = (box: DOMRect, ms = 0) => {
      if (!memory || memory.hidden) {
        el.style.display = 'none';
        return;
      }
      el.style.transition = ms && !calm.matches ? `transform ${ms}ms linear` : 'none';
      el.style.transform = `translate(${memory.cell.col * GRID_CELL - box.left}px, ${memory.cell.row * GRID_CELL - box.top}px)`;
      el.dataset.regard = memory.heading;
      el.style.display = 'block';
    };

    const hide = () => {
      if (memory) memory.hidden = true;
      el.style.display = 'none';
      clear();
    };

    /** Saute vers la case libre la plus proche (de préférence sur le fond nu), ou se cache. */
    const jump = () => {
      const { box, bounds } = view();
      if (!memory || !bounds) return hide();
      const near = nearestWalkable(memory.cell, walls, bounds);
      if (!near.length) return hide();
      memory.cell = near.slice(0, 4).find(bare) ?? near[0];
      goal = null;
      show(box, JUMP_MS);
      pose('pause');
      if (!calm.matches) {
        jumper.animate([{ transform: 'translateY(0)' }, { transform: 'translateY(-10px)' }, { transform: 'translateY(0)' }], JUMP_MS);
      }
      schedule(JUMP_MS + 250);
    };

    /** Cherche le fond nu quand une carte le recouvre : le premier point d'essai qu'il peut atteindre à pied. */
    const findBare = (from: GridCell, bounds: WalkBounds) =>
      walkProbes(from, walls, bounds).find((cell) => bare(cell) && walkToward(from, cell, walls, bounds)) ?? null;

    const step = () => {
      const { box, bounds } = view();
      if (!memory || memory.hidden || !bounds) return;
      if (!isWalkable(memory.cell, walls, bounds)) return jump();
      const from = memory.cell;
      const fromBare = bare(from);
      if (fromBare) goal = null;
      else if (!goal && wait-- <= 0) {
        goal = findBare(from, bounds);
        if (!goal) wait = 6;
      }
      let next = goal && walkToward(from, goal, walls, bounds);
      if (!next) {
        goal = null;
        next = chooseWalkStep({ from, heading: memory.heading, walls, bounds, random: Math.random, isBare: bare, fromBare });
      }
      // Enfermé : il s'assoit, jusqu'au prochain changement des cases ou de la fenêtre.
      if (!next) return pose('assis');
      if (next.cell === from) {
        pose('pause');
        return schedule(800 + Math.random() * 1600);
      }
      memory.cell = next.cell;
      memory.heading = next.heading;
      show(box, STEP_MS);
      pose('marche');
      // Souvent il enchaîne ; sinon il s'arrête un moment (jamais quand il se dépêche de rejoindre le fond).
      const rest = goal || Math.random() < 0.6 ? 0 : 300 + Math.random() ** 2 * 2500;
      clear();
      timer = setTimeout(() => {
        if (!rest) return step();
        pose('pause');
        schedule(rest);
      }, STEP_MS + 20);
    };

    /** Premier placement, redimensionnement, zoom, retour sur l'onglet du navigateur. */
    const layout = () => {
      clear();
      const { box, bounds } = view();
      if (!bounds) {
        el.style.display = 'none';
        return;
      }
      if (!memory || memory.hidden) {
        const cell = walkStart(walls, bounds, Math.random, bare);
        if (!cell) return hide();
        memory = { cell, heading: memory?.heading ?? 'right', hidden: false };
      } else if (!isWalkable(memory.cell, walls, bounds)) {
        const near = nearestWalkable(memory.cell, walls, bounds);
        const cell = near.slice(0, 4).find(bare) ?? near[0] ?? walkStart(walls, bounds, Math.random, bare);
        if (!cell) return hide();
        memory.cell = cell;
        goal = null;
      }
      // Sans balade, il ne pourrait pas sortir de sous une carte : il est posé directement sur le fond.
      if (!placed && calm.matches && !bare(memory.cell)) memory.cell = findBare(memory.cell, bounds) ?? memory.cell;
      placed = true;
      show(box);
      pose('pause');
      schedule(600);
    };

    const onWalls: WallListener = (cell, stroke) => {
      if (stroke === 'paint') {
        if (memory && !memory.hidden && cell && gridCellKey(cell) === gridCellKey(memory.cell)) jump();
        return;
      }
      // Une case se libère : il réapparaît, ou se relève.
      if (memory?.hidden) {
        const { bounds } = view();
        if (!cell) return layout();
        if (bounds && isWalkable(cell, walls, bounds)) {
          memory.cell = cell;
          memory.hidden = false;
          layout();
        }
      } else if (el.dataset.etat === 'assis' || timer === undefined) schedule(250);
    };

    const onVisibility = () => {
      if (document.visibilityState === 'visible') layout();
      else clear();
    };

    const unsubscribe = subscribe(onWalls);
    // Appelle aussi `layout` une première fois.
    const observer = new ResizeObserver(layout);
    observer.observe(root);
    window.addEventListener('resize', layout);
    document.addEventListener('visibilitychange', onVisibility);
    calm.addEventListener('change', layout);

    return () => {
      clear();
      unsubscribe();
      observer.disconnect();
      window.removeEventListener('resize', layout);
      document.removeEventListener('visibilitychange', onVisibility);
      calm.removeEventListener('change', layout);
    };
  }, [walls, subscribe, isBare]);

  return (
    <div
      ref={ref}
      aria-hidden
      data-marcheur=""
      style={{ position: 'absolute', left: 0, top: 0, width: GRID_CELL, height: GRID_CELL, display: 'none', pointerEvents: 'none' }}>
      <div>
        <Figure />
      </div>
      <style>{CSS}</style>
    </div>
  );
}

const ORANGE = BODY_COLORS[0];

/** Rectangles en pixels entiers : [x, y, largeur, hauteur, couleur]. */
type Pixel = [number, number, number, number, string];
const pixels = (list: Pixel[]) => list.map(([x, y, width, height, fill]) => <rect key={`${x}-${y}`} x={x} y={y} width={width} height={height} fill={fill} />);

/** La même famille que les mini-agents (pixel-agent.tsx), en très simple : pousse, corps rond, grands yeux, petits pieds. */
function Figure() {
  const o = AGENT_OUTLINE;
  const { main, shade } = ORANGE;
  return (
    <svg width={GRID_CELL} height={GRID_CELL} viewBox="0 0 24 24" shapeRendering="crispEdges" focusable="false" style={{ display: 'block' }}>
      <g className="pied pied-gauche">{pixels([[5, 20, 5, 4, o], [6, 21, 3, 2, shade]])}</g>
      <g className="pied pied-droit">{pixels([[14, 20, 5, 4, o], [15, 21, 3, 2, shade]])}</g>
      <g className="corps">
        {/* La pousse. */}
        {pixels([[11, 2, 2, 4, shade], [12, 0, 6, 4, o], [13, 1, 4, 2, main]])}
        {/* Contour, puis corps. */}
        {pixels([[7, 4, 10, 18, o], [5, 5, 14, 16, o], [3, 7, 18, 13, o], [2, 9, 20, 9, o]])}
        {pixels([[7, 6, 10, 14, main], [5, 8, 14, 11, main], [4, 10, 16, 7, main]])}
        {pixels([[5, 17, 14, 2, shade], [7, 19, 10, 1, shade], [6, 8, 2, 2, '#FDBA74']])}
        {pixels([[5, 15, 2, 2, '#FB7185'], [17, 15, 2, 2, '#FB7185'], [10, 16, 4, 1, o]])}
        <g className="regard">
          <g className="yeux">{pixels([[7, 10, 3, 5, o], [14, 10, 3, 5, o], [8, 11, 1, 2, '#FFFFFF'], [15, 11, 1, 2, '#FFFFFF']])}</g>
        </g>
      </g>
    </svg>
  );
}

const CSS = `
[data-marcheur] .yeux { transform-box: fill-box; transform-origin: center; animation: marcheur-clin 4.2s infinite; }
[data-marcheur][data-regard='left'] .regard { transform: translateX(-2px); }
[data-marcheur][data-regard='right'] .regard { transform: translateX(2px); }
[data-marcheur][data-regard='up'] .regard { transform: translateY(-2px); }
[data-marcheur][data-regard='down'] .regard { transform: translateY(1px); }
[data-marcheur][data-etat='marche'] .pied { animation: marcheur-pas 250ms steps(1) infinite; }
[data-marcheur][data-etat='marche'] .pied-droit { animation-delay: -125ms; }
[data-marcheur][data-etat='marche'] .corps { animation: marcheur-rebond 250ms steps(1) infinite; }
[data-marcheur][data-etat='assis'] .corps { transform: translateY(2px); }
[data-marcheur][data-etat='assis'] .pied-gauche { transform: translateX(-2px); }
[data-marcheur][data-etat='assis'] .pied-droit { transform: translateX(2px); }
@keyframes marcheur-clin { 0%, 94%, 100% { transform: scaleY(1); } 97% { transform: scaleY(0.2); } }
@keyframes marcheur-pas { 0% { transform: translateY(-2px); } 50% { transform: none; } }
@keyframes marcheur-rebond { 0% { transform: translateY(-1px); } 50% { transform: none; } }
@media (prefers-reduced-motion: reduce) { [data-marcheur] * { animation: none !important; } }
`;
