import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { QuotaReading } from './database.ts';
import { bestClaudeAccount, formatDuration, viewQuota } from './quotas.ts';

const now = Date.parse('2026-12-09T10:00:00Z');
const at = (min: number) => new Date(now + min * 60000).toISOString();
const reading = (p: Partial<QuotaReading>): QuotaReading => ({
  id: 'q',
  owner_id: 'u',
  engine_id: 'e',
  profile_id: 'claude-1',
  tool: 'claude',
  window: 'five_hour',
  label: '5 heures',
  status: 'allowed',
  used_pct: null,
  resets_at: at(120),
  source: 'officiel',
  measured_at: at(-12),
  ...p,
});

test('lecture d’une mesure : jamais de chiffre inventé', () => {
  assert.deepEqual(viewQuota(reading({}), now), { state: 'ok', usedPct: null, resetsInMs: 120 * 60000, ageMs: 12 * 60000 });
  assert.equal(viewQuota(reading({ used_pct: 85 }), now).state, 'warning');
  assert.equal(viewQuota(reading({ status: 'rejected' }), now).state, 'full');
  assert.equal(viewQuota(reading({ status: null }), now).state, 'unknown');
  // Remise à zéro passée : la mesure ne vaut plus rien.
  assert.deepEqual(viewQuota(reading({ used_pct: 100, status: 'rejected', resets_at: at(-1) }), now).state, 'reset');
});

test('durées lisibles', () => {
  assert.equal(formatDuration(35 * 60000), '35 min');
  assert.equal(formatDuration(134 * 60000), '2 h 14');
  assert.equal(formatDuration((3 * 24 + 4) * 3600000), '3 j 4 h');
});

test('compte Claude conseillé : pas bloqué, puis le moins chargé', () => {
  const ids = ['claude-1', 'claude-2'];
  assert.equal(bestClaudeAccount([], ids, now), null);
  const r = [
    reading({ profile_id: 'claude-1', used_pct: 70 }),
    reading({ profile_id: 'claude-2', used_pct: 20 }),
  ];
  assert.equal(bestClaudeAccount(r, ids, now), 'claude-2');
  r[1] = reading({ profile_id: 'claude-2', status: 'rejected' });
  assert.equal(bestClaudeAccount(r, ids, now), 'claude-1');
  assert.equal(bestClaudeAccount([...r, reading({ profile_id: 'claude-1', status: 'rejected' })].slice(1), ids, now), null);
});
