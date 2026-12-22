import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createDraft } from './draft.ts';

function setup() {
  const stored: Record<string, string> = { a: 'ancien' };
  const writes: [string, string][] = [];
  const draft = createDraft(
    (id) => stored[id] ?? '',
    (id, text) => {
      writes.push([id, text]);
      stored[id] = text;
    },
    400,
  );
  return { draft, stored, writes };
}

test('brouillon : les frappes sont regroupées en une écriture', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { draft, writes } = setup();
  draft.open('a');
  assert.equal(draft.get(), 'ancien');
  draft.set('b');
  draft.set('bo');
  draft.set('bon');
  assert.equal(writes.length, 0);
  t.mock.timers.tick(400);
  assert.deepEqual(writes, [['a', 'bon']]);
});

test('brouillon : rien de perdu au départ, au changement de discussion ou à l’envoi', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { draft, stored, writes } = setup();
  draft.set('avant ouverture');
  draft.flush();
  assert.equal(writes.length, 0);
  draft.open('a');
  draft.set('pour a');
  draft.open('b');
  assert.equal(stored.a, 'pour a');
  assert.equal(draft.get(), '');
  draft.set('pour b');
  draft.flush();
  assert.equal(stored.b, 'pour b');
  draft.set('');
  assert.equal(stored.b, '');
});

test('brouillon : sans frappe, rien n’est réécrit (un autre onglet garde le sien)', () => {
  const { draft, writes } = setup();
  let changes = 0;
  const stop = draft.subscribe(() => changes++);
  draft.open('a');
  draft.flush();
  draft.open('a');
  assert.equal(writes.length, 0);
  assert.equal(changes, 1);
  stop();
  draft.set('x');
  draft.flush();
  assert.equal(changes, 1);
});
