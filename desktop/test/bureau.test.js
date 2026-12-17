const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join, posix, win32 } = require('node:path');
const { test } = require('node:test');

const { contextMenu } = require('../src/menus');
const { mimeType, resolveRequest, routingConfig, safePath } = require('../src/routes');
const { isAppUrl, isExternalUrl, isPermissionAllowed } = require('../src/security');
const { windowBounds } = require('../src/window-state');

const config = routingConfig(JSON.parse(readFileSync(join(__dirname, '..', '..', 'vercel.json'), 'utf8')));

const files = new Set(
  [
    'index.html',
    '+not-found.html',
    'projets.html',
    'projets/[id].html',
    'projets/nouveau.html',
    'projets/tache/[taskId].html',
    'projets/tache/[taskId]/outils.html',
    'atelier/discussions.html',
    'atelier/discussions/[id].html',
    '_expo/static/js/web/entry.js',
  ].map((f) => `/web/${f}`),
);
const resolve = (pathname) => resolveRequest(config, '/web', pathname, (f) => files.has(f), posix);
const page = (file) => ({ status: 200, file: `/web/${file}` });

test('pages, fichiers et réécritures de vercel.json', () => {
  assert.deepEqual(resolve('/'), page('index.html'));
  assert.deepEqual(resolve('/projets'), page('projets.html'));
  assert.deepEqual(resolve('/_expo/static/js/web/entry.js'), page('_expo/static/js/web/entry.js'));
  assert.deepEqual(resolve('/projets/abc'), page('projets/[id].html'));
  assert.deepEqual(resolve('/projets/tache/42'), page('projets/tache/[taskId].html'));
  assert.deepEqual(resolve('/projets/tache/42/outils'), page('projets/tache/[taskId]/outils.html'));
  assert.deepEqual(resolve('/atelier/discussions/9'), page('atelier/discussions/[id].html'));
  // Comme Vercel : un fichier existant passe avant une réécriture.
  assert.deepEqual(resolve('/projets/nouveau'), page('projets/nouveau.html'));
});

test('redirections, cleanUrls et page introuvable', () => {
  assert.deepEqual(resolve('/discussions'), { status: 307, location: '/atelier/discussions' });
  assert.deepEqual(resolve('/discussions/9'), { status: 307, location: '/atelier/discussions/9' });
  assert.deepEqual(resolve('/projets.html'), { status: 308, location: '/projets' });
  assert.deepEqual(resolve('/index.html'), { status: 308, location: '/' });
  assert.deepEqual(resolve('/nulle/part'), { status: 404, file: '/web/+not-found.html' });
});

test('impossible de sortir du dossier de l’export', () => {
  for (const bad of ['/../secret', '/%2e%2e/secret', '/a/..%2f..%2fsecret', '/..%5csecret', '/C:/Windows', '/%00', '/%E0']) {
    assert.deepEqual(resolve(bad), { status: 400 }, bad);
    assert.equal(safePath('C:\\app\\web', bad, win32), null, bad);
  }
  assert.equal(safePath('C:\\app\\web', '//serveur/partage', win32), 'C:\\app\\web\\serveur\\partage');
  assert.equal(safePath('/web', '/etc/passwd', posix), '/web/etc/passwd');
});

test('une règle de vercel.json inconnue arrête le build', () => {
  assert.throws(() => routingConfig({ rewrites: [{ source: '/(.*)', destination: '/index' }] }));
  assert.throws(() => routingConfig({ redirects: [{ source: '/a/:b*', destination: '/c' }] }));
  assert.throws(() => routingConfig({ rewrites: [{ source: '/a/:b', destination: 'https://ailleurs.example/:b' }] }));
  assert.deepEqual(config.rewrites.filter((r) => r.source.startsWith('/supabase/')), []);
});

test('types MIME', () => {
  assert.equal(mimeType('a.js'), 'text/javascript; charset=utf-8');
  assert.equal(mimeType('a.TTF'), 'font/ttf');
  assert.equal(mimeType('a.inconnu'), 'application/octet-stream');
});

test('navigation et permissions', () => {
  assert.ok(isAppUrl('app://ia-master/projets'));
  assert.ok(!isAppUrl('app://autre/projets'));
  assert.ok(!isAppUrl('https://ia-master/'));
  assert.ok(isExternalUrl('https://github.com'));
  assert.ok(isExternalUrl('mailto:a@b.fr'));
  for (const url of ['http://a.fr', 'file:///C:/x', 'javascript:alert(1)', 'ms-settings:', 'pas une adresse']) {
    assert.ok(!isExternalUrl(url), url);
  }
  assert.ok(isPermissionAllowed('clipboard-sanitized-write', 'app://ia-master'));
  assert.ok(!isPermissionAllowed('media', 'app://ia-master'));
  // Micro de la dictée : audio seulement, et seulement pour la page de l'app.
  assert.ok(isPermissionAllowed('media', 'app://ia-master/', { mediaTypes: ['audio'] }));
  assert.ok(isPermissionAllowed('media', 'app://ia-master/', { mediaType: 'audio' })); // vérification
  assert.ok(!isPermissionAllowed('media', 'app://ia-master/', { mediaTypes: ['video'] }));
  assert.ok(!isPermissionAllowed('media', 'app://ia-master/', { mediaTypes: ['audio', 'video'] }));
  assert.ok(!isPermissionAllowed('media', 'app://ia-master/', { mediaType: 'video' }));
  assert.ok(!isPermissionAllowed('media', 'app://ia-master/', { mediaType: 'unknown' }));
  assert.ok(!isPermissionAllowed('media', 'app://ia-master/', { mediaTypes: [] }));
  assert.ok(!isPermissionAllowed('media', 'https://exemple.fr/', { mediaTypes: ['audio'] }));
  assert.ok(!isPermissionAllowed('media', 'app://autre/', { mediaTypes: ['audio'] }));
  assert.ok(isPermissionAllowed('notifications', 'app://ia-master/'));
  assert.ok(!isPermissionAllowed('notifications', 'https://exemple.fr'));
  assert.ok(!isPermissionAllowed('clipboard-read', 'https://exemple.fr'));
});

const screen1 = { x: 0, y: 0, width: 1920, height: 1040 };
const screen2 = { x: 1920, y: 0, width: 1920, height: 1040 };

test('fenêtre : taille de départ centrée', () => {
  assert.deepEqual(windowBounds(null, [screen1]), {
    x: 320,
    y: 90,
    width: 1280,
    height: 860,
    minWidth: 400,
    minHeight: 600,
    maximized: false,
  });
});

test('fenêtre : position retenue, puis corrigée si l’écran a disparu', () => {
  const saved = { x: 2100, y: 50, width: 900, height: 700, maximized: true };
  const kept = windowBounds(saved, [screen1, screen2]);
  assert.deepEqual([kept.x, kept.y, kept.width, kept.height, kept.maximized], [2100, 50, 900, 700, true]);
  const moved = windowBounds(saved, [screen1]);
  assert.deepEqual([moved.x, moved.y, moved.width, moved.height], [510, 170, 900, 700]);
  // Barre de titre au-dessus de l'écran : on recentre.
  assert.equal(windowBounds({ ...saved, x: 100, y: -300 }, [screen1]).y, 170);
});

test('fenêtre : petit écran et fichier abîmé', () => {
  const small = windowBounds({ x: 'a' }, [{ x: 0, y: 0, width: 910, height: 480 }]);
  assert.deepEqual([small.width, small.height, small.minHeight], [910, 480, 480]);
});

test('clic droit', () => {
  const roles = (params) => contextMenu(params).map((i) => i.role).filter(Boolean);
  assert.deepEqual(roles({ isEditable: true, editFlags: {} }), ['cut', 'copy', 'paste', 'selectAll']);
  assert.deepEqual(roles({ isEditable: false, selectionText: 'a' }), ['copy', 'selectAll']);
  assert.deepEqual(roles({ isEditable: false, selectionText: '  ' }), []);
});
