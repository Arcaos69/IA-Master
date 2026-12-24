import assert from 'node:assert/strict';
import { test } from 'node:test';

import { gridCellKey, type GridCell } from './grid-paint.ts';
import {
  FRUIT_BLOCKED_MS,
  FRUIT_KINDS,
  FRUIT_MIN_DISTANCE,
  newSnake,
  placeFruit,
  relocateSnake,
  snakeTick,
  snakeWallsChanged,
  snakeWindowChanged,
  TAIL_MAX,
  walkPath,
  type SnakeGame,
} from './grid-snake.ts';
import { isWalkable, nearestWalkable, type WalkBounds } from './grid-walker.ts';

/** Hasard reproductible. */
function seeded(seed: number) {
  return () => (seed = (seed * 48271) % 2147483647) / 2147483647;
}

const big: WalkBounds = { minCol: 0, maxCol: 79, minRow: 0, maxRow: 49 };
const small: WalkBounds = { minCol: 0, maxCol: 11, minRow: 0, maxRow: 7 };
const at = (col: number, row: number): GridCell => ({ col, row });
const wallsOf = (...cells: [number, number][]) => new Map<string, unknown>(cells.map(([col, row]) => [gridCellKey({ col, row }), true]));
const distance = (a: GridCell, b: GridCell) => Math.abs(a.col - b.col) + Math.abs(a.row - b.row);
const column = (col: number, rows: number, gap = -1) =>
  Array.from({ length: rows }, (_, row) => row)
    .filter((row) => row !== gap)
    .map((row) => [col, row] as [number, number]);

type Options = { walls?: Map<string, unknown>; bounds?: WalkBounds; isBare?: (cell: GridCell) => boolean; elapsed?: number; random?: () => number };

/** Un temps de la partie, avec toutes les vérifications qui doivent toujours tenir. */
function tick(game: SnakeGame, { walls = new Map(), bounds = small, isBare, elapsed = 500, random = seeded(1) }: Options = {}) {
  const from = game.cell;
  const result = snakeTick(game, { walls, bounds, isBare, elapsed, random });
  assert.equal(distance(from, game.cell), result.action === 'move' && from !== game.cell ? 1 : 0);
  assert.ok(isWalkable(game.cell, walls, bounds), `mur ou bord en ${gridCellKey(game.cell)}`);
  assert.ok(game.trail.length <= TAIL_MAX && game.length < TAIL_MAX);
  game.trail.forEach((cell, i) => {
    assert.ok(isWalkable(cell, walls, bounds), `anneau sur un mur en ${gridCellKey(cell)}`);
    assert.equal(distance(cell, i ? game.trail[i - 1] : game.cell), 1, 'trou dans la queue');
  });
  if (result.appeared) {
    const { cell, kind } = game.fruit!;
    assert.ok(kind >= 0 && kind < FRUIT_KINDS);
    assert.ok(isWalkable(cell, walls, bounds));
    assert.ok(!isBare || isBare(cell));
    assert.ok(distance(cell, game.cell) > 0);
    assert.ok(!game.trail.slice(0, game.length).some((c) => gridCellKey(c) === gridCellKey(cell)), 'fruit sur la queue');
    assert.ok(walkPath(game.cell, cell, walls, bounds), 'fruit inaccessible');
  }
  return result;
}

/** Joue jusqu'à ce que `until` soit vrai ; renvoie le nombre de temps. */
function play(game: SnakeGame, until: (result: ReturnType<typeof tick>) => boolean, options: Options = {}, max = 2000) {
  const random = options.random ?? seeded(5);
  for (let i = 0; i < max; i++) if (until(tick(game, { ...options, random }))) return i;
  return assert.fail('partie bloquée');
}

test('chemin complet sur une grande fenêtre (plus de 600 cases), sans traverser de mur', () => {
  // Trois cloisons percées en alternance : un long serpentin.
  const walls = wallsOf(...column(20, 50, 49), ...column(40, 50, 0), ...column(60, 50, 49));
  const path = walkPath(at(0, 0), at(79, 0), walls, big)!;
  assert.ok(path.length > 150);
  let cell = at(0, 0);
  for (const next of path) {
    assert.equal(distance(cell, next), 1);
    assert.ok(isWalkable(next, walls, big));
    cell = next;
  }
  assert.deepEqual(cell, at(79, 0));
  assert.deepEqual(walkPath(cell, cell, walls, big), []);
  assert.equal(walkPath(at(0, 0), cell, walls, big, 100), null);
  walls.set('20,49', true);
  assert.equal(walkPath(at(0, 0), cell, walls, big), null);
});

test('fruit : case libre, accessible, sur le fond nu, loin de l’agent et hors de la queue', () => {
  const random = seeded(3);
  const walls = wallsOf(...column(6, 8));
  const avoid = [at(0, 6), at(0, 7)];
  for (let i = 0; i < 200; i++) {
    const cell = placeFruit({ from: at(0, 0), avoid, walls, bounds: small, random, isBare: (c) => c.row > 3 })!;
    assert.ok(cell.col < 6 && cell.row > 3);
    assert.ok(distance(at(0, 0), cell) >= FRUIT_MIN_DISTANCE);
    assert.ok(!avoid.some((c) => gridCellKey(c) === gridCellKey(cell)));
  }
});

test('aucune place convenable : pas de fruit, peu de contrôles, nouvel essai plus tard', () => {
  let probes = 0;
  assert.equal(placeFruit({ from: at(5, 4), avoid: [], walls: new Map(), bounds: big, random: seeded(2), isBare: () => (probes++, false) }), null);
  assert.ok(probes <= 24);
  const game = newSnake(at(5, 4));
  for (let i = 0; i < 20; i++) tick(game, { isBare: () => false });
  assert.equal(game.fruit, null);
  assert.ok(game.noRoom);
  // Une case change : essai immédiat.
  snakeWallsChanged(game, new Map());
  assert.ok(tick(game, { elapsed: 0 }).appeared);
});

test('il va droit au fruit, le mange et gagne un anneau, puis un autre fruit arrive en 1 à 3 s', () => {
  const game = newSnake(at(0, 0));
  play(game, (r) => !!r.appeared);
  const goal = game.fruit!.cell;
  const steps = distance(game.cell, goal);
  let moves = 0;
  play(game, (r) => ((moves += r.action === 'move' ? 1 : 0), !!r.ate));
  assert.equal(moves, steps);
  assert.deepEqual(game.cell, goal);
  assert.equal(game.length, 1);
  assert.equal(game.fruit, null);
  assert.ok(game.fruitIn >= 1000 && game.fruitIn <= 3000);
  assert.ok(play(game, (r) => !!r.appeared) <= 7);
});

test('le chemin est gardé : le fond nu n’est contrôlé qu’une fois par pas', () => {
  const game = newSnake(at(0, 0));
  play(game, (r) => !!r.appeared, { bounds: big });
  let probes = 0;
  tick(game, { bounds: big, isBare: () => (probes++, true) });
  const path = game.path;
  tick(game, { bounds: big, isBare: () => (probes++, true) });
  assert.equal(probes, 2);
  assert.equal(game.path, path);
});

test('mur posé en cours de route : il contourne', () => {
  const game = newSnake(at(0, 3));
  game.fruit = { cell: at(11, 3), kind: 0 };
  const walls = new Map<string, unknown>();
  tick(game, { walls, random: () => 0.5 });
  for (const [col, row] of column(5, 8, 7)) walls.set(`${col},${row}`, true);
  snakeWallsChanged(game, walls);
  play(game, (r) => !!r.ate, { walls });
  assert.deepEqual(game.cell, at(11, 3));
});

test('fruit bloqué : il se balade, puis le fruit est déplacé dans sa zone après environ 10 s', () => {
  const walls = wallsOf(...column(6, 8));
  const game = newSnake(at(1, 1));
  game.fruit = { cell: at(10, 4), kind: 1 };
  const ticks = play(game, (r) => !!r.appeared, { walls });
  assert.equal(ticks + 1, FRUIT_BLOCKED_MS / 500);
  assert.ok(game.fruit!.cell.col < 6);
});

test('petit enclos : le fruit apparaît dedans et il le mange', () => {
  const walls = wallsOf([2, 1], [3, 1], [1, 2], [4, 2], [1, 3], [4, 3], [2, 4], [3, 4]);
  const game = newSnake(at(2, 2));
  play(game, (r) => !!r.appeared, { walls });
  assert.ok([2, 3].includes(game.fruit!.cell.col) && [2, 3].includes(game.fruit!.cell.row));
  play(game, (r) => !!r.ate, { walls });
  // La queue grandit jusqu'à remplir l'enclos : plus de place, mais il continue de marcher.
  for (let i = 0; i < 300; i++) assert.notEqual(tick(game, { walls, random: seeded(i + 1) }).action, 'sit');
});

test('aucune case libre autour de lui : il s’assoit', () => {
  const walls = wallsOf([2, 1], [1, 2], [3, 2], [2, 3]);
  const game = newSnake(at(2, 2));
  for (let i = 0; i < 40; i++) assert.equal(tick(game, { walls }).action, 'sit');
  assert.equal(game.fruit, null);
});

test('fruit recouvert (carte) : déplacé vers le fond nu ; mur dessus : il réapparaît ailleurs', () => {
  const game = newSnake(at(0, 0));
  game.fruit = { cell: at(9, 5), kind: 2 };
  const isBare = (c: GridCell) => c.row < 4;
  assert.ok(tick(game, { isBare }).appeared);
  assert.ok(game.fruit!.cell.row < 4);
  const covered = game.fruit!.cell;
  const walls = wallsOf([covered.col, covered.row]);
  snakeWallsChanged(game, walls);
  assert.equal(game.fruit, null);
  assert.ok(tick(game, { walls, elapsed: 0 }).appeared);
});

test('plafond : au vingtième fruit, une fête puis il redevient petit', () => {
  const game = newSnake(at(0, 0));
  let fruits = 0;
  play(
    game,
    (r) => {
      if (r.ate) assert.equal(game.length, ++fruits % TAIL_MAX);
      assert.equal(!!r.party, !!r.ate && fruits === TAIL_MAX);
      return !!r.party;
    },
    { bounds: big },
    5000,
  );
  assert.equal(game.length, 0);
});

test('mur sur un anneau : la queue est coupée à cet endroit', () => {
  const game = newSnake(at(11, 0));
  game.length = 6;
  game.trail = Array.from({ length: 9 }, (_, i) => at(10 - i, 0));
  snakeWallsChanged(game, wallsOf([2, 0]));
  assert.equal(game.length, 6);
  assert.equal(game.trail.length, 8);
  snakeWallsChanged(game, wallsOf([7, 0]));
  assert.equal(game.length, 3);
  assert.deepEqual(game.trail, [at(10, 0), at(9, 0), at(8, 0)]);
});

test('saut : la queue se replie puis se déplie derrière lui', () => {
  const walls = wallsOf([5, 4]);
  const game = newSnake(at(5, 4));
  game.length = 3;
  game.trail = [at(4, 4), at(3, 4), at(2, 4)];
  relocateSnake(game, nearestWalkable(game.cell, walls, small)[0]);
  assert.deepEqual(game.trail, []);
  assert.equal(game.length, 3);
  play(game, () => game.trail.length >= 3, { walls });
});

test('fenêtre réduite : ni anneau ni fruit hors de vue', () => {
  const game = newSnake(at(3, 0));
  game.length = 8;
  game.trail = [at(4, 0), at(5, 0), at(6, 0), at(7, 0)];
  game.fruit = { cell: at(9, 6), kind: 0 };
  const bounds: WalkBounds = { minCol: 0, maxCol: 5, minRow: 0, maxRow: 3 };
  snakeWindowChanged(game, new Map(), bounds);
  assert.deepEqual(game.trail, [at(4, 0), at(5, 0)]);
  assert.equal(game.length, 8);
  assert.equal(game.fruit, null);
  play(game, (r) => !!r.ate, { bounds });
});

test('longue partie avec des cases qui changent : jamais bloqué, jamais sur un mur', () => {
  const random = seeded(17);
  const walls = new Map<string, unknown>();
  const game = newSnake(at(40, 25));
  let eaten = 0;
  let idle = 0;
  for (let i = 0; i < 15_000; i++) {
    if (i % 25 === 0) {
      for (let n = 0; n < 12; n++) {
        const key = gridCellKey(at(Math.floor(random() * 80), Math.floor(random() * 50)));
        if (walls.size > 900) walls.delete(walls.keys().next().value!);
        walls.set(key, true);
      }
      snakeWallsChanged(game, walls);
      if (walls.has(gridCellKey(game.cell))) relocateSnake(game, nearestWalkable(game.cell, walls, big)[0]);
    }
    const result = tick(game, { walls, bounds: big, random, isBare: (c) => c.col % 9 !== 0 });
    eaten += result.ate ? 1 : 0;
    idle = result.action === 'move' ? 0 : idle + 1;
    assert.ok(idle < 40, `immobile depuis ${idle} temps`);
  }
  assert.ok(eaten > 100, `${eaten} fruits`);
});
