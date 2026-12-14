import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  ACCEPTED_FILE_TYPES,
  ACCEPTED_MIME_TYPES,
  attachmentKind,
  attachmentPath,
  attachmentProblem,
  attachmentsInstruction,
  formatSize,
  officeFamily,
  safeFileName,
} from './attachments.ts';

test('pièces jointes : formats reconnus', () => {
  assert.equal(attachmentKind('Photo.JPG'), 'image');
  assert.equal(attachmentKind('scan', 'image/webp'), 'image');
  assert.equal(attachmentKind('devis.pdf'), 'pdf');
  assert.equal(attachmentKind('notes.md'), 'text');
  assert.equal(attachmentKind('data', 'text/csv'), 'text');
  assert.equal(attachmentKind('photo.heic', 'image/heic'), null);
  assert.equal(attachmentKind('archive.zip', 'application/zip'), null);
  assert.equal(attachmentKind('mise-en-forme.rtf'), 'text');
  assert.equal(attachmentKind('x', 'application/rtf'), 'text');
});

const OFFICE: [string, string, string][] = [
  ['docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'word'],
  ['odt', 'application/vnd.oasis.opendocument.text', 'word'],
  ['xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'excel'],
  ['xlsm', 'application/vnd.ms-excel.sheet.macroEnabled.12', 'excel'],
  ['xls', 'application/vnd.ms-excel', 'excel'],
  ['ods', 'application/vnd.oasis.opendocument.spreadsheet', 'excel'],
  ['pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation', 'powerpoint'],
  ['odp', 'application/vnd.oasis.opendocument.presentation', 'powerpoint'],
];

test('pièces jointes : Word, Excel et PowerPoint reconnus par extension et par type MIME', () => {
  for (const [ext, mime, family] of OFFICE) {
    assert.equal(attachmentKind(`Fichier.${ext.toUpperCase()}`), 'office', ext);
    assert.equal(attachmentKind('sans-extension', mime), 'office', mime);
    assert.equal(officeFamily(`f.${ext}`), family, ext);
    assert.equal(officeFamily('f', mime), family, mime);
    assert.equal(attachmentProblem(`f.${ext}`, mime, 1000), null, ext);
    assert.ok(ACCEPTED_FILE_TYPES.split(',').includes(`.${ext}`), `.${ext} proposé`);
    assert.ok(ACCEPTED_FILE_TYPES.split(',').includes(mime.toLowerCase()), `${mime} proposé`);
    assert.ok(ACCEPTED_MIME_TYPES.includes(mime.toLowerCase()), `${mime} proposé sur mobile`);
  }
  assert.equal(officeFamily('notes.txt'), null);
});

test('pièces jointes : anciens .doc et .ppt refusés avec un conseil', () => {
  assert.equal(attachmentKind('vieux.doc', 'application/msword'), null);
  assert.match(attachmentProblem('vieux.doc', '', 1000)!, /Enregistre-le en \.docx/);
  assert.match(attachmentProblem('x', 'application/msword', 1000)!, /\.docx/);
  assert.match(attachmentProblem('vieux.ppt', '', 1000)!, /Enregistre-le en \.pptx/);
  assert.match(attachmentProblem('x', 'application/vnd.ms-powerpoint', 1000)!, /\.pptx/);
});

test('pièces jointes : refus explicites', () => {
  assert.equal(attachmentProblem('a.png', 'image/png', 1000), null);
  assert.match(attachmentProblem('a.zip', '', 1000)!, /photos, PDF, textes, Word, Excel et PowerPoint/);
  assert.match(attachmentProblem('a.docx', '', 21 * 1024 * 1024)!, /20 Mo/);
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

test('pièces jointes : consigne pour Word, Excel et PowerPoint (fichier converti ou échec)', () => {
  const s = attachmentsInstruction([
    { localPath: 'fichiers-joints/1-note.docx', textPath: 'fichiers-joints/1-note.docx.md', name: 'Note.docx', type: '' },
    { localPath: 'fichiers-joints/2-budget.xlsx', textPath: 'fichiers-joints/2-budget.xlsx.md', name: 'budget.xlsx', type: '' },
    { localPath: 'fichiers-joints/3-pitch.pptx', textPath: 'fichiers-joints/3-pitch.pptx.md', name: 'pitch.pptx', type: '' },
    { localPath: 'fichiers-joints/4-casse.xlsx', name: 'casse.xlsx', type: '' },
  ]);
  assert.match(s, /- fichiers-joints\/1-note\.docx\.md \(Word converti en texte Markdown ; original : fichiers-joints\/1-note\.docx/);
  assert.match(s, /\(Excel converti/);
  assert.match(s, /\(PowerPoint converti/);
  assert.match(s, /- fichiers-joints\/4-casse\.xlsx \(Excel, .*la conversion en texte a échoué.*mot de passe/);
});
