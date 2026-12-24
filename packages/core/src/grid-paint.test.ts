import assert from 'node:assert/strict';
import { test } from 'node:test';

import { applyGridStroke, gridCellAt, gridCellKey, gridCellsBetween, gridColorIndex, gridStrokeFor } from './grid-paint.ts';

test('coordonnées vers case : les bords suivent le quadrillage de 24 px', () => {
  assert.deepEqual(gridCellAt(0, 0), { col: 0, row: 0 });
  assert.deepEqual(gridCellAt(23.9, 24), { col: 0, row: 1 });
  assert.deepEqual(gridCellAt(-1, 49), { col: -1, row: 2 });
});

test('glissé dans une seule case : une case', () => {
  assert.deepEqual(gridCellsBetween(1, 1, 20, 20), [{ col: 0, row: 0 }]);
});

test('glissé rapide : aucune case sautée, dans toutes les directions', () => {
  for (const [x1, y1] of [[500, 130], [-300, 5], [10, -400], [-200, -200], [240, 240]]) {
    const cells = gridCellsBetween(12, 12, x1, y1);
    assert.deepEqual(cells[0], { col: 0, row: 0 });
    assert.deepEqual(cells.at(-1), gridCellAt(x1, y1));
    cells.slice(1).forEach((c, i) => assert.equal(Math.abs(c.col - cells[i].col) + Math.abs(c.row - cells[i].row), 1));
  }
});

test('glissé : seules les cases traversées', () => {
  assert.deepEqual(gridCellsBetween(12, 12, 60, 30).map(gridCellKey), ['0,0', '1,0', '1,1', '2,1']);
});

test('colorier puis effacer : le geste dépend de la case de départ', () => {
  const cells = new Map<string, number>();
  const cell = { col: 2, row: 3 };
  assert.equal(gridStrokeFor(cells, cell), 'paint');
  assert.equal(applyGridStroke(cells, cell, 'paint', 1).changed, true);
  assert.equal(applyGridStroke(cells, cell, 'paint', 2).changed, false);
  assert.equal(cells.get('2,3'), 1);
  assert.equal(gridStrokeFor(cells, cell), 'erase');
  assert.equal(applyGridStroke(cells, cell, 'erase', 0).changed, true);
  assert.equal(applyGridStroke(cells, cell, 'erase', 0).changed, false);
  assert.equal(cells.size, 0);
});

test('plafond : les plus anciennes cases partent', () => {
  const cells = new Map<string, number>();
  const evicted = [0, 1, 2, 3, 4].flatMap((col) => applyGridStroke(cells, { col, row: 0 }, 'paint', col, 3).evicted);
  assert.deepEqual(evicted, [0, 1]);
  assert.deepEqual([...cells.keys()], ['2,0', '3,0', '4,0']);
});

test('couleurs : des voisines toujours différentes, coordonnées négatives comprises', () => {
  for (let col = -6; col < 6; col++) {
    for (let row = -6; row < 6; row++) {
      const here = gridColorIndex({ col, row }, 5);
      assert.ok(here >= 0 && here < 5);
      assert.notEqual(here, gridColorIndex({ col: col + 1, row }, 5));
      assert.notEqual(here, gridColorIndex({ col, row: row + 1 }, 5));
    }
  }
});
