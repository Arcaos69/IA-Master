import assert from 'node:assert/strict';
import { test } from 'node:test';

import { retryDelay } from './retry-delay.ts';

test('le délai part de 2 s et double à chaque échec', () => {
  assert.deepEqual([1, 2, 3, 4].map(retryDelay), [2000, 4000, 8000, 16000]);
});

test('le délai reste plafonné à 30 s', () => {
  assert.equal(retryDelay(5), 30000);
  assert.equal(retryDelay(10_000), 30000);
});

test('jamais moins de 2 s', () => {
  assert.equal(retryDelay(0), 2000);
});
