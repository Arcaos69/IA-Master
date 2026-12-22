import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createScreenCache } from './screen-cache.ts';

test('garde les données d’un compte connecté', () => {
  const cache = createScreenCache();
  cache.setOwner('a');
  cache.set('projects', [1], cache.ticket());
  assert.deepEqual(cache.get('projects'), [1]);
  cache.setOwner('a');
  assert.deepEqual(cache.get('projects'), [1]);
});

test('efface tout à la déconnexion et au changement de compte', () => {
  const cache = createScreenCache();
  cache.setOwner('a');
  cache.set('projects', [1], cache.ticket());
  cache.setOwner(null);
  assert.equal(cache.get('projects'), null);
  cache.setOwner('b');
  assert.equal(cache.get('projects'), null);
});

test('une réponse arrivée après un changement de compte est ignorée', () => {
  const cache = createScreenCache();
  cache.setOwner('a');
  const late = cache.ticket();
  cache.setOwner('b');
  cache.set('projects', ['de a'], late);
  assert.equal(cache.get('projects'), null);
});

test('sans compte connecté, rien n’est gardé', () => {
  const cache = createScreenCache();
  cache.set('projects', [1], cache.ticket());
  assert.equal(cache.get('projects'), null);
});
