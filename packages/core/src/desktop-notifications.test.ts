import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  type DesktopChange,
  detectDesktopEvent,
  emptyDesktopSeen,
  pruneDesktopSeen,
  shouldShowDesktopNotification,
} from './desktop-notifications.ts';

const task = (eventType: 'INSERT' | 'UPDATE' | 'DELETE', row: Record<string, string>): DesktopChange => ({
  table: 'tasks',
  eventType,
  row: { id: 't1', ...row },
});
const message = (eventType: 'INSERT' | 'UPDATE' | 'DELETE', row: Record<string, unknown>): DesktopChange => ({
  table: 'chat_messages',
  eventType,
  row: { id: 'm1', ...row },
});

test('chantier : à relire, échec et fusion sont détectés une seule fois par changement', () => {
  const seen = emptyDesktopSeen();
  seen.tasks.t1 = { status: 'doing', run_state: 'running' };

  const review = detectDesktopEvent(seen, task('UPDATE', { status: 'review', run_state: 'review', updated_at: 'a' }));
  assert.deepEqual(review, { kind: 'review', id: 't1', key: 'review:t1:a' });
  // Même état reçu de nouveau (autre colonne modifiée) : rien.
  assert.equal(detectDesktopEvent(seen, task('UPDATE', { status: 'review', run_state: 'review', updated_at: 'b' })), null);

  const merged = detectDesktopEvent(seen, task('UPDATE', { status: 'done', run_state: 'merged', updated_at: 'c' }));
  assert.equal(merged?.kind, 'merged');

  seen.tasks.t2 = { status: 'doing', run_state: 'running' };
  const failed = detectDesktopEvent(seen, {
    table: 'tasks',
    eventType: 'UPDATE',
    row: { id: 't2', status: 'review', run_state: 'failed', updated_at: 'd' },
  });
  assert.equal(failed?.kind, 'failed');
});

test('chantier jamais vu : aucune notification (pas d’avalanche au démarrage)', () => {
  const seen = emptyDesktopSeen();
  assert.equal(detectDesktopEvent(seen, task('UPDATE', { status: 'review', run_state: 'review' })), null);
  // Mais il est maintenant connu : le changement suivant compte.
  assert.equal(detectDesktopEvent(seen, task('UPDATE', { status: 'done', run_state: 'merged' }))?.kind, 'merged');
});

test('réponse : seulement quand une réponse suivie passe à « terminée »', () => {
  const seen = emptyDesktopSeen();
  // Réponse terminée jamais vue (ancienne ligne modifiée) : rien.
  assert.equal(detectDesktopEvent(seen, message('UPDATE', { role: 'assistant', status: 'done' })), null);

  seen.messages.m2 = 'running';
  const hit = detectDesktopEvent(seen, message('UPDATE', { id: 'm2', role: 'assistant', status: 'done' }));
  assert.deepEqual(hit, { kind: 'reply', id: 'm2', key: 'reply:m2' });
  assert.equal(detectDesktopEvent(seen, message('UPDATE', { id: 'm2', role: 'assistant', status: 'done' })), null);

  // Message créé en attente puis terminé.
  detectDesktopEvent(seen, message('INSERT', { id: 'm3', role: 'assistant', status: 'pending' }));
  assert.equal(detectDesktopEvent(seen, message('UPDATE', { id: 'm3', role: 'assistant', status: 'running' })), null);
  assert.equal(detectDesktopEvent(seen, message('UPDATE', { id: 'm3', role: 'assistant', status: 'done' }))?.kind, 'reply');

  // Message d'Antoine, réponse annulée : rien.
  assert.equal(detectDesktopEvent(seen, message('UPDATE', { id: 'm4', role: 'user', status: 'done' })), null);
  seen.messages.m5 = 'running';
  assert.equal(detectDesktopEvent(seen, message('UPDATE', { id: 'm5', role: 'assistant', status: 'cancelled' })), null);
});

test('rapport : seulement à l’insertion, avec son chantier', () => {
  const seen = emptyDesktopSeen();
  const hit = detectDesktopEvent(seen, message('INSERT', { id: 'r1', role: 'user', kind: 'report', chantier_id: 't9' }));
  assert.deepEqual(hit, { kind: 'report', id: 't9', key: 'report:r1' });
  assert.equal(detectDesktopEvent(seen, message('UPDATE', { id: 'r1', role: 'user', kind: 'report', chantier_id: 't9' })), null);
  assert.equal(detectDesktopEvent(seen, message('INSERT', { id: 'r2', role: 'user', kind: 'report', chantier_id: null })), null);
  assert.equal(detectDesktopEvent(seen, message('INSERT', { id: 'r3', role: 'user', kind: 'text' })), null);
});

test('mémoire : suppression et nettoyage', () => {
  const seen = emptyDesktopSeen();
  seen.tasks.t1 = { status: 'todo' };
  detectDesktopEvent(seen, task('DELETE', {}));
  assert.equal('t1' in seen.tasks, false);

  seen.messages = { a: 'done', b: 'running', c: 'done' };
  pruneDesktopSeen(seen, 2);
  assert.deepEqual(seen.messages, { b: 'running' });
});

test('affichage : réglages ouverts et fenêtre qui n’a pas le focus', () => {
  const base = { deviceEnabled: true, typeEnabled: true, windowFocused: false, windowHidden: false };
  assert.equal(shouldShowDesktopNotification(base), true);
  assert.equal(shouldShowDesktopNotification({ ...base, windowFocused: true }), false);
  // Fenêtre réduite : elle garde parfois le focus logique mais n'est plus visible.
  assert.equal(shouldShowDesktopNotification({ ...base, windowFocused: true, windowHidden: true }), true);
  assert.equal(shouldShowDesktopNotification({ ...base, deviceEnabled: false }), false);
  assert.equal(shouldShowDesktopNotification({ ...base, typeEnabled: false }), false);
});
