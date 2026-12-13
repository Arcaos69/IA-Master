import assert from 'node:assert/strict';
import { test } from 'node:test';

import { hiddenCount, MESSAGES_PAGE, nextShown, olderToFetch, previousLabel, visibleFrom, visibleMessages, windowStartId } from './chat-window.ts';

const list = Array.from({ length: 100 }, (_, i) => i);

test('visibleMessages : les derniers seulement, dans l’ordre', () => {
  const v = visibleMessages(list, 30);
  assert.equal(v.length, 30);
  assert.equal(v[0], 70);
  assert.equal(v[29], 99);
  assert.deepEqual(visibleMessages([1, 2], 30), [1, 2]);
  assert.deepEqual(visibleMessages(list, 0), []);
});

test('visibleFrom : la fenêtre ne glisse pas quand un message arrive', () => {
  const msgs = Array.from({ length: 50 }, (_, i) => ({ id: `m${i}` }));
  const start = windowStartId(msgs, 30);
  assert.equal(start, 'm20');
  assert.equal(visibleFrom(msgs, start, 30).length, 30);
  const more = [...msgs, { id: 'm50' }, { id: 'm51' }];
  assert.equal(visibleFrom(more, start, 30).length, 32);
  assert.equal(visibleFrom(more, start, 30)[0].id, 'm20');
  // Début inconnu ou supprimé : les derniers.
  assert.equal(visibleFrom(more, null, 30)[0].id, 'm22');
  assert.equal(visibleFrom(more, 'absent', 30)[0].id, 'm22');
  assert.equal(windowStartId([], 30), null);
});

test('hiddenCount : messages lus non affichés + messages restés sur le serveur', () => {
  assert.equal(hiddenCount(80, 30, 120), 170);
  assert.equal(hiddenCount(20, 30, 0), 0);
  assert.equal(hiddenCount(80, 80, -3), 0);
});

test('nextShown : un paquet de plus, sans dépasser ce qui existe', () => {
  assert.equal(nextShown(30, 80, 0), 60);
  assert.equal(nextShown(60, 80, 0), 80);
  assert.equal(nextShown(80, 80, 100), 80 + MESSAGES_PAGE);
  assert.equal(nextShown(80, 80, 10), 90);
});

test('olderToFetch : seulement ce qui manque, borné par le serveur', () => {
  assert.equal(olderToFetch(80, 60, 100), 0);
  assert.equal(olderToFetch(80, 110, 100), 30);
  assert.equal(olderToFetch(80, 110, 5), 5);
  assert.equal(olderToFetch(80, 110, 0), 0);
});

test('previousLabel', () => {
  assert.equal(previousLabel(12), 'Voir les messages précédents (12)');
});
