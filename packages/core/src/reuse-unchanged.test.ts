import assert from 'node:assert/strict';
import { test } from 'node:test';

import { reuseUnchanged } from './reuse-unchanged.ts';

test('une relecture identique rend les données d’avant', () => {
  const prev = { list: [{ id: 'a', tags: ['x'] }], total: 1, none: null };
  assert.equal(reuseUnchanged(prev, structuredClone(prev)), prev);
});

test('seule la ligne modifiée change de référence, même après un déplacement', () => {
  const prev = [
    { id: 'a', title: 'A' },
    { id: 'b', title: 'B' },
  ];
  const next = reuseUnchanged(prev, [
    { id: 'b', title: 'B' },
    { id: 'a', title: 'A2' },
  ]);
  assert.notEqual(next, prev);
  assert.equal(next[0], prev[1]);
  assert.deepEqual(next[1], { id: 'a', title: 'A2' });
});

test('ligne ajoutée, ligne retirée et champ disparu sont vus', () => {
  assert.equal(reuseUnchanged([1, 2], [1]).length, 1);
  assert.equal(reuseUnchanged([1], [1, 2]).length, 2);
  assert.deepEqual(reuseUnchanged({ a: 1, b: undefined }, { a: 1 }), { a: 1 });
  assert.deepEqual(reuseUnchanged({ a: 1 }, { a: 1, b: 2 }), { a: 1, b: 2 });
});

test('une Map n’est jamais tenue pour inchangée', () => {
  const next = new Map([['a', 2]]);
  assert.equal(reuseUnchanged(new Map([['a', 1]]), next), next);
});

test('pas de données avant : les nouvelles sont rendues', () => {
  const next = [{ id: 'a' }];
  assert.deepEqual(reuseUnchanged(null, next), next);
});
