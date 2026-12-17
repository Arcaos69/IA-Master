import assert from 'node:assert/strict';
import { test } from 'node:test';

import { sortProjectsByLastChat } from './project-order.ts';

const p = (id: string, name: string, updated_at = '2026-01-01T00:00:00Z') => ({ id, name, updated_at });
const ids = (list: { id: string }[]) => list.map((x) => x.id).join(',');

test('trie par date de discussion, la plus récente d’abord', () => {
  const list = [p('a', 'A'), p('b', 'B'), p('c', 'C')];
  const last = new Map([
    ['a', '2026-12-01T10:00:00Z'],
    ['b', '2026-12-03T10:00:00Z'],
    ['c', '2026-12-02T10:00:00Z'],
  ]);
  assert.equal(ids(sortProjectsByLastChat(list, last)), 'b,c,a');
});

test('les projets sans discussion passent après, triés par updated_at', () => {
  const list = [p('a', 'A', '2026-12-10T00:00:00Z'), p('b', 'B', '2026-12-12T00:00:00Z'), p('c', 'C', '2020-01-01T00:00:00Z')];
  const last = new Map([['c', '2020-01-02T00:00:00Z']]);
  assert.equal(ids(sortProjectsByLastChat(list, last)), 'c,b,a');
});

test('égalité : nom puis identifiant, ordre stable', () => {
  const same = '2026-12-01T10:00:00Z';
  const list = [p('3', 'beta'), p('2', 'Alpha'), p('1', 'Alpha')];
  const last = { '1': same, '2': same, '3': same };
  assert.equal(ids(sortProjectsByLastChat(list, last)), '1,2,3');
  assert.equal(ids(sortProjectsByLastChat([...list].reverse(), last)), '1,2,3');
});

test('ne modifie pas la liste d’origine', () => {
  const list = [p('a', 'A'), p('b', 'B')];
  sortProjectsByLastChat(list, { b: '2026-12-01T00:00:00Z' });
  assert.equal(ids(list), 'a,b');
});
