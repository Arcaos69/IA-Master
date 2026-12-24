import assert from 'node:assert/strict';
import { test } from 'node:test';

import { gridCellKey, type GridCell } from './grid-paint.ts';
import {
  chooseWalkStep,
  isWalkable,
  nearestWalkable,
  walkBounds,
  walkProbes,
  walkStart,
  walkToward,
  type WalkBounds,
  type WalkHeading,
} from './grid-walker.ts';

/** Hasard reproductible. */
function seeded(seed: number) {
  return () => (seed = (seed * 48271) % 2147483647) / 2147483647;
}

const bounds: WalkBounds = { minCol: 0, maxCol: 11, minRow: 0, maxRow: 7 };
const wallsOf = (...cells: [number, number][]) => new Map(cells.map(([col, row]) => [gridCellKey({ col, row }), true]));
const distance = (a: GridCell, b: GridCell) => Math.abs(a.col - b.col) + Math.abs(a.row - b.row);

/** Fait marcher l'agent et vérifie chaque pas ; renvoie les cases visitées. */
function stroll(from: GridCell, walls: Map<string, unknown>, steps: number, area = bounds) {
  const random = seeded(7);
  const visited = new Set([gridCellKey(from)]);
  let cell = from;
  let heading: WalkHeading = 'right';
  for (let i = 0; i < steps; i++) {
    const next = chooseWalkStep({ from: cell, heading, walls, bounds: area, random });
    assert.ok(next);
    assert.equal(distance(cell, next.cell), 1);
    assert.ok(isWalkable(next.cell, walls, area), `mur ou bord en ${gridCellKey(next.cell)}`);
    ({ cell, heading } = next);
    visited.add(gridCellKey(cell));
  }
  return visited;
}

test('fenêtre : seules les cases entièrement visibles', () => {
  assert.deepEqual(walkBounds(0, 0, 360, 100), { minCol: 0, maxCol: 14, minRow: 0, maxRow: 3 });
  assert.deepEqual(walkBounds(10, 30, 100, 100), { minCol: 1, maxCol: 3, minRow: 2, maxRow: 3 });
  assert.equal(walkBounds(0, 0, 23, 500), null);
});

test('longue balade : jamais un mur, jamais hors de la fenêtre, jamais en diagonale', () => {
  const random = seeded(3);
  const walls = new Map<string, unknown>();
  for (let i = 0; i < 25; i++) walls.set(`${Math.floor(random() * 12)},${Math.floor(random() * 8)}`, true);
  walls.delete('0,0');
  walls.delete('1,0');
  assert.ok(stroll({ col: 0, row: 0 }, walls, 5000).size > 10);
});

test('enclos fermé : il le visite et n’en sort pas', () => {
  const walls = wallsOf([2, 1], [3, 1], [1, 2], [4, 2], [1, 3], [4, 3], [2, 4], [3, 4]);
  assert.deepEqual([...stroll({ col: 2, row: 2 }, walls, 500)].sort(), ['2,2', '2,3', '3,2', '3,3']);
});

test('aucune voisine libre : il s’assoit, puis repart dès qu’un passage s’ouvre', () => {
  const walls = wallsOf([2, 1], [1, 2], [3, 2], [2, 3]);
  const from = { col: 2, row: 2 };
  const ask = () => chooseWalkStep({ from, heading: 'up', walls, bounds, random: seeded(1) });
  assert.equal(ask(), null);
  walls.delete('3,2');
  assert.deepEqual(ask(), { cell: { col: 3, row: 2 }, heading: 'right' });
});

test('bord de fenêtre : dans un coin, seulement les deux côtés intérieurs', () => {
  assert.deepEqual([...stroll({ col: 0, row: 0 }, new Map(), 40, { minCol: 0, maxCol: 1, minRow: 0, maxRow: 1 })].length, 4);
});

test('il garde souvent sa direction et fait rarement demi-tour', () => {
  const random = seeded(11);
  const count = { up: 0, down: 0, left: 0, right: 0 };
  for (let i = 0; i < 2000; i++) {
    count[chooseWalkStep({ from: { col: 5, row: 4 }, heading: 'right', walls: new Map(), bounds, random })!.heading]++;
  }
  assert.ok(count.right > 1000);
  assert.ok(count.left < count.up && count.left < 100);
});

test('il préfère le fond nu, et ne passe derrière une carte que de temps en temps', () => {
  const from = { col: 5, row: 4 };
  const common = { from, heading: 'left' as const, walls: new Map(), bounds };
  let probes = 0;
  const onlyDown = (cell: GridCell) => (probes++, cell.row === 5);
  assert.equal(chooseWalkStep({ ...common, random: seeded(2), isBare: onlyDown })!.heading, 'down');
  assert.equal(probes, 4);
  assert.deepEqual(chooseWalkStep({ ...common, random: () => 0.5, isBare: () => false, fromBare: true })!.cell, from);
  assert.notDeepEqual(chooseWalkStep({ ...common, random: () => 0.5, isBare: () => false })!.cell, from);
});

test('case coloriée sur lui : la case libre la plus proche', () => {
  const walls = wallsOf([5, 4], [5, 3], [4, 4], [6, 4]);
  assert.deepEqual(nearestWalkable({ col: 5, row: 4 }, walls, bounds), [{ col: 5, row: 5 }]);
  assert.deepEqual(nearestWalkable({ col: 0, row: 0 }, new Map(), bounds), [{ col: 0, row: 0 }]);
});

test('recherche bornée : rien à courte distance, puis rien du tout', () => {
  const walls = new Map<string, unknown>();
  for (let col = 0; col < 12; col++) for (let row = 0; row < 8; row++) walls.set(`${col},${row}`, true);
  walls.delete('11,7');
  assert.deepEqual(nearestWalkable({ col: 0, row: 0 }, walls, bounds), []);
  assert.deepEqual(walkStart(walls, bounds, seeded(5)), { col: 11, row: 7 });
  walls.set('11,7', true);
  assert.equal(walkStart(walls, bounds, seeded(5)), null);
  assert.deepEqual(walkProbes({ col: 0, row: 0 }, walls, bounds), []);
  assert.ok(walkProbes({ col: 5, row: 4 }, new Map(), bounds).length <= 24);
});

test('départ : sur le fond nu quand il y en a, avec peu de contrôles', () => {
  const random = seeded(9);
  assert.equal(walkStart(new Map(), bounds, random, (c) => c.col < 6)!.col < 6, true);
  let probes = 0;
  assert.ok(walkStart(new Map(), bounds, random, () => (probes++, false)));
  assert.equal(probes, 8);
});

test('fenêtre réduite : il revient dans la partie visible', () => {
  const small = walkBounds(0, 0, 96, 96)!;
  const [back] = nearestWalkable({ col: 8, row: 2 }, new Map(), small);
  assert.deepEqual(back, { col: 3, row: 2 });
  assert.equal(nearestWalkable({ col: 40, row: 2 }, new Map(), small).length, 0);
  assert.ok(isWalkable(walkStart(new Map(), small, seeded(4))!, new Map(), small));
});

test('rejoindre une case : contourne les murs, sans les traverser', () => {
  const walls = wallsOf([2, 0], [2, 1], [2, 2]);
  const goal = { col: 4, row: 0 };
  let cell = { col: 0, row: 0 };
  for (let i = 0; i < 20 && gridCellKey(cell) !== '4,0'; i++) {
    const next = walkToward(cell, goal, walls, bounds)!;
    assert.equal(distance(cell, next.cell), 1);
    assert.ok(!walls.has(gridCellKey(next.cell)));
    cell = next.cell;
  }
  assert.deepEqual(cell, goal);
  assert.equal(walkToward(goal, goal, walls, bounds), null);
  assert.equal(walkToward({ col: 0, row: 0 }, goal, walls, bounds, 5), null);
  for (let row = 3; row < 8; row++) walls.set(`2,${row}`, true);
  assert.equal(walkToward({ col: 0, row: 0 }, goal, walls, bounds), null);
});
