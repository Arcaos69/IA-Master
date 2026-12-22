import assert from 'node:assert/strict';
import { test } from 'node:test';

import { keyboardGap } from './keyboard.ts';

test('clavier fermé : aucun décalage', () => {
  assert.equal(keyboardGap(null, 800), 0);
  assert.equal(keyboardGap(0, 800), 0);
});

test('clavier ouvert : ce que le clavier recouvre de la conversation', () => {
  // Écran de 850, barre de navigation de 48, clavier de 300 : son haut est à 850 - 48 - 300.
  assert.equal(keyboardGap(502, 850), 348);
  // Conversation posée au-dessus de la barre d'onglets : seul le reste est recouvert.
  assert.equal(keyboardGap(502, 722), 220);
});

test('jamais négatif', () => {
  assert.equal(keyboardGap(800, 722), 0);
});

test('valeurs invalides : pas de NaN', () => {
  assert.equal(keyboardGap(Number.NaN, 800), 0);
  assert.equal(keyboardGap(500, Number.NaN), 0);
});
