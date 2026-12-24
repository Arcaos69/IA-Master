/**
 * La partie de « Snake » du mini-agent du papier quadrillé (web) : logique pure. Il va chercher un fruit par un plus
 * court chemin, s'allonge d'un anneau à chaque fruit et ne perd jamais (il peut croiser sa queue). Le hasard
 * (`random`, dans [0, 1[) et le temps écoulé sont passés en paramètre. L'état (`SnakeGame`) est modifié sur place.
 */

import { gridCellKey, type GridCell } from './grid-paint.ts';
import {
  chooseWalkStep,
  isWalkable,
  walkProbes,
  walkToward,
  type WalkBounds,
  type WalkHeading,
} from './grid-walker.ts';

/** Plafond des anneaux : une petite fête, puis il redevient petit. */
export const TAIL_MAX = 20;
export const FRUIT_KINDS = 4;
/** En pas : assez loin pour qu'il y ait un trajet (moins dans un petit enclos). */
export const FRUIT_MIN_DISTANCE = 6;
/** Au-delà, un fruit inaccessible change de place. */
export const FRUIT_BLOCKED_MS = 10_000;
/** Aucune place convenable : nouvel essai après ce délai, ou au prochain changement des cases. */
export const FRUIT_RETRY_MS = 3_000;
/** Cases explorées au plus par une recherche : bien au-delà d'un écran 4K (environ 14 400 cases). */
const MAX_VISITED = 20_000;
/** Contrôles du fond nu au plus pour placer un fruit (les loin d'abord, puis les près). */
const FAR_TRIES = 16;
const NEAR_TRIES = 8;

type Walls = ReadonlyMap<string, unknown>;

export type Fruit = { cell: GridCell; kind: number };

export type SnakeGame = {
  cell: GridCell;
  heading: WalkHeading;
  /** Cases quittées, la plus récente d'abord (TAIL_MAX au plus). L'anneau `i` est sur `trail[i]`. */
  trail: GridCell[];
  /** Nombre d'anneaux gagnés ; il peut dépasser `trail.length` le temps que la queue se déplie. */
  length: number;
  fruit: Fruit | null;
  /** Temps avant d'essayer de poser un fruit. */
  fruitIn: number;
  /** Le dernier essai n'a trouvé aucune place : un changement des cases relance tout de suite. */
  noRoom: boolean;
  /** Chemin restant vers le fruit, gardé d'un pas à l'autre. `undefined` : à calculer ; null : inaccessible. */
  path: GridCell[] | null | undefined;
  blockedFor: number;
  /** Case du fond nu à rejoindre quand une carte le recouvre (sans fruit accessible). */
  bareGoal: GridCell | null;
  bareWait: number;
  /** Il vient de s'arrêter en route : pas deux arrêts de suite. */
  paused: boolean;
};

export type SnakeTick = {
  /** `move` : un pas vers `game.cell` ; `stay` : il reste là ; `sit` : enfermé. */
  action: 'move' | 'stay' | 'sit';
  /** Pause après l'action, en ms (0 : il enchaîne). */
  rest: number;
  /** Côté vers lequel regarder pendant la pause. */
  look?: WalkHeading;
  ate?: boolean;
  /** Le fruit mangé était le dernier avant le plafond : la queue vient de repartir à zéro. */
  party?: boolean;
  /** Un fruit vient d'être posé (ou déplacé). */
  appeared?: boolean;
};

const sameCell = (a: GridCell, b: GridCell) => a.col === b.col && a.row === b.row;

/** Parcours en largeur depuis `from` (exclue des murs d'office), dans la fenêtre. S'arrête sur `goal`. */
function flood(from: GridCell, walls: Walls, bounds: WalkBounds, goal?: GridCell, maxVisited = MAX_VISITED) {
  const cells: GridCell[] = [from];
  const parents: number[] = [-1];
  const distances: number[] = [0];
  const seen = new Set([gridCellKey(from)]);
  for (let i = 0; i < cells.length; i++) {
    const { col, row } = cells[i];
    for (const cell of [{ col, row: row - 1 }, { col, row: row + 1 }, { col: col - 1, row }, { col: col + 1, row }]) {
      const key = gridCellKey(cell);
      if (seen.has(key) || !isWalkable(cell, walls, bounds)) continue;
      seen.add(key);
      cells.push(cell);
      parents.push(i);
      distances.push(distances[i] + 1);
      if ((goal && sameCell(cell, goal)) || cells.length >= maxVisited) return { cells, parents, distances };
    }
  }
  return { cells, parents, distances };
}

/**
 * Plus court chemin complet de `from` à `goal`, sans traverser de mur : les cases à parcourir, départ exclu (vide s'il
 * y est déjà). Null : inaccessible, ou au-delà de `maxVisited` cases explorées.
 */
export function walkPath(from: GridCell, goal: GridCell, walls: Walls, bounds: WalkBounds, maxVisited = MAX_VISITED): GridCell[] | null {
  if (sameCell(from, goal)) return [];
  if (!isWalkable(goal, walls, bounds)) return null;
  const { cells, parents } = flood(from, walls, bounds, goal, maxVisited);
  if (!sameCell(cells[cells.length - 1], goal)) return null;
  const path: GridCell[] = [];
  for (let i = cells.length - 1; i > 0; i = parents[i]) path.push(cells[i]);
  return path.reverse();
}

/**
 * Case d'un nouveau fruit : libre, accessible à pied, sur le fond nu, hors de `avoid` (la queue) et de `from`, de
 * préférence à FRUIT_MIN_DISTANCE pas au moins. Null : aucune place convenable.
 */
export function placeFruit({
  from,
  avoid,
  walls,
  bounds,
  random,
  isBare,
}: {
  from: GridCell;
  avoid: readonly GridCell[];
  walls: Walls;
  bounds: WalkBounds;
  random: () => number;
  isBare?: (cell: GridCell) => boolean;
}): GridCell | null {
  const taken = new Set(avoid.map(gridCellKey));
  const { cells, distances } = flood(from, walls, bounds);
  const far: GridCell[] = [];
  const near: GridCell[] = [];
  for (let i = 1; i < cells.length; i++) {
    if (!taken.has(gridCellKey(cells[i]))) (distances[i] >= FRUIT_MIN_DISTANCE ? far : near).push(cells[i]);
  }
  for (const [pool, tries] of [[far, FAR_TRIES], [near, NEAR_TRIES]] as const) {
    // Tirage sans remise : une petite zone est essayée en entier.
    for (let i = 0; i < Math.min(tries, pool.length); i++) {
      const pick = i + Math.floor(random() * (pool.length - i));
      const cell = pool[pick];
      pool[pick] = pool[i];
      if (!isBare || isBare(cell)) return cell;
    }
  }
  return null;
}

export function newSnake(cell: GridCell, heading: WalkHeading = 'right'): SnakeGame {
  return {
    cell,
    heading,
    trail: [],
    length: 0,
    fruit: null,
    fruitIn: 1500,
    noRoom: false,
    path: undefined,
    blockedFor: 0,
    bareGoal: null,
    bareWait: 0,
    paused: false,
  };
}

/** Saut (case coloriée sur lui, fenêtre réduite) : la queue se replie, puis se dépliera derrière ses nouveaux pas. */
export function relocateSnake(game: SnakeGame, cell: GridCell): void {
  game.cell = cell;
  game.trail = [];
  game.path = undefined;
  game.bareGoal = null;
}

function dropFruit(game: SnakeGame, wait: number): void {
  game.fruit = null;
  game.fruitIn = wait;
  game.path = undefined;
  game.blockedFor = 0;
}

/**
 * Les cases coloriées ont changé : la queue est coupée au premier anneau recouvert, un fruit recouvert disparaît (il
 * reviendra ailleurs) et le chemin sera recalculé. La case de l'agent est à traiter à part (saut).
 */
export function snakeWallsChanged(game: SnakeGame, walls: Walls): void {
  const cut = game.trail.findIndex((cell) => walls.has(gridCellKey(cell)));
  if (cut >= 0) {
    game.trail = game.trail.slice(0, cut);
    game.length = Math.min(game.length, cut);
  }
  if (game.fruit && walls.has(gridCellKey(game.fruit.cell))) dropFruit(game, 0);
  if (game.noRoom) game.fruitIn = 0;
  game.path = undefined;
  game.bareGoal = null;
}

/** La fenêtre a changé : rien ne reste hors de vue (la longueur est gardée). */
export function snakeWindowChanged(game: SnakeGame, walls: Walls, bounds: WalkBounds): void {
  const out = game.trail.findIndex((cell) => !isWalkable(cell, walls, bounds));
  if (out >= 0) game.trail = game.trail.slice(0, out);
  if (game.fruit && !isWalkable(game.fruit.cell, walls, bounds)) dropFruit(game, 0);
  if (game.noRoom) game.fruitIn = 0;
  game.path = undefined;
  game.bareGoal = null;
}

type Context = {
  walls: Walls;
  bounds: WalkBounds;
  random: () => number;
  isBare?: (cell: GridCell) => boolean;
  /** Temps écoulé depuis l'appel précédent, en ms. */
  elapsed: number;
};

/** Côté où se trouve `to`, vu de `from`. */
function toward(from: GridCell, to: GridCell): WalkHeading {
  const dc = to.col - from.col;
  const dr = to.row - from.row;
  if (Math.abs(dc) >= Math.abs(dr)) return dc < 0 ? 'left' : 'right';
  return dr < 0 ? 'up' : 'down';
}

function spawnFruit(game: SnakeGame, { walls, bounds, random, isBare }: Context): boolean {
  const cell = placeFruit({ from: game.cell, avoid: game.trail.slice(0, game.length), walls, bounds, random, isBare });
  dropFruit(game, cell ? 0 : FRUIT_RETRY_MS);
  game.noRoom = !cell;
  if (cell) game.fruit = { cell, kind: Math.floor(random() * FRUIT_KINDS) };
  return !!cell;
}

function advance(game: SnakeGame, cell: GridCell, heading: WalkHeading): void {
  game.trail = [game.cell, ...game.trail].slice(0, TAIL_MAX);
  game.cell = cell;
  game.heading = heading;
}

function eat(game: SnakeGame, random: () => number): SnakeTick {
  const party = game.length + 1 >= TAIL_MAX;
  game.length = party ? 0 : game.length + 1;
  dropFruit(game, 1000 + random() * 2000);
  return { action: 'move', rest: 200, ate: true, party };
}

/** La balade sans but, qui préfère le fond nu et va le rejoindre à pied quand une carte le recouvre. */
function wander(game: SnakeGame, { walls, bounds, random, isBare }: Context): SnakeTick {
  const from = game.cell;
  const fromBare = isBare?.(from) ?? false;
  if (!isBare || fromBare) game.bareGoal = null;
  else if (!game.bareGoal && game.bareWait-- <= 0) {
    game.bareGoal = walkProbes(from, walls, bounds).find((cell) => isBare(cell) && walkToward(from, cell, walls, bounds)) ?? null;
    if (!game.bareGoal) game.bareWait = 6;
  }
  let next = game.bareGoal && walkToward(from, game.bareGoal, walls, bounds);
  if (!next) {
    game.bareGoal = null;
    next = chooseWalkStep({ from, heading: game.heading, walls, bounds, random, isBare, fromBare });
  }
  if (!next) return { action: 'sit', rest: 0 };
  if (next.cell === from) return { action: 'stay', rest: 800 + random() * 1600 };
  advance(game, next.cell, next.heading);
  // Souvent il enchaîne ; sinon il s'arrête un moment (jamais quand il se dépêche de rejoindre le fond).
  return { action: 'move', rest: game.bareGoal || random() < 0.6 ? 0 : 300 + random() ** 2 * 2500 };
}

/** Un temps de la partie. La case de l'agent doit être libre (sinon le faire sauter d'abord : `relocateSnake`). */
export function snakeTick(game: SnakeGame, context: Context): SnakeTick {
  const { walls, bounds, random, isBare, elapsed } = context;
  // Une carte est venue le recouvrir (défilement, autre écran) : un seul contrôle par temps.
  if (game.fruit && (!isWalkable(game.fruit.cell, walls, bounds) || (isBare && !isBare(game.fruit.cell)))) dropFruit(game, 0);

  let appeared = false;
  if (!game.fruit) {
    game.fruitIn -= elapsed;
    if (game.fruitIn <= 0 && spawnFruit(game, context)) {
      // Il le regarde un instant, puis y va.
      return { action: 'stay', rest: 400 + random() * 1200, look: toward(game.cell, game.fruit!.cell), appeared: true };
    }
    if (!game.fruit) return wander(game, context);
  }

  const next = game.path?.[0];
  if (next && (Math.abs(next.col - game.cell.col) + Math.abs(next.row - game.cell.row) !== 1 || !isWalkable(next, walls, bounds))) {
    game.path = undefined;
  }
  if (game.path === undefined) game.path = walkPath(game.cell, game.fruit.cell, walls, bounds);

  if (!game.path) {
    game.blockedFor += elapsed;
    if (game.blockedFor >= FRUIT_BLOCKED_MS) appeared = spawnFruit(game, context);
    return { ...wander(game, context), appeared };
  }
  game.blockedFor = 0;
  if (!game.path.length) return eat(game, random);
  if (!game.paused && random() < 0.07) {
    game.paused = true;
    const sides: WalkHeading[] = ['up', 'down', 'left', 'right'];
    return { action: 'stay', rest: 400 + random() * 1000, look: sides[Math.floor(random() * 4)] };
  }
  game.paused = false;
  const step = game.path.shift()!;
  advance(game, step, toward(game.cell, step));
  return game.path.length ? { action: 'move', rest: 0 } : eat(game, random);
}
