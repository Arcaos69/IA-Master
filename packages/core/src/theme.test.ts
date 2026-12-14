import assert from 'node:assert/strict';
import { test } from 'node:test';

import { parseThemePreference, resolveScheme, THEME_PREFERENCES, THEME_STORAGE_KEY } from './theme.ts';

test('parseThemePreference : valeurs connues gardées, le reste donne « system »', () => {
  for (const p of THEME_PREFERENCES) assert.equal(parseThemePreference(p), p);
  for (const bad of [null, undefined, '', 'Dark', 'auto', 'sombre', 42, {}, ' dark']) {
    assert.equal(parseThemePreference(bad), 'system');
  }
});

test('resolveScheme : un choix explicite l’emporte sur l’appareil', () => {
  assert.equal(resolveScheme('light', 'dark'), 'light');
  assert.equal(resolveScheme('dark', 'light'), 'dark');
  assert.equal(resolveScheme('dark', null), 'dark');
});

test('resolveScheme : « system » suit l’appareil, clair par défaut', () => {
  assert.equal(resolveScheme('system', 'dark'), 'dark');
  assert.equal(resolveScheme('system', 'light'), 'light');
  assert.equal(resolveScheme('system', null), 'light');
  assert.equal(resolveScheme('system', undefined), 'light');
  assert.equal(resolveScheme('system', 'unspecified'), 'light');
});

test('clé de stockage stable', () => {
  assert.equal(THEME_STORAGE_KEY, 'ia-master:apparence');
});
