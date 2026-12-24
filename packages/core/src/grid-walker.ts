/**
 * Mini-agent qui se balade dans le papier quadrillé (web) : logique pure. Les cases coloriées sont des murs ; le hasard
 * (`random`, dans [0, 1[) est passé en paramètre. Toutes les recherches sont bornées.
 */

import { GRID_CELL, gridCellKey, type GridCell } from './grid-paint.ts';

/** Cases entièrement visibles, bornes comprises. */
export type WalkBounds = { minCol: number; maxCol: number; minRow: number; maxRow: number };
export type WalkHeading = 'up' | 'down' | 'left' | 'right';
export type WalkStep = { cell: GridCell; heading: WalkHeading };
type Walls = ReadonlyMap<string, unknown>;

const STEPS: readonly { heading: WalkHeading; dc: number; dr: number; back: WalkHeading }[] = [
  { heading: 'up', dc: 0, dr: -1, back: 'down' },
  { heading: 'down', dc: 0, dr: 1, back: 'up' },
  { heading: 'left', dc: -1, dr: 0, back: 'right' },
  { heading: 'right', dc: 1, dr: 0, back: 'left' },
];

/** Cases entières contenues dans le rectangle (px CSS de la fenêtre) ; null s'il n'y en a aucune. */
export function walkBounds(left: number, top: number, right: number, bottom: number): WalkBounds | null {
  const bounds = {
    minCol: Math.ceil(left / GRID_CELL),
    maxCol: Math.floor(right / GRID_CELL) - 1,
    minRow: Math.ceil(top / GRID_CELL),
    maxRow: Math.floor(bottom / GRID_CELL) - 1,
  };
  return bounds.maxCol < bounds.minCol || bounds.maxRow < bounds.minRow ? null : bounds;
}

/** Ni coloriée, ni hors de la fenêtre. */
export function isWalkable(cell: GridCell, walls: Walls, bounds: WalkBounds): boolean {
  return (
    cell.col >= bounds.minCol &&
    cell.col <= bounds.maxCol &&
    cell.row >= bounds.minRow &&
    cell.row <= bounds.maxRow &&
    !walls.has(gridCellKey(cell))
  );
}

function neighbours(from: GridCell, walls: Walls, bounds: WalkBounds) {
  return STEPS.map((s) => ({ ...s, cell: { col: from.col + s.dc, row: from.row + s.dr } })).filter((s) =>
    isWalkable(s.cell, walls, bounds),
  );
}

/**
 * Prochain pas, vers une case voisine par un côté. Null : enfermé, il s'assoit. La case de départ elle-même : il reste
 * un moment (aucune voisine sur le fond nu alors que lui y est). Il garde souvent sa direction et fait rarement
 * demi-tour. `isBare` (fond nu, sans carte ni texte) est appelé au plus une fois par voisine.
 */
export function chooseWalkStep({
  from,
  heading,
  walls,
  bounds,
  random,
  isBare,
  fromBare = false,
}: {
  from: GridCell;
  heading: WalkHeading;
  walls: Walls;
  bounds: WalkBounds;
  random: () => number;
  isBare?: (cell: GridCell) => boolean;
  fromBare?: boolean;
}): WalkStep | null {
  let options = neighbours(from, walls, bounds);
  if (!options.length) return null;
  if (isBare) {
    const bare = options.filter((o) => isBare(o.cell));
    if (bare.length) options = bare;
    // Entouré de cartes : il ne passe derrière que de temps en temps.
    else if (fromBare && random() < 0.8) return { cell: from, heading };
  }
  const back = STEPS.find((s) => s.heading === heading)!.back;
  const weights = options.map((o) => (o.heading === heading ? 6 : o.heading === back ? 0.2 : 1.5));
  let pick = random() * weights.reduce((sum, w) => sum + w, 0);
  const index = weights.findIndex((w) => (pick -= w) < 0);
  const chosen = options[index < 0 ? options.length - 1 : index];
  return { cell: chosen.cell, heading: chosen.heading };
}

/**
 * Cases libres les plus proches de `from` (elle-même comprise), à la même distance en pas, dans un rayon de `radius` :
 * pour sauter hors d'une case qui vient d'être coloriée. Liste vide : rien à courte distance.
 */
export function nearestWalkable(from: GridCell, walls: Walls, bounds: WalkBounds, radius = 6): GridCell[] {
  for (let distance = 0; distance <= radius; distance++) {
    const found: GridCell[] = [];
    for (let dc = -distance; dc <= distance; dc++) {
      const rest = distance - Math.abs(dc);
      for (const dr of rest ? [-rest, rest] : [0]) {
        const cell = { col: from.col + dc, row: from.row + dr };
        if (isWalkable(cell, walls, bounds)) found.push(cell);
      }
    }
    if (found.length) return found;
  }
  return [];
}

/**
 * Case de départ au hasard : quelques essais sur le fond nu, sinon n'importe quelle case libre (un seul parcours de la
 * fenêtre). Null si tout est colorié.
 */
export function walkStart(
  walls: Walls,
  bounds: WalkBounds,
  random: () => number,
  isBare?: (cell: GridCell) => boolean,
  tries = 8,
): GridCell | null {
  const cols = bounds.maxCol - bounds.minCol + 1;
  const count = cols * (bounds.maxRow - bounds.minRow + 1);
  const at = (i: number) => ({ col: bounds.minCol + (i % cols), row: bounds.minRow + Math.floor(i / cols) });
  for (let i = 0; i < tries; i++) {
    const cell = at(Math.floor(random() * count));
    if (isWalkable(cell, walls, bounds) && (!isBare || isBare(cell))) return cell;
  }
  const first = Math.floor(random() * count);
  for (let i = 0; i < count; i++) {
    const cell = at((first + i) % count);
    if (isWalkable(cell, walls, bounds)) return cell;
  }
  return null;
}

/** Quelques cases libres autour de `from`, des plus proches aux plus lointaines : où chercher le fond nu (24 au plus). */
export function walkProbes(from: GridCell, walls: Walls, bounds: WalkBounds): GridCell[] {
  return [1, 2, 4, 7, 11, 16].flatMap((far) =>
    STEPS.map((s) => ({ col: from.col + s.dc * far, row: from.row + s.dr * far })).filter((cell) =>
      isWalkable(cell, walls, bounds),
    ),
  );
}

/**
 * Premier pas d'un plus court chemin vers `goal`, sans traverser de mur. Null s'il est déjà atteint, inaccessible, ou
 * trop loin (`maxVisited` cases explorées au plus).
 */
export function walkToward(from: GridCell, goal: GridCell, walls: Walls, bounds: WalkBounds, maxVisited = 600): WalkStep | null {
  const target = gridCellKey(goal);
  if (gridCellKey(from) === target) return null;
  const seen = new Set([gridCellKey(from)]);
  const queue: { cell: GridCell; first: WalkStep | null }[] = [{ cell: from, first: null }];
  for (let i = 0; i < queue.length; i++) {
    for (const { cell, heading } of neighbours(queue[i].cell, walls, bounds)) {
      const key = gridCellKey(cell);
      if (seen.has(key)) continue;
      const first = queue[i].first ?? { cell, heading };
      if (key === target) return first;
      if (seen.size >= maxVisited) return null;
      seen.add(key);
      queue.push({ cell, first });
    }
  }
  return null;
}
