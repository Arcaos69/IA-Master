import assert from 'node:assert/strict';
import { test } from 'node:test';

import { attachmentKind, attachmentPath, attachmentProblem, attachmentsInstruction, formatSize, safeFileName } from './attachments.ts';

test('pièces jointes : formats reconnus', () => {
  assert.equal(attachmentKind('Photo.JPG'), 'image');
  assert.equal(attachmentKind('scan', 'image/webp'), 'image');
  assert.equal(attachmentKind('devis.pdf'), 'pdf');
  assert.equal(attachmentKind('notes.md'), 'text');
  assert.equal(attachmentKind('data', 'text/csv'), 'text');
  assert.equal(attachmentKind('tableau.xlsx'), null);
  assert.equal(attachmentKind('photo.heic', 'image/heic'), null);
});

test('pièces jointes : refus explicites', () => {
  assert.equal(attachmentProblem('a.png', 'image/png', 1000), null);
  assert.match(attachmentProblem('a.docx', '', 1000)!, /format non pris en charge/);
  assert.match(attachmentProblem('a.pdf', 'application/pdf', 21 * 1024 * 1024)!, /20 Mo/);
  assert.match(attachmentProblem('a.txt', 'text/plain', 0)!, /vide/);
});

test('pièces jointes : noms et chemins sûrs', () => {
  assert.equal(safeFileName('Facture été 2026 (copie).PDF'), 'Facture-ete-2026-copie.pdf');
  assert.equal(safeFileName('../../etc/passwd'), 'etc-passwd');
  assert.equal(safeFileName('…'), 'fichier');
  assert.equal(attachmentPath('u', 'c', 'Ma photo.jpg', '123'), 'u/c/123-Ma-photo.jpg');
  assert.equal(formatSize(340 * 1024), '340 Ko');
  assert.equal(formatSize(2.4 * 1024 * 1024), '2,4 Mo');
});

test('pièces jointes : consigne donnée à l’IA', () => {
  assert.equal(attachmentsInstruction([]), '');
  const s = attachmentsInstruction([
    { localPath: 'fichiers-joints/1-photo.jpg', name: 'photo.jpg', type: 'image/jpeg' },
    { localPath: 'fichiers-joints/2-devis.pdf', name: 'devis.pdf', type: 'application/pdf' },
  ]);
  assert.match(s, /2 fichiers/);
  assert.match(s, /fichiers-joints\/1-photo\.jpg \(image/);
  assert.match(s, /\(PDF/);
  assert.match(s, /outil de lecture/);
});
