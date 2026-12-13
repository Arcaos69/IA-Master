import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  fileDescription,
  formatFileSize,
  localAsMessage,
  matchLocals,
  maxPhotoWidth,
  photoGrid,
  photoSize,
  shortenFileName,
  type LocalSend,
} from './message-media.ts';

const att = (path: string) => ({ path, name: path, type: 'image/png', size: 10 });
const real = (id: string, content: string, at: string, attachments = [] as ReturnType<typeof att>[]) => ({
  id,
  chat_id: 'c1',
  role: 'user' as const,
  content,
  created_at: at,
  attachments,
});
const local = (id: string, content: string, after: LocalSend['after'] = null, attachments = [] as ReturnType<typeof att>[]): LocalSend => ({
  id,
  chatId: 'c1',
  content,
  attachments,
  after,
});

describe('matchLocals', () => {
  it('reconnaît le vrai message (même texte, après le dernier connu)', () => {
    const after = { id: 'a', created_at: '2026-01-01T10:00:00.000Z', role: 'assistant' as const };
    const m = matchLocals([real('r1', 'Bonjour', '2026-01-01T10:00:05.000Z')], [local('l1', 'Bonjour', after)]);
    assert.equal(m.get('r1'), 'l1');
  });

  it('ignore un ancien message identique', () => {
    const after = { id: 'a', created_at: '2026-01-01T10:00:00.000Z', role: 'assistant' as const };
    const m = matchLocals([real('old', 'ok', '2026-01-01T09:00:00.000Z')], [local('l1', 'ok', after)]);
    assert.equal(m.size, 0);
  });

  it('deux « ok » à la suite restent deux messages', () => {
    const msgs = [real('r1', 'ok', '2026-01-01T10:00:01.000Z'), real('r2', 'ok', '2026-01-01T10:00:02.000Z')];
    const m = matchLocals(msgs, [local('l1', 'ok'), local('l2', 'ok')]);
    assert.equal(m.get('r1'), 'l1');
    assert.equal(m.get('r2'), 'l2');
  });

  it('un seul vrai message ne remplace qu’un local', () => {
    const m = matchLocals([real('r1', 'ok', '2026-01-01T10:00:01.000Z')], [local('l1', 'ok'), local('l2', 'ok')]);
    assert.equal(m.size, 1);
    assert.equal(m.get('r1'), 'l1');
  });

  it('compare les pièces jointes et ignore les espaces autour du texte', () => {
    const files = [att('a.png'), att('b.png')];
    const ok = matchLocals([real('r1', 'photo', '2026-01-01T10:00:01.000Z', [att('b.png'), att('a.png')])], [local('l1', ' photo ', null, files)]);
    assert.equal(ok.get('r1'), 'l1');
    const ko = matchLocals([real('r1', 'photo', '2026-01-01T10:00:01.000Z', [att('a.png')])], [local('l1', 'photo', null, files)]);
    assert.equal(ko.size, 0);
  });

  it('ne reconnaît pas un message d’une autre conversation ou de l’IA', () => {
    const other = { ...real('r1', 'ok', '2026-01-01T10:00:01.000Z'), chat_id: 'c2' };
    const ai = { ...real('r2', 'ok', '2026-01-01T10:00:02.000Z'), role: 'assistant' as const };
    assert.equal(matchLocals([other, ai], [local('l1', 'ok')]).size, 0);
  });
});

describe('localAsMessage', () => {
  it('donne un message d’Antoine terminé avec les pièces jointes', () => {
    const m = localAsMessage(local('l1', 'Salut', null, [att('a.png')]), '2026-01-01T10:00:00.000Z');
    assert.equal(m.role, 'user');
    assert.equal(m.id, 'l1');
    assert.equal(m.attachments.length, 1);
  });
});

describe('photoGrid', () => {
  it('une photo : grande', () => assert.deepEqual(photoGrid(1), { columns: 1, shown: 1, extra: 0, lastSpansRow: false }));
  it('deux photos : deux colonnes', () => assert.deepEqual(photoGrid(2), { columns: 2, shown: 2, extra: 0, lastSpansRow: false }));
  it('trois photos : la dernière occupe la rangée', () => assert.deepEqual(photoGrid(3), { columns: 2, shown: 3, extra: 0, lastSpansRow: true }));
  it('quatre photos', () => assert.deepEqual(photoGrid(4), { columns: 2, shown: 4, extra: 0, lastSpansRow: false }));
  it('cinq photos : quatre visibles puis +1', () => assert.deepEqual(photoGrid(5), { columns: 2, shown: 4, extra: 1, lastSpansRow: false }));
  it('dix photos : +6', () => assert.equal(photoGrid(10).extra, 6));
  it('zéro', () => assert.equal(photoGrid(0).shown, 0));
});

describe('maxPhotoWidth', () => {
  it('240 sur téléphone, 320 sur ordinateur', () => {
    assert.equal(maxPhotoWidth(390), 240);
    assert.equal(maxPhotoWidth(1280), 320);
  });
  it('jamais plus que la place', () => assert.equal(maxPhotoWidth(280), 224));
});

describe('photoSize', () => {
  it('respecte les proportions', () => assert.deepEqual(photoSize(4000, 3000, 240), { width: 240, height: 180 }));
  it('photo verticale', () => assert.deepEqual(photoSize(3000, 4000, 240), { width: 240, height: 320 }));
  it('borne une tour', () => assert.equal(photoSize(100, 1000, 240).height, Math.round(photoSize(100, 1000, 240).width * 1.4)));
  it('borne un panorama', () => assert.equal(photoSize(4000, 400, 240).height, 96));
  it('ne dépasse pas la largeur d’origine', () => assert.equal(photoSize(200, 100, 320).width, 200));
  it('dimensions inconnues : 4/3', () => assert.deepEqual(photoSize(null, null, 240), { width: 240, height: 180 }));
});

describe('formatFileSize', () => {
  it('octets', () => assert.equal(formatFileSize(512), '512 o'));
  it('Ko', () => {
    assert.equal(formatFileSize(1024), '1 Ko');
    assert.equal(formatFileSize(340 * 1024), '340 Ko');
  });
  it('Mo avec virgule', () => {
    assert.equal(formatFileSize(1.2 * 1024 * 1024), '1,2 Mo');
    assert.equal(formatFileSize(5 * 1024 * 1024), '5 Mo');
  });
  it('Go', () => assert.equal(formatFileSize(2.5 * 1024 ** 3), '2,5 Go'));
  it('négatif', () => assert.equal(formatFileSize(-4), '0 o'));
});

describe('fileDescription et shortenFileName', () => {
  it('PDF · 1,2 Mo', () => assert.equal(fileDescription('rapport.pdf', 'application/pdf', Math.round(1.2 * 1024 * 1024)), 'PDF · 1,2 Mo'));
  it('extension en majuscules', () => assert.equal(fileDescription('notes.csv', 'text/csv', 2048), 'CSV · 2 Ko'));
  it('nom court inchangé', () => assert.equal(shortenFileName('a.pdf'), 'a.pdf'));
  it('nom long coupé en gardant l’extension', () => {
    const s = shortenFileName('rapport-trimestriel-2026-version-finale.pdf', 24);
    assert.ok(s.length <= 24, s);
    assert.ok(s.endsWith('.pdf'), s);
    assert.ok(s.includes('…'), s);
  });
});
