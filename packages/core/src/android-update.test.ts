import assert from 'node:assert/strict';
import { test } from 'node:test';

import { isAndroidUpdateAvailable, parseAndroidRelease } from './android-update.ts';

const release = { versionCode: 42, version: '1.0.42', date: '2026-12-12T10:00:00Z' };

test('lit un version.json correct', () => {
  assert.deepEqual(parseAndroidRelease(release), release);
});

test('accepte un numéro écrit en texte et complète les champs manquants', () => {
  assert.deepEqual(parseAndroidRelease({ versionCode: '7' }), { versionCode: 7, version: '7', date: '' });
});

test('refuse ce qui n’est pas un version.json', () => {
  for (const bad of [null, undefined, 'x', 3, [], {}, { versionCode: 0 }, { versionCode: -1 }, { versionCode: 1.5 }, { versionCode: 'abc' }, { versionCode: NaN }]) {
    assert.equal(parseAndroidRelease(bad), null, JSON.stringify(bad));
  }
});

test('propose la mise à jour seulement si la version annoncée est plus récente', () => {
  assert.equal(isAndroidUpdateAvailable(41, release), true);
  assert.equal(isAndroidUpdateAvailable(42, release), false);
  assert.equal(isAndroidUpdateAvailable(43, release), false);
});

test('ne propose rien sans information fiable', () => {
  assert.equal(isAndroidUpdateAvailable(null, release), false);
  assert.equal(isAndroidUpdateAvailable(undefined, release), false);
  assert.equal(isAndroidUpdateAvailable(0, release), false);
  assert.equal(isAndroidUpdateAvailable(NaN, release), false);
  assert.equal(isAndroidUpdateAvailable(1, null), false);
});
