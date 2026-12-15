import assert from 'node:assert/strict';
import { test } from 'node:test';

import { draftKey, enterAction, messageCopyText, pastedFileName } from './composer.ts';

test('Entrée : envoyer, ou mettre en file d’attente avec Ctrl/Cmd ou pendant une réponse', () => {
  const idle = { active: false, sending: false };
  assert.equal(enterAction({ key: 'Enter', ...idle }), 'send');
  assert.equal(enterAction({ key: 'Enter', shift: true, ...idle }), 'none');
  assert.equal(enterAction({ key: 'Enter', ctrl: true, ...idle }), 'queue');
  assert.equal(enterAction({ key: 'Enter', meta: true, ...idle }), 'queue');
  assert.equal(enterAction({ key: 'Enter', ctrl: true, shift: true, ...idle }), 'none');
  assert.equal(enterAction({ key: 'Enter', active: true, sending: false }), 'queue');
  assert.equal(enterAction({ key: 'Enter', active: false, sending: true }), 'queue');
  assert.equal(enterAction({ key: 'a', ctrl: true, ...idle }), 'none');
});

test('fichier collé : nom de capture daté', () => {
  const now = new Date(2026, 11, 9, 14, 32);
  assert.equal(pastedFileName('', 'image/png', now), 'capture-2026-12-09-14h32.png');
  assert.equal(pastedFileName('image.png', 'image/png', now), 'capture-2026-12-09-14h32.png');
  assert.equal(pastedFileName('', 'image/jpeg', new Date(2026, 0, 5, 7, 4)), 'capture-2026-01-05-07h04.jpg');
  assert.equal(pastedFileName('devis.pdf', 'application/pdf', now), 'devis.pdf');
  assert.equal(pastedFileName('Ma photo.jpg', 'image/jpeg', now), 'Ma photo.jpg');
});

test('brouillon : une clé par discussion', () => {
  assert.notEqual(draftKey('a'), draftKey('b'));
  assert.match(draftKey('abc'), /abc$/);
});

test('copier un message : le Markdown tel quel, sinon les noms des fichiers', () => {
  assert.equal(messageCopyText({ content: '  Salut **toi**\n\n```ts\nx\n```  ' }), 'Salut **toi**\n\n```ts\nx\n```');
  assert.equal(messageCopyText({ content: '', attachments: [{ name: 'a.png' }, { name: 'b.pdf' }] }), 'a.png\nb.pdf');
  assert.equal(messageCopyText({ content: null }), '');
});
