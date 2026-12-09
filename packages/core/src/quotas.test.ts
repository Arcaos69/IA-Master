import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { QuotaReading } from './database.ts';
import { bestClaudeAccount, formatDuration, summarizeUsage, usageSource, viewQuota } from './quotas.ts';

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

test('summarizeUsage : totaux par source, la plus gourmande d’abord, période respectée', () => {
  const at = '2026-12-09T10:00:00Z';
  const { lines, totalUsd } = summarizeUsage(
    [
      { created_at: at, model: 'opus', chat_kind: 'master', usage: { input_tokens: 100, output_tokens: 10, cost_usd: 2 } },
      { created_at: at, model: 'sonnet', chat_kind: 'master', usage: { cost_usd: 0.5 } },
      { created_at: at, model: 'sonnet', chat_kind: 'worker', usage: { output_tokens: 5, cost_usd: 1.5 } },
      { created_at: at, model: 'sonnet', chat_kind: 'worker', usage: { cost_usd: 4 } },
      { created_at: at, model: 'haiku', chat_kind: 'free', usage: null },
      { created_at: '2026-12-01T10:00:00Z', model: 'opus', chat_kind: 'master', usage: { cost_usd: 100 } },
    ],
    Date.parse('2026-12-08T00:00:00Z'),
  );
  assert.equal(totalUsd, 8);
  assert.deepEqual(lines.map((l) => [l.source, l.replies, l.costUsd, l.share]), [
    ['chantier', 2, 5.5, 0.6875],
    ['master', 1, 2, 0.25],
    ['master_auto', 1, 0.5, 0.0625],
  ]);
  assert.equal(lines[1].inputTokens, 100);
  assert.equal(usageSource({ model: 'opus', chat_kind: 'pilot' }), 'discussion');
});
