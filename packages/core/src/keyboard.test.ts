import assert from 'node:assert/strict';
import { test } from 'node:test';

import { keyboardGap } from './keyboard.ts';

test('clavier fermé : aucun décalage', () => {
  assert.equal(keyboardGap(0, 80), 0);
  assert.equal(keyboardGap(-5, 80), 0);
});

test('clavier ouvert : hauteur moins ce qui sépare déjà du bas de l’écran', () => {
  assert.equal(keyboardGap(300, 80), 220);
  assert.equal(keyboardGap(300, 0), 300);
});

test('jamais négatif', () => {
  assert.equal(keyboardGap(50, 80), 0);
  assert.equal(keyboardGap(300, -20), 300);
});

test('valeurs invalides : pas de NaN', () => {
  assert.equal(keyboardGap(Number.NaN, 80), 0);
  assert.equal(keyboardGap(300, Number.NaN), 300);
});
