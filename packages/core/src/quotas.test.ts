import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { QuotaReading } from './database.ts';
import {
  adviseClaudeAccount,
  bestClaudeAccount,
  CLAUDE_SWITCH_SETTINGS,
  claudeFiveHourPct,
  claudeFullestWindow,
  createWeekPace,
  claudeUsageLine,
  decideClaudeAccount,
  formatDuration,
  formatParisClock,
  resumeNotice,
  steerClaudeAccount,
  summarizeUsage,
  switchNotice,
  switchThreshold,
  usageSource,
  viewQuota,
} from './quotas.ts';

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

// ---------------------------------------------------------------------------
// decideClaudeAccount
// ---------------------------------------------------------------------------

const IDS = ['claude-1', 'claude-2'];
const five = (profile_id: string, used_pct: number | null, resetInMin = 120, extra: Partial<QuotaReading> = {}) =>
  reading({ profile_id, used_pct, resets_at: at(resetInMin), ...extra });

test('bascule : assez de quota, on continue', () => {
  assert.deepEqual(decideClaudeAccount([five('claude-1', 60), five('claude-2', 10)], IDS, 'claude-1', now), { action: 'continuer' });
  // Pile à la limite basse : 89 % utilisés = 11 % restants, on continue ; 90 % = 10 % restants, on agit.
  assert.deepEqual(decideClaudeAccount([five('claude-1', 89)], IDS, 'claude-1', now), { action: 'continuer' });
  assert.equal(decideClaudeAccount([five('claude-1', 90), five('claude-2', 10)], IDS, 'claude-1', now).action, 'basculer');
});

test('bascule : bas mais la remise à zéro est proche, un autre compte libre : on bascule quand même', () => {
  // Claude 1 à 92 % sur 5 h, remise à zéro dans 12 min ; Claude 2 à 17 % : on part sur Claude 2.
  assert.deepEqual(decideClaudeAccount([five('claude-1', 92, 12), five('claude-2', 17)], IDS, 'claude-1', now), { action: 'basculer', vers: 'claude-2' });
  assert.equal(decideClaudeAccount([five('claude-1', 95, 20), five('claude-2', 10)], IDS, 'claude-1', now).action, 'basculer');
  assert.equal(decideClaudeAccount([five('claude-1', 95, 30), five('claude-2', 10)], IDS, 'claude-1', now).action, 'basculer');
  // Claude 1 bloqué, Claude 2 sans mesure : on bascule vers Claude 2.
  assert.deepEqual(decideClaudeAccount([five('claude-1', 92, 12)], IDS, 'claude-1', now), { action: 'basculer', vers: 'claude-2' });
});

test('bascule : les deux comptes à 92 %, remises à zéro dans 12 et 40 min : reprise sur le premier', () => {
  const r = [five('claude-1', 92, 12), five('claude-2', 92, 40)];
  assert.deepEqual(decideClaudeAccount(r, IDS, 'claude-1', now), { action: 'programmer', compte: 'claude-1', a: new Date(now + 13 * 60000) });
  assert.deepEqual(decideClaudeAccount(r, IDS, 'claude-2', now), { action: 'programmer', compte: 'claude-1', a: new Date(now + 13 * 60000) });
});

test('bascule : bas, remise à zéro lointaine, un autre compte est libre', () => {
  const r = [five('claude-1', 92, 180), five('claude-2', 40)];
  assert.deepEqual(decideClaudeAccount(r, IDS, 'claude-1', now), { action: 'basculer', vers: 'claude-2' });
  // Le plus libre des autres comptes est choisi.
  const three = [...r, five('claude-3', 5)];
  assert.deepEqual(decideClaudeAccount(three, [...IDS, 'claude-3'], 'claude-1', now), { action: 'basculer', vers: 'claude-3' });
  // Un autre compte sans mesure compte comme libre (jeton illisible : mieux vaut essayer que d'attendre).
  assert.deepEqual(decideClaudeAccount([five('claude-1', 92, 180)], IDS, 'claude-1', now), { action: 'basculer', vers: 'claude-2' });
});

test('bascule : les deux comptes sont bas, reprise sur celui qui se réinitialise le premier', () => {
  const r = [five('claude-1', 93, 200), five('claude-2', 97, 90)];
  assert.deepEqual(decideClaudeAccount(r, IDS, 'claude-1', now), { action: 'programmer', compte: 'claude-2', a: new Date(now + 91 * 60000) });
  assert.deepEqual(decideClaudeAccount(r, IDS, 'claude-2', now), { action: 'programmer', compte: 'claude-2', a: new Date(now + 91 * 60000) });
  // Aucune remise à zéro connue : rien à programmer.
  const noReset = [five('claude-1', 93, 0, { resets_at: null }), five('claude-2', 97, 0, { resets_at: null })];
  assert.deepEqual(decideClaudeAccount(noReset, IDS, 'claude-1', now), { action: 'continuer' });
});

test('bascule : compte refusé (rejected), même sans pourcentage', () => {
  const refused = reading({ profile_id: 'claude-1', status: 'rejected', used_pct: null, resets_at: at(240) });
  assert.deepEqual(decideClaudeAccount([refused, five('claude-2', 10)], IDS, 'claude-1', now), { action: 'basculer', vers: 'claude-2' });
  const soon = reading({ profile_id: 'claude-1', status: 'rejected', used_pct: null, resets_at: at(10) });
  assert.deepEqual(decideClaudeAccount([soon, five('claude-2', 10)], IDS, 'claude-1', now), { action: 'basculer', vers: 'claude-2' });
  // L'autre compte est refusé aussi : on attend celui qui revient le premier.
  const other = reading({ profile_id: 'claude-2', status: 'rejected', used_pct: null, resets_at: at(60) });
  assert.deepEqual(decideClaudeAccount([refused, other], IDS, 'claude-1', now), { action: 'programmer', compte: 'claude-2', a: new Date(now + 61 * 60000) });
  // Seul le crédit supplémentaire est refusé : l'abonnement n'est pas bloqué.
  const overage = reading({ profile_id: 'claude-1', window: 'overage', status: 'rejected' });
  assert.deepEqual(decideClaudeAccount([overage], IDS, 'claude-1', now), { action: 'continuer' });
});

test('bascule : sans mesure, ou mesure périmée, on continue', () => {
  assert.deepEqual(decideClaudeAccount([], IDS, 'claude-1', now), { action: 'continuer' });
  assert.deepEqual(decideClaudeAccount([five('claude-2', 99)], IDS, 'claude-1', now), { action: 'continuer' });
  // La remise à zéro est passée : la mesure ne vaut plus rien.
  assert.deepEqual(decideClaudeAccount([five('claude-1', 99, -5)], IDS, 'claude-1', now), { action: 'continuer' });
  // Réglages personnalisés : bascule dès 80 %.
  const settings = { ...CLAUDE_SWITCH_SETTINGS, switchAtUsedPct: 80 };
  assert.equal(decideClaudeAccount([five('claude-1', 85, 180)], IDS, 'claude-1', now, settings).action, 'basculer');
});

const week = (profile_id: string, used_pct: number | null, resetInMin = 3 * 24 * 60) =>
  reading({ profile_id, window: 'seven_day', label: '7 jours', used_pct, resets_at: at(resetInMin) });

test('bascule semaine : 95 % de marge, 99 % dans les dernières 24 h', () => {
  assert.equal(switchThreshold('five_hour', null), 90);
  assert.equal(switchThreshold('seven_day', 3 * 86_400_000), 95);
  assert.equal(switchThreshold('seven_day', 24 * 3_600_000), 99);
  assert.equal(switchThreshold('seven_day', null), 95);
  assert.equal(switchThreshold('seven_day_opus', 3_600_000), null);
  // Semaine à 94 % : on continue ; à 95 % (plus de 24 h avant la remise à zéro) : on bascule.
  assert.deepEqual(decideClaudeAccount([five('claude-1', 20), week('claude-1', 94)], IDS, 'claude-1', now), { action: 'continuer' });
  assert.deepEqual(decideClaudeAccount([five('claude-1', 20), week('claude-1', 95), five('claude-2', 10)], IDS, 'claude-1', now), {
    action: 'basculer',
    vers: 'claude-2',
  });
  // Dernières 24 h : on use le compte jusqu'à 99 %.
  assert.deepEqual(decideClaudeAccount([week('claude-1', 98, 20 * 60), five('claude-2', 10)], IDS, 'claude-1', now), { action: 'continuer' });
  assert.equal(decideClaudeAccount([week('claude-1', 99, 20 * 60), five('claude-2', 10)], IDS, 'claude-1', now).action, 'basculer');
  // Semaine qui se remet à zéro dans 20 min mais un autre compte est libre : on bascule.
  assert.equal(decideClaudeAccount([week('claude-1', 99.5, 20), five('claude-2', 10)], IDS, 'claude-1', now).action, 'basculer');
});

test('bascule : vers le compte le moins rempli sur sa jauge la plus remplie (5 h ou semaine)', () => {
  const ids = ['claude-1', 'claude-2', 'claude-3'];
  const r = [five('claude-1', 95), five('claude-2', 10), week('claude-2', 80), five('claude-3', 40), week('claude-3', 30)];
  assert.deepEqual(decideClaudeAccount(r, ids, 'claude-1', now), { action: 'basculer', vers: 'claude-3' });
  assert.deepEqual(claudeFullestWindow(r, 'claude-2', now), { usedPct: 80, name: '7 j', low: false });
  // Une jauge qui a passé son seuil passe devant une plus remplie qui ne l'a pas passé.
  assert.deepEqual(claudeFullestWindow([five('claude-1', 97), week('claude-1', 96)], 'claude-1', now), { usedPct: 97, name: '5 h', low: true });
  assert.deepEqual(claudeFullestWindow([five('claude-1', 50), week('claude-1', 96)], 'claude-1', now), { usedPct: 96, name: '7 j', low: true });
  assert.equal(claudeFullestWindow([], 'claude-1', now), null);
  assert.equal(switchNotice('Claude 1', 'Claude 2', 96, '7 j'), 'Claude 1 presque au bout (96 % sur 7 j) : je continue sur Claude 2');
});

test('marge de fin de semaine mesurée : plus forte hausse de la jauge, entre 1 et 5 points', () => {
  const pace = createWeekPace();
  assert.equal(pace.margin(), 1);
  assert.equal(pace.settings().weekEndSwitchAtUsedPct, 99);
  pace.observe([week('claude-1', 90)]);
  pace.observe([week('claude-1', 90)]);
  assert.equal(pace.margin(), 1);
  pace.observe([week('claude-1', 92.4)]);
  assert.equal(pace.margin(), 3);
  assert.equal(pace.settings().weekEndSwitchAtUsedPct, 97);
  pace.observe([week('claude-1', 93)]);
  assert.equal(pace.margin(), 3);
  // Nouvelle semaine (remise à zéro différente) : la baisse ne compte pas.
  pace.observe([week('claude-1', 2, 7 * 24 * 60)]);
  assert.equal(pace.margin(), 3);
  // Plafonnée à la marge normale de la semaine.
  pace.observe([week('claude-1', 40, 7 * 24 * 60)]);
  assert.equal(pace.margin(), 5);
  // Seuil mesuré utilisé par la décision : 97 % suffit dans les dernières 24 h.
  const settings = { ...CLAUDE_SWITCH_SETTINGS, weekEndSwitchAtUsedPct: 97 };
  assert.equal(decideClaudeAccount([week('claude-1', 97, 600), five('claude-2', 10)], IDS, 'claude-1', now, settings).action, 'basculer');
});

test('compte conseillé : semaine qui se remet à zéro bientôt avec de la marge en premier, raison en clair', () => {
  const label = (id: string) => (id === 'claude-1' ? 'Claude 1' : 'Claude 2');
  // Claude 1 : semaine à 60 %, remise à zéro dans 9 h → 40 points à perdre. Claude 2 : 30 %, remise dans 5 jours.
  const r = [five('claude-1', 20), week('claude-1', 60, 9 * 60), five('claude-2', 10), week('claude-2', 30, 5 * 24 * 60)];
  assert.deepEqual(adviseClaudeAccount(r, IDS, null, label, now), { best: 'claude-1', reason: null, explain: null });
  assert.deepEqual(adviseClaudeAccount(r, IDS, 'claude-1', label, now), { best: 'claude-1', reason: null, explain: null });
  assert.deepEqual(adviseClaudeAccount(r, IDS, 'claude-2', label, now), {
    best: 'claude-1',
    reason: 'La semaine de Claude 1 se remet à zéro dans 9 h 00 et il lui reste 40 % : ce qui n\'est pas utilisé d\'ici là est perdu. Celle de Claude 2 se remet à zéro dans 5 j 0 h.',
    explain: 'La semaine de Claude 1 se remet à zéro dans 9 h 00 et il lui reste 40 % : ce qui n\'est pas utilisé d\'ici là est perdu. Celle de Claude 2 se remet à zéro dans 5 j 0 h.',
  });
  // Petite différence : on ne dérange pas le choix d'Antoine (ni la session du Master).
  const close = [week('claude-1', 50, 4 * 24 * 60), week('claude-2', 45, 5 * 24 * 60)];
  assert.equal(adviseClaudeAccount(close, IDS, 'claude-2', label, now)?.reason, null);
  // …mais l'écran explique quand même pourquoi l'autre est conseillé, chiffres à l'appui.
  assert.equal(
    adviseClaudeAccount(close, IDS, 'claude-2', label, now)?.explain,
    'Claude 1 est conseillé. Claude 1 : semaine 50 % (remise à zéro dans 4 j 0 h). Claude 2 : semaine 45 % (remise à zéro dans 5 j 0 h).',
  );
  // Fenêtre de 5 h bien entamée : l'autre passe devant, même si sa semaine a moins à perdre.
  const busy = [five('claude-1', 85), week('claude-1', 60, 9 * 60), five('claude-2', 10), week('claude-2', 30, 5 * 24 * 60)];
  assert.deepEqual(adviseClaudeAccount(busy, IDS, 'claude-1', label, now), {
    best: 'claude-2',
    reason: 'Claude 1 a déjà utilisé 85 % de sa fenêtre de 5 h, Claude 2 seulement 10 %.',
    explain: 'Claude 1 a déjà utilisé 85 % de sa fenêtre de 5 h, Claude 2 seulement 10 %.',
  });
  // Presque au bout : passe en dernier.
  const low = [five('claude-1', 20), week('claude-1', 96), five('claude-2', 10)];
  assert.deepEqual(adviseClaudeAccount(low, IDS, 'claude-1', label, now), {
    best: 'claude-2',
    reason: 'Claude 1 est presque au bout (96 % sur 7 j) : il changerait de compte dès le début.',
    explain: 'Claude 1 est presque au bout (96 % sur 7 j) : il changerait de compte dès le début.',
  });
  // Sans mesure : rien à conseiller.
  assert.deepEqual(adviseClaudeAccount([], IDS, 'claude-2', label, now), { best: 'claude-2', reason: null, explain: null });
  assert.equal(adviseClaudeAccount([], IDS, null, label, now), null);
  // Le moteur suit le même conseil au départ d'un chantier ou du Master.
  const profiles = [
    { id: 'claude-1', tool: 'claude', ready: true },
    { id: 'claude-2', tool: 'claude', ready: true },
  ];
  assert.equal(steerClaudeAccount(profiles, profiles[1], r, now)?.id, 'claude-1');
  assert.equal(steerClaudeAccount(profiles, profiles[1], close, now)?.id, 'claude-2');
});

test('bascule : choix du compte au départ, textes', () => {
  const profiles = [
    { id: 'claude-1', tool: 'claude', ready: true },
    { id: 'claude-2', tool: 'claude', ready: true },
    { id: 'antigravity', tool: 'antigravity', ready: true },
  ];
  const low = [five('claude-1', 95, 180), five('claude-2', 20)];
  assert.equal(steerClaudeAccount(profiles, profiles[0], low, now)?.id, 'claude-2');
  assert.equal(steerClaudeAccount(profiles, profiles[1], low, now)?.id, 'claude-2');
  assert.equal(steerClaudeAccount(profiles, profiles[0], [], now)?.id, 'claude-1');
  assert.equal(steerClaudeAccount(profiles, profiles[2], low, now)?.id, 'antigravity');
  assert.equal(steerClaudeAccount([profiles[0], { ...profiles[1], ready: false }], profiles[0], [five('claude-1', 95, 180)], now)?.id, 'claude-1');
  assert.equal(claudeFiveHourPct(low, 'claude-1', now), 95);
  assert.equal(switchNotice('Claude 1', 'Claude 2', 92), 'Claude 1 presque au bout (92 %) : je continue sur Claude 2');
  // L'heure est celle de Paris : 13:32 UTC = 14 h 32 en hiver (UTC+1), 12:05 UTC = 14 h 05 en été (UTC+2).
  assert.equal(resumeNotice('Claude 1', new Date('2026-12-09T13:32:00Z')), 'Reprise programmée à 14 h 32 sur Claude 1');
  assert.equal(formatParisClock(new Date('2026-07-09T12:05:00Z')), '14 h 05');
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
  assert.equal(lines[1].cacheShare, null);
  // Part relue depuis le cache : seulement sur les réponses qui la mesurent.
  const cached = summarizeUsage(
    [
      { created_at: at, model: 'opus', chat_kind: 'master', usage: { input_tokens: 1000, cache_read_tokens: 900, cost_usd: 1 } },
      { created_at: at, model: 'opus', chat_kind: 'master', usage: { input_tokens: 1000, cache_read_tokens: 500, cost_usd: 1 } },
      { created_at: at, model: 'opus', chat_kind: 'master', usage: { input_tokens: 5000, cost_usd: 1 } },
    ],
    Date.parse('2026-12-08T00:00:00Z'),
  );
  assert.equal(cached.lines[0].cacheShare, 0.7);
  assert.equal(usageSource({ model: 'opus', chat_kind: 'pilot' }), 'discussion');
});

test('claudeUsageLine : les % valables d’un compte Claude, rien d’inventé', () => {
  const week = (p: Partial<QuotaReading>) => reading({ window: 'seven_day', label: '7 jours', ...p });
  const both = [reading({ used_pct: 41.6 }), week({ used_pct: 18.2 })];
  assert.equal(claudeUsageLine(both, 'claude-1', now), '5 h : 42 % · 7 j : 18 %');
  assert.equal(claudeUsageLine([reading({ used_pct: 0 })], 'claude-1', now), '5 h : 0 %');
  assert.equal(claudeUsageLine([week({ used_pct: 18 })], 'claude-1', now), '7 j : 18 %');
  // Remise à zéro passée : la mesure ne compte plus.
  assert.equal(claudeUsageLine([reading({ used_pct: 95, resets_at: at(-1) }), week({ used_pct: 18 })], 'claude-1', now), '7 j : 18 %');
  assert.equal(claudeUsageLine([reading({ used_pct: 95, resets_at: at(-1) })], 'claude-1', now), null);
  // Autre compte, autre outil, autre fenêtre, ou pas de pourcentage : ignorés.
  assert.equal(claudeUsageLine(both, 'claude-2', now), null);
  assert.equal(
    claudeUsageLine(
      [reading({ used_pct: 50, tool: 'antigravity' }), reading({ used_pct: 50, window: 'overage' }), week({})],
      'claude-1',
      now,
    ),
    null,
  );
  assert.equal(claudeUsageLine([], 'claude-1', now), null);
  // Bornées entre 0 et 100.
  assert.equal(claudeUsageLine([reading({ used_pct: 130 }), week({ used_pct: -5 })], 'claude-1', now), '5 h : 100 % · 7 j : 0 %');
});
