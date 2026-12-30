import assert from 'node:assert/strict';
import { test } from 'node:test';

import { angleDeg } from './angle.ts';

/** Ce que Reanimated accepte : un nombre décimal simple suivi de « deg ». */
const ANGLE = /^-?\d+(\.\d{1,3})?deg$/;

test('zéro et restes de calcul donnent « 0deg »', () => {
  for (const value of [0, -0, Math.sin(Math.PI) * 2.5, Math.sin(2 * Math.PI) * 22, -1e-16, -0.0004, 1e-7]) {
    assert.equal(angleDeg(value), '0deg');
  }
});

test('les valeurs normales sont gardées, à 3 décimales', () => {
  assert.equal(angleDeg(14), '14deg');
  assert.equal(angleDeg(-62), '-62deg');
  assert.equal(angleDeg(2.5), '2.5deg');
  assert.equal(angleDeg(-1.23456), '-1.235deg');
  assert.equal(angleDeg(0.001), '0.001deg');
  assert.equal(angleDeg(720), '720deg');
});

test('une valeur non finie ou démesurée donne « 0deg »', () => {
  for (const value of [NaN, Infinity, -Infinity, 1e21, -1e308]) assert.equal(angleDeg(value), '0deg');
});

test('aucune notation scientifique sur les 17 instants d’un cycle', () => {
  for (const amplitude of [2.5, 22]) {
    for (let i = 0; i <= 16; i++) assert.match(angleDeg(Math.sin((i / 16) * Math.PI * 2) * amplitude), ANGLE);
  }
});
