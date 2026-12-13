import assert from 'node:assert/strict';
import { test } from 'node:test';

import { bottomInset } from './layout.ts';

test('Android : pas de marge de barre d’onglets en plus (déjà gérée par les onglets natifs)', () => {
  assert.equal(bottomInset('android', 80, 8), 8);
  assert.equal(bottomInset('android', 80, 48), 48);
});

test('iOS et autres : la marge de la barre est conservée', () => {
  assert.equal(bottomInset('ios', 50, 8), 58);
  assert.equal(bottomInset('web', 0, 8), 8);
});
