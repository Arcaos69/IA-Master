// Mesures de quotas : libellés Claude, évènements → lignes de la base, relevé périodique de Gemini.
import type { EngineProfile } from '@ia-master/core';
import { assertEquals, assertStringIncludes } from 'jsr:@std/assert@1';

import { claudeWindowLabel, type GeminiUsageDeps, type QuotaWrite, quotaFromLimit, readGeminiUsage } from '../src/quotas.ts';

const claude: EngineProfile = { id: 'claude-1', tool: 'claude', label: 'Claude (compte 1)', ready: true, models: [] };
const gemini: EngineProfile = { id: 'antigravity', tool: 'antigravity', label: 'Gemini', ready: true, models: [] };

Deno.test('libellés des fenêtres Claude', () => {
  assertEquals(
    ['five_hour', 'seven_day', 'seven_day_opus', 'seven_day_sonnet', 'overage', 'bizarre_type'].map(claudeWindowLabel),
    ['5 heures', '7 jours', '7 jours · Opus', '7 jours · Sonnet', 'Crédit supplémentaire', 'bizarre type'],
  );
});

Deno.test('évènement « limit » → ligne de quota (fenêtre inconnue ou outil Gemini : rien)', () => {
  const e = { kind: 'limit' as const, window: 'seven_day_opus', status: 'allowed_warning' as const, usedPct: 91.2, resetsAt: '2026-12-12T09:00:00.000Z' };
  assertEquals(quotaFromLimit(claude, e), {
    profile_id: 'claude-1',
    tool: 'claude',
    window: 'seven_day_opus',
    label: '7 jours · Opus',
    status: 'allowed_warning',
    used_pct: 91.2,
    resets_at: '2026-12-12T09:00:00.000Z',
  });
  assertEquals(quotaFromLimit(claude, { ...e, window: 'unknown' }), null);
  assertEquals(quotaFromLimit(gemini, e), null);
});

function usage(profiles: EngineProfile[], run: GeminiUsageDeps['run']) {
  const saved: QuotaWrite[] = [];
  const logs: string[] = [];
  const deps: GeminiUsageDeps = {
    profiles: () => profiles,
    save: (q) => (saved.push(q), Promise.resolve()),
    log: (m) => logs.push(m),
    run,
    now: () => new Date('2026-12-09T10:00:00Z'),
  };
  return { deps, saved, logs };
}

const SAMPLE = JSON.stringify({
  limits: [
    { group: 'Gemini Pro', window: '5h', remaining_percent: 62, resets_at: '2026-12-09T14:00:00Z' },
    { group: 'Gemini Pro', window: 'weekly', remaining_percent: 85.5, resets_at: '2026-12-14T09:00:00Z' },
  ],
});

Deno.test('Gemini : « agy usage » lu et enregistré pour le profil antigravity', async () => {
  const { deps, saved, logs } = usage([claude, gemini], () => Promise.resolve({ code: 0, stdout: SAMPLE, stderr: '', timedOut: false }));
  assertEquals(await readGeminiUsage(deps), 2);
  assertEquals(saved, [
    { profile_id: 'antigravity', tool: 'antigravity', window: 'gemini:gemini-pro:5h', label: 'Gemini Pro · 5 heures', status: null, used_pct: 38, resets_at: '2026-12-09T14:00:00.000Z' },
    { profile_id: 'antigravity', tool: 'antigravity', window: 'gemini:gemini-pro:week', label: 'Gemini Pro · semaine', status: null, used_pct: 14.5, resets_at: '2026-12-14T09:00:00.000Z' },
  ]);
  assertEquals(logs, []);
});

Deno.test('Gemini : profil absent ou pas prêt, rien n’est lancé', async () => {
  let launched = 0;
  const run = () => (launched++, Promise.resolve({ code: 0, stdout: SAMPLE, stderr: '', timedOut: false }));
  assertEquals(await readGeminiUsage(usage([claude], run).deps), 0);
  assertEquals(await readGeminiUsage(usage([{ ...gemini, ready: false }], run).deps), 0);
  assertEquals(launched, 0);
});

Deno.test('Gemini : échec, délai dépassé, sortie illisible ou exception : journalisés, jamais levés', async () => {
  const cases: [GeminiUsageDeps['run'], string][] = [
    [() => Promise.resolve({ code: 1, stdout: '', stderr: 'Error: not signed in\n', timedOut: false }), 'échoué (code 1) Error: not signed in'],
    [() => Promise.resolve({ code: 0, stdout: '', stderr: '', timedOut: true }), '60 secondes'],
    [() => Promise.resolve({ code: 0, stdout: 'Gemini Pro : 62 % restant', stderr: '', timedOut: false }), 'format inconnu'],
    [() => Promise.reject(new Error('Antigravity CLI introuvable.')), 'introuvable'],
  ];
  for (const [run, expected] of cases) {
    const { deps, saved, logs } = usage([gemini], run);
    assertEquals(await readGeminiUsage(deps), 0);
    assertEquals(saved, []);
    assertStringIncludes(logs.join('\n'), expected);
  }
  // L'enregistrement qui échoue est aussi journalisé.
  const { deps, logs } = usage([gemini], () => Promise.resolve({ code: 0, stdout: SAMPLE, stderr: '', timedOut: false }));
  deps.save = () => Promise.reject(new Error('base indisponible'));
  assertEquals(await readGeminiUsage(deps), 0);
  assertStringIncludes(logs[0], 'base indisponible');
});
