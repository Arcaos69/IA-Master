import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  enqueue,
  moveUp,
  nextToSend,
  parseQueue,
  queueExcerpt,
  queueKey,
  removeFromQueue,
  restoreToDraft,
  serializeQueue,
  type QueuedMessage,
  type QueueState,
} from './send-queue.ts';

const file = (path: string) => ({ path, name: `${path}.png`, type: 'image/png', size: 10 });
const m = (id: string, text = id, files: QueuedMessage['files'] = []): QueuedMessage => ({ id, text, files });
const idle: QueueState = { active: false, sending: false, paused: false, lastStatus: 'done', ready: true };

test('file : ordre conservé, vide ignoré, retrait, remontée', () => {
  let q = enqueue([], m('a'));
  q = enqueue(q, m('b'));
  q = enqueue(q, m('c'));
  q = enqueue(q, m('vide', '  '));
  assert.deepEqual(q.map((x) => x.id), ['a', 'b', 'c']);
  assert.deepEqual(removeFromQueue(q, 'b').map((x) => x.id), ['a', 'c']);
  assert.deepEqual(moveUp(q, 'c').map((x) => x.id), ['a', 'c', 'b']);
  assert.deepEqual(moveUp(q, 'a').map((x) => x.id), ['a', 'b', 'c']);
  assert.equal(enqueue([], m('f', '', [file('x')])).length, 1);
});

test('nextToSend : réponse en cours ou envoi en cours → rien', () => {
  const q = [m('a')];
  assert.equal(nextToSend(q, { ...idle, active: true }), null);
  assert.equal(nextToSend(q, { ...idle, sending: true }), null);
  assert.equal(nextToSend(q, { ...idle, lastStatus: 'running' }), null);
});

test('nextToSend : fin normale ou en erreur → le premier, ordre conservé', () => {
  const q = [m('a'), m('b')];
  assert.equal(nextToSend(q, idle)?.id, 'a');
  assert.equal(nextToSend(q, { ...idle, lastStatus: 'failed' })?.id, 'a');
  assert.equal(nextToSend(q, { ...idle, lastStatus: null })?.id, 'a');
  assert.equal(nextToSend(removeFromQueue(q, 'a'), idle)?.id, 'b');
});

test('nextToSend : arrêt, pause, pas d’IA prête, file vide → rien', () => {
  const q = [m('a')];
  assert.equal(nextToSend(q, { ...idle, lastStatus: 'cancelled' }), null);
  assert.equal(nextToSend(q, { ...idle, lastStatus: 'cancel_requested' }), null);
  assert.equal(nextToSend(q, { ...idle, paused: true }), null);
  assert.equal(nextToSend(q, { ...idle, ready: false }), null);
  assert.equal(nextToSend([], idle), null);
});

test('modifier : texte et fichiers reviennent, à la suite si la zone n’est pas vide', () => {
  const item = m('a', 'suite', [file('x'), file('y')]);
  assert.deepEqual(restoreToDraft('', [], item), { text: 'suite', files: [file('x'), file('y')] });
  assert.deepEqual(restoreToDraft('début ', [file('x')], item), {
    text: 'début\nsuite',
    files: [file('x'), file('y')],
  });
  const many = Array.from({ length: 10 }, (_, i) => file(`f${i}`));
  assert.equal(restoreToDraft('', many, item).files.length, 10);
});

test('extrait d’une ligne', () => {
  assert.equal(queueExcerpt(m('a', 'une\nligne   deux')), 'une ligne deux');
  assert.equal(queueExcerpt(m('a', 'x'.repeat(200))).length, 80);
  assert.equal(queueExcerpt(m('a', '', [file('x')])), 'x.png');
  assert.equal(queueExcerpt(m('a', '', [file('x'), file('y')])), '2 fichiers');
});

test('stockage : une clé par discussion, aller-retour, données abîmées écartées', () => {
  assert.notEqual(queueKey('a'), queueKey('b'));
  const q = [m('a', 'salut', [file('x')]), m('b')];
  assert.deepEqual(parseQueue(serializeQueue(q)), q);
  assert.deepEqual(parseQueue('pas du json'), []);
  assert.deepEqual(parseQueue('{"a":1}'), []);
  assert.deepEqual(parseQueue(null), []);
  assert.deepEqual(parseQueue(JSON.stringify([{ id: 1 }, { id: 'ok', text: 'oui', files: [{ path: 3 }] }])), [
    { id: 'ok', text: 'oui', files: [] },
  ]);
});
