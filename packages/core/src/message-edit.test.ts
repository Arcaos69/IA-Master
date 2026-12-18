import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { ChatMessage } from './database.ts';
import { canEditMessage, canSendEdit, editNotices, hasReplyInProgress, messagesRemovedByEdit } from './message-edit.ts';

const msg = (id: string, at: string, over: Partial<ChatMessage> = {}) =>
  ({ id, created_at: `2026-12-18T10:00:0${at}Z`, role: 'user', kind: 'text', status: 'done', ...over }) as ChatMessage;

const history = [
  msg('a', '1'),
  msg('b', '2', { role: 'assistant' }),
  msg('c', '3'),
  msg('d', '4', { role: 'assistant' }),
];

test('un message d’Antoine d’une discussion libre ou du Master est modifiable', () => {
  assert.equal(canEditMessage({ kind: 'free' }, history[0], history), true);
  assert.equal(canEditMessage({ kind: 'master' }, history[2], history), true);
});

test('ni réponse de l’IA, ni message automatique, ni session de travail ou pilotage', () => {
  assert.equal(canEditMessage({ kind: 'free' }, history[1], history), false);
  assert.equal(canEditMessage({ kind: 'master' }, msg('r', '5', { kind: 'report' }), history), false);
  assert.equal(canEditMessage({ kind: 'master' }, msg('e', '5', { kind: 'event' }), history), false);
  assert.equal(canEditMessage({ kind: 'worker' }, history[0], history), false);
  assert.equal(canEditMessage({ kind: 'pilot' }, history[0], history), false);
});

test('pas de modification pendant qu’une réponse est en cours', () => {
  for (const status of ['pending', 'running', 'cancel_requested'] as const) {
    const busy = [...history, msg('x', '6', { role: 'assistant', status })];
    assert.equal(hasReplyInProgress(busy), true);
    assert.equal(canEditMessage({ kind: 'free' }, busy[0], busy), false);
  }
  const ended = [...history, msg('x', '6', { role: 'assistant', status: 'error' })];
  assert.equal(canEditMessage({ kind: 'free' }, ended[0], ended), true);
});

test('les messages retirés sont ceux qui viennent après, pas le message ni ceux d’avant', () => {
  assert.deepEqual(messagesRemovedByEdit(history, 'a').map((m) => m.id), ['b', 'c', 'd']);
  assert.deepEqual(messagesRemovedByEdit(history, 'c').map((m) => m.id), ['d']);
  assert.deepEqual(messagesRemovedByEdit(history, 'd'), []);
  assert.deepEqual(messagesRemovedByEdit(history, 'inconnu'), []);
});

test('à date égale, l’identifiant départage (comme le serveur)', () => {
  const same = [msg('m1', '1'), msg('m3', '1'), msg('m2', '1')];
  // Même date et même rôle : seul l’identifiant compte.
  assert.deepEqual(messagesRemovedByEdit(same, 'm1').map((m) => m.id).sort(), ['m2', 'm3']);
  assert.deepEqual(messagesRemovedByEdit(same, 'm3'), []);
});

test('phrases sous le champ : suite remplacée, Master prévenu', () => {
  assert.deepEqual(editNotices({ kind: 'free' }, 0), []);
  assert.deepEqual(editNotices({ kind: 'free' }, 2), ['Les messages qui suivent seront remplacés par une nouvelle réponse.']);
  assert.deepEqual(editNotices({ kind: 'master' }, 2), [
    'Les messages qui suivent seront remplacés par une nouvelle réponse.',
    'Les actions déjà faites (chantiers lancés, fusions…) ne sont pas annulées.',
  ]);
  assert.deepEqual(editNotices({ kind: 'master' }, 0), ['Les actions déjà faites (chantiers lancés, fusions…) ne sont pas annulées.']);
});

test('texte vide accepté seulement avec des pièces jointes', () => {
  assert.equal(canSendEdit('  ', 0), false);
  assert.equal(canSendEdit('', 1), true);
  assert.equal(canSendEdit('Salut', 0), true);
});
