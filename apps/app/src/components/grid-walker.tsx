import {
  AGENT_OUTLINE,
  BODY_COLORS,
  GRID_CELL,
  gridCellKey,
  isWalkable,
  nearestWalkable,
  newSnake,
  relocateSnake,
  snakeTick,
  snakeWallsChanged,
  snakeWindowChanged,
  TAIL_MAX,
  walkBounds,
  walkProbes,
  walkStart,
  walkToward,
  type GridCell,
  type GridStroke,
  type SnakeGame,
  type SnakeTick,
  type WalkBounds,
} from '@ia-master/core';
import { useEffect, useRef } from 'react';

import { pixels, SNAKE_CSS, SnakeArt, Sprite } from '@/components/grid-snake-art';

/**
 * Le mini-agent du papier quadrillé (web et PC), son fruit et sa queue : de petits éléments à part, posés juste après le
 * canvas des cases (donc derrière tout le contenu) et déplacés par `transform`. Les règles du jeu sont dans
 * grid-snake.ts (core). Une minuterie par pas, aucun rendu React, rien d'enregistré.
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
const PARTY_MS = 1200;

/** En mémoire seulement, commun à tous les écrans : un seul agent et une seule partie. */
let memory: { game: SnakeGame; hidden: boolean } | null = null;

/** Déconnexion ou autre compte : la partie repart de zéro. */
export function forgetWalker() {
  memory = null;
}

export function GridWalker({ walls, subscribe, isBare }: Props) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const world = ref.current;
    const root = world?.parentElement;
    if (!world || !root) return;
    const el = world.querySelector<HTMLElement>('[data-marcheur]')!;
    const jumper = el.firstElementChild as HTMLElement;
    const fruit = world.querySelector<HTMLElement>('[data-fruit]')!;
    const byIndex = (name: string) => Array.from({ length: TAIL_MAX }, (_, i) => world.querySelector<HTMLElement>(`[data-${name}="${i}"]`)!);
    const rings = byIndex('anneau');
    const links = byIndex('jointure');

    const calm = window.matchMedia('(prefers-reduced-motion: reduce)');
    let timer: ReturnType<typeof setTimeout> | undefined;
    /** Heure du temps de jeu précédent (0 : après une interruption, rien ne s'est écoulé). */
    let last = 0;
    let fruitAt = '';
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

    /** Pose un élément sur une case, en glissant pendant `ms` millisecondes. */
    const place = (target: HTMLElement, cell: GridCell, box: DOMRect, ms = 0) => {
      target.style.transition = ms && !calm.matches ? `transform ${ms}ms linear` : 'none';
      target.style.transform = `translate(${cell.col * GRID_CELL - box.left}px, ${cell.row * GRID_CELL - box.top}px)`;
    };

    const show = (box: DOMRect, ms = 0) => {
      if (!memory || memory.hidden) {
        el.style.display = 'none';
        return;
      }
      place(el, memory.game.cell, box, ms);
      el.dataset.regard = memory.game.heading;
      el.style.display = 'block';
    };

    /** Les `count` premiers anneaux et leurs jointures ; un anneau qui apparaît est posé sans glisser. */
    const drawTail = (box: DOMRect, ms = 0, count = memory?.game.length ?? 0) => {
      const game = memory && !memory.hidden && !calm.matches ? memory.game : null;
      for (let i = 0; i < TAIL_MAX; i++) {
        const cell = i < count ? game?.trail[i] : undefined;
        if (!game || !cell) {
          rings[i].dataset.off = links[i].dataset.off = '';
          continue;
        }
        const ahead = i ? game.trail[i - 1] : game.cell;
        const glide = rings[i].dataset.off === undefined ? ms : 0;
        place(rings[i], cell, box, glide);
        place(links[i], { col: (cell.col + ahead.col) / 2, row: (cell.row + ahead.row) / 2 }, box, glide);
        delete rings[i].dataset.off;
        delete links[i].dataset.off;
      }
    };

    const hideFruit = () => {
      fruit.dataset.off = '';
      fruitAt = '';
    };

    const drawFruit = (box: DOMRect) => {
      const shown = memory && !memory.hidden && !calm.matches ? memory.game.fruit : null;
      if (!shown) return hideFruit();
      fruit.dataset.sorte = String(shown.kind);
      place(fruit, shown.cell, box);
      delete fruit.dataset.off;
      const key = gridCellKey(shown.cell);
      if (key !== fruitAt) {
        fruit.firstElementChild!.animate([{ transform: 'scale(0)' }, { transform: 'scale(1.25)' }, { transform: 'scale(1)' }], 320);
      }
      fruitAt = key;
    };

    const hide = () => {
      if (memory) memory.hidden = true;
      clear();
      el.style.display = 'none';
      for (const part of [...rings, ...links]) part.dataset.off = '';
      hideFruit();
    };

    /** Saute vers la case libre la plus proche (de préférence sur le fond nu), ou se cache. La queue se replie. */
    const jump = () => {
      const { box, bounds } = view();
      if (!memory || !bounds) return hide();
      const near = nearestWalkable(memory.game.cell, walls, bounds);
      if (!near.length) return hide();
      relocateSnake(memory.game, near.slice(0, 4).find(bare) ?? near[0]);
      delete world.dataset.fete;
      show(box, JUMP_MS);
      drawTail(box);
      drawFruit(box);
      pose('pause');
      if (!calm.matches) {
        jumper.animate([{ transform: 'translateY(0)' }, { transform: 'translateY(-10px)' }, { transform: 'translateY(0)' }], JUMP_MS);
      }
      schedule(JUMP_MS + 250);
    };

    /** Le fruit est avalé : un petit « miam », un anneau de plus (ou la fête au plafond), puis il repart. */
    const eat = (result: SnakeTick) => {
      const { box } = view();
      drawFruit(box);
      drawTail(box, 0, result.party ? TAIL_MAX : undefined);
      if (result.party) world.dataset.fete = '';
      pose('pause');
      jumper.animate([{ transform: 'scale(1)' }, { transform: 'scale(1.2, 0.85)' }, { transform: 'scale(0.95, 1.1)' }, { transform: 'scale(1)' }], 260);
      schedule(result.party ? PARTY_MS : result.rest);
    };

    const step = () => {
      const { box, bounds } = view();
      delete world.dataset.fete;
      if (!memory || memory.hidden || !bounds) return;
      const { game } = memory;
      if (!isWalkable(game.cell, walls, bounds)) return jump();
      const now = performance.now();
      const elapsed = last ? Math.min(now - last, 5000) : 0;
      last = now;
      const before = game.length;
      const result = snakeTick(game, { walls, bounds, random: Math.random, isBare: bare, elapsed });
      if (result.action !== 'move') {
        drawTail(box);
        drawFruit(box);
        // Enfermé : il s'assoit, jusqu'au prochain changement des cases ou de la fenêtre.
        if (result.action === 'sit') return pose('assis');
        pose('pause');
        if (result.look) el.dataset.regard = result.look;
        return schedule(result.rest);
      }
      show(box, STEP_MS);
      // Le fruit avalé et l'anneau gagné attendent qu'il soit arrivé.
      drawTail(box, STEP_MS, result.ate ? before : undefined);
      if (!result.ate) drawFruit(box);
      pose('marche');
      clear();
      timer = setTimeout(() => {
        if (result.ate) return eat(result);
        if (!result.rest) return step();
        pose('pause');
        schedule(result.rest);
      }, STEP_MS + 20);
    };

    /** Premier placement, redimensionnement, zoom, retour sur l'onglet du navigateur. */
    const layout = () => {
      clear();
      last = 0;
      delete world.dataset.fete;
      const { box, bounds } = view();
      if (!bounds) {
        el.style.display = 'none';
        return;
      }
      if (!memory || memory.hidden) {
        const cell = walkStart(walls, bounds, Math.random, bare);
        if (!cell) return hide();
        if (!memory) memory = { game: newSnake(cell), hidden: false };
        else relocateSnake(memory.game, cell);
        memory.hidden = false;
      } else if (!isWalkable(memory.game.cell, walls, bounds)) {
        const near = nearestWalkable(memory.game.cell, walls, bounds);
        const cell = near.slice(0, 4).find(bare) ?? near[0] ?? walkStart(walls, bounds, Math.random, bare);
        if (!cell) return hide();
        relocateSnake(memory.game, cell);
      }
      const { game } = memory;
      // Sans balade, il ne pourrait pas sortir de sous une carte : il est posé directement sur le fond.
      if (!placed && calm.matches && !bare(game.cell)) {
        const open = walkProbes(game.cell, walls, bounds).find((cell) => bare(cell) && walkToward(game.cell, cell, walls, bounds));
        if (open) relocateSnake(game, open);
      }
      placed = true;
      snakeWindowChanged(game, walls, bounds);
      show(box);
      drawTail(box);
      drawFruit(box);
      // Ce qui ne se voit pas ne doit pas rester hors de la fenêtre.
      for (const part of world.querySelectorAll<HTMLElement>('[data-off]')) {
        part.style.transition = 'none';
        part.style.transform = '';
      }
      pose('pause');
      schedule(600);
    };

    const onWalls: WallListener = (cell, stroke) => {
      // Partie oubliée (déconnexion) : une nouvelle commence.
      if (!memory) return stroke === 'erase' ? layout() : undefined;
      const { game } = memory;
      snakeWallsChanged(game, walls);
      if (stroke === 'paint') {
        // Queue coupée ou fruit recouvert : ils disparaissent sans attendre le prochain pas.
        for (let i = Math.min(game.length, game.trail.length); i < TAIL_MAX; i++) rings[i].dataset.off = links[i].dataset.off = '';
        if (!game.fruit) hideFruit();
        if (!memory.hidden && cell && gridCellKey(cell) === gridCellKey(game.cell)) jump();
        return;
      }
      // Une case se libère : il réapparaît, ou se relève.
      if (memory.hidden) {
        const { bounds } = view();
        if (!cell) return layout();
        if (bounds && isWalkable(cell, walls, bounds)) {
          relocateSnake(game, cell);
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
    <div ref={ref} aria-hidden data-jeu="" style={{ position: 'absolute', left: 0, top: 0, width: 0, height: 0, pointerEvents: 'none' }}>
      <SnakeArt />
      <div data-marcheur="" style={{ position: 'absolute', left: 0, top: 0, width: GRID_CELL, height: GRID_CELL, display: 'none', pointerEvents: 'none' }}>
        <div>
          <Figure />
        </div>
      </div>
      <style>{CSS + SNAKE_CSS}</style>
    </div>
  );
}

const ORANGE = BODY_COLORS[0];

/** La même famille que les mini-agents (pixel-agent.tsx), en très simple : pousse, corps rond, grands yeux, petits pieds. */
function Figure() {
  const o = AGENT_OUTLINE;
  const { main, shade } = ORANGE;
  return (
    <Sprite>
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
    </Sprite>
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
