import assert from 'node:assert/strict';
import { test } from 'node:test';

import { KEEP_SELECTOR, shouldBlockMultiClick } from './text-zone.ts';

/** Fausse cible : `inside` dit si le sélecteur demandé (celui des zones à garder) trouve un ancêtre. */
const target = (inside: boolean) => ({
  seen: [] as string[],
  closest(selector: string) {
    this.seen.push(selector);
    return inside ? {} : null;
  },
});

test('un simple clic n’est jamais retenu', () => {
  assert.equal(shouldBlockMultiClick(1, target(false)), false);
  assert.equal(shouldBlockMultiClick(0, target(false)), false);
});

test('double et triple clic sur le vide : retenus', () => {
  const t = target(false);
  assert.equal(shouldBlockMultiClick(2, t), true);
  assert.equal(shouldBlockMultiClick(3, t), true);
  assert.deepEqual(t.seen, [KEEP_SELECTOR, KEEP_SELECTOR]);
});

test('double clic dans une bulle, un champ, un lien ou un bouton : laissé au navigateur', () => {
  assert.equal(shouldBlockMultiClick(2, target(true)), false);
});

test('pas de cible : rien à retenir', () => {
  assert.equal(shouldBlockMultiClick(2, null), false);
});

test('le sélecteur couvre bulle, saisie, lien et bouton', () => {
  for (const part of ['[data-bubble]', 'input', 'textarea', 'a', 'button', '[role="button"]', '[role="link"]']) {
    assert.ok(KEEP_SELECTOR.split(',').includes(part), part);
  }
});
