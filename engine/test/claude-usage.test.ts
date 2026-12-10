// Relève du pourcentage Claude (adresse /api/oauth/usage) : réponse simulée, échecs tolérés, jeton jamais journalisé.
import type { EngineProfile } from '@ia-master/core';
import { assert, assertEquals, assertStringIncludes } from 'jsr:@std/assert@1';

import { CLAUDE_USAGE_URL, createClaudeUsage, parseClaudeUsage } from '../src/claude-usage.ts';
import type { QuotaWrite } from '../src/quotas.ts';
import { redact } from '../src/redact.ts';

const claude1: EngineProfile = { id: 'claude-1', tool: 'claude', label: 'Claude (compte 1)', ready: true, models: [] };
const claude2: EngineProfile = { id: 'claude-2', tool: 'claude', label: 'Claude (compte 2)', ready: true, models: [] };
const gemini: EngineProfile = { id: 'antigravity', tool: 'antigravity', label: 'Gemini', ready: true, models: [] };

// Faux jeton : sert uniquement à vérifier qu'il n'apparaît jamais dans les journaux ni dans les mesures.
// (Construit à l'exécution : aucune ligne de source ne ressemble à un vrai jeton.)
const TOKEN = `sk-ant-${'oat01-'}${'x9Y8z7W6v5'.repeat(3)}`;

const BODY = {
  five_hour: { utilization: 37.46, resets_at: '2026-12-09T14:00:00.000Z' },
  seven_day: { utilization: 12, resets_at: '2026-12-14T09:00:00Z' },
  seven_day_opus: null,
  seven_day_sonnet: { utilization: 150, resets_at: 'pas une date' },
  extra_usage: { utilization: 5 },
};

function setup(over: Partial<Parameters<typeof createClaudeUsage>[0]> = {}) {
  const saved: QuotaWrite[] = [];
  const logs: string[] = [];
  const calls: { url: string; headers: Record<string, string> }[] = [];
  let clock = Date.parse('2026-12-09T10:00:00Z');
  const usage = createClaudeUsage({
    profiles: () => [claude1, claude2, gemini],
    save: (q) => (saved.push(q), Promise.resolve()),
    log: (m) => logs.push(m),
    readCredentials: () => Promise.resolve({ accessToken: TOKEN, expiresAt: clock + 3_600_000 }),
    fetch: ((url: string, init: RequestInit) => {
      calls.push({ url: String(url), headers: init.headers as Record<string, string> });
      return Promise.resolve(new Response(JSON.stringify(BODY), { status: 200 }));
    }) as typeof fetch,
    now: () => clock,
    ...over,
  });
  return { usage, saved, logs, calls, advance: (ms: number) => (clock += ms) };
}

Deno.test('format de la réponse : pourcentages 0-100, remises à zéro valides, fenêtres inconnues ignorées', () => {
  assertEquals(parseClaudeUsage(BODY), [
    { window: 'five_hour', usedPct: 37.5, resetsAt: '2026-12-09T14:00:00.000Z' },
    { window: 'seven_day', usedPct: 12, resetsAt: '2026-12-14T09:00:00.000Z' },
    { window: 'seven_day_sonnet', usedPct: 100, resetsAt: null },
  ]);
  // 0,5 reste 0,5 % (jamais multiplié par 100) ; formats inattendus : rien.
  assertEquals(parseClaudeUsage({ five_hour: { utilization: 0.5 } })[0].usedPct, 0.5);
  assertEquals(parseClaudeUsage(null), []);
  assertEquals(parseClaudeUsage([]), []);
  assertEquals(parseClaudeUsage({ five_hour: { utilization: 'beaucoup' } }), []);
  assertEquals(parseClaudeUsage({ five_hour: 12 }), []);
});

Deno.test('relève : une mesure par fenêtre et par compte Claude prêt (jamais Gemini), jeton dans l’en-tête seulement', async () => {
  const { usage, saved, logs, calls } = setup();
  assertEquals(await usage.refresh(), 6);
  assertEquals(calls.length, 2);
  assertEquals(calls[0].url, CLAUDE_USAGE_URL);
  assertEquals(calls[0].headers['anthropic-beta'], 'oauth-2025-04-20');
  assertEquals(calls[0].headers.authorization, `Bearer ${TOKEN}`);
  assertEquals(saved.filter((q) => q.profile_id === 'claude-1'), [
    { profile_id: 'claude-1', tool: 'claude', window: 'five_hour', label: '5 heures', status: null, used_pct: 37.5, resets_at: '2026-12-09T14:00:00.000Z' },
    { profile_id: 'claude-1', tool: 'claude', window: 'seven_day', label: '7 jours', status: null, used_pct: 12, resets_at: '2026-12-14T09:00:00.000Z' },
    { profile_id: 'claude-1', tool: 'claude', window: 'seven_day_sonnet', label: '7 jours · Sonnet', status: null, used_pct: 100, resets_at: null },
  ]);
  assertEquals(saved.some((q) => q.profile_id === 'antigravity'), false);
  assertEquals(JSON.stringify(saved).includes(TOKEN), false);
  assertEquals(logs, []);
});

Deno.test('relève : cache de 60 secondes par compte, puis nouvel appel', async () => {
  const { usage, calls, advance } = setup();
  await usage.refresh('claude-1');
  await usage.refresh('claude-1');
  await usage.refresh();
  assertEquals(calls.length, 2, 'claude-1 une fois, claude-2 une fois');
  advance(61_000);
  await usage.refresh('claude-1');
  assertEquals(calls.length, 3);
});

Deno.test('relève : jeton absent, expiré, HTTP 401, réponse illisible ou réseau coupé : rien d’enregistré, une seule ligne de journal', async () => {
  const cases: [Partial<Parameters<typeof createClaudeUsage>[0]>, string][] = [
    [{ readCredentials: () => Promise.resolve(null) }, 'jeton illisible'],
    [{ readCredentials: () => Promise.resolve({ accessToken: TOKEN, expiresAt: 1 }) }, 'jeton expiré'],
    [{ fetch: (() => Promise.resolve(new Response('{"error":"unauthorized"}', { status: 401 }))) as typeof fetch }, 'HTTP 401'],
    [{ fetch: (() => Promise.resolve(new Response('<html>', { status: 200 }))) as typeof fetch }, 'illisible'],
    [{ fetch: (() => Promise.resolve(new Response('{"autre":1}', { status: 200 }))) as typeof fetch }, 'format inconnu'],
    [{ fetch: (() => Promise.reject(new Error('réseau coupé'))) as typeof fetch }, 'réseau coupé'],
  ];
  for (const [over, expected] of cases) {
    const { usage, saved, logs, advance } = setup({ profiles: () => [claude1], ...over });
    assertEquals(await usage.refresh(), 0);
    advance(61_000);
    assertEquals(await usage.refresh(), 0);
    assertEquals(saved, []);
    assertEquals(logs.length, 1, `${expected} : journalisé une seule fois`);
    assertStringIncludes(logs[0], expected);
    assertStringIncludes(logs[0], 'mesures de Claude Code');
  }
});

Deno.test('relève : le jeton n’est jamais journalisé, même cité dans un message d’erreur', async () => {
  for (const message of [`Bearer ${TOKEN} refusé`, `échec avec ${TOKEN}`, `authorization: Bearer ${TOKEN}`]) {
    const { usage, logs, saved } = setup({ fetch: (() => Promise.reject(new Error(message))) as typeof fetch });
    await usage.refresh();
    assert(logs.length > 0);
    for (const line of logs) assertEquals(line.includes(TOKEN), false, line);
    assertEquals(JSON.stringify(saved).includes(TOKEN), false);
  }
  // Une erreur de lecture du fichier d'identifiants ne cite pas non plus le contenu.
  const { usage, logs } = setup({ readCredentials: () => Promise.reject(new Error(`contenu : ${TOKEN}`)) });
  await usage.refresh();
  assertEquals(logs.some((l) => l.includes(TOKEN)), false);
  // Le masquage général reconnaît aussi les jetons Anthropic.
  assertEquals(redact(`jeton ${TOKEN} fin`), 'jeton *** fin');
});

Deno.test('relève : un évènement « limit » sans pourcentage ne l’efface pas (même fenêtre, mesure récente)', async () => {
  const { usage, advance } = setup();
  await usage.refresh('claude-1');
  const event: QuotaWrite = { profile_id: 'claude-1', tool: 'claude', window: 'five_hour', label: '5 heures', status: 'allowed', used_pct: null, resets_at: '2026-12-09T14:00:00.000Z' };
  assertEquals(usage.merge(event).used_pct, 37.5);
  // Sans remise à zéro dans l'évènement : on prend celle de la mesure.
  assertEquals(usage.merge({ ...event, resets_at: null }).resets_at, '2026-12-09T14:00:00.000Z');
  // Un pourcentage donné par l'évènement lui-même gagne ; une autre fenêtre ou un autre compte ne sont pas touchés.
  assertEquals(usage.merge({ ...event, used_pct: 91 }).used_pct, 91);
  assertEquals(usage.merge({ ...event, window: 'seven_day_opus' }).used_pct, null);
  assertEquals(usage.merge({ ...event, profile_id: 'claude-2' }).used_pct, null);
  // La fenêtre a changé (autre remise à zéro) : la mesure ne vaut plus.
  assertEquals(usage.merge({ ...event, resets_at: '2026-12-09T19:00:00.000Z' }).used_pct, null);
  // Mesure trop ancienne.
  advance(16 * 60_000);
  assertEquals(usage.merge(event).used_pct, null);
});

Deno.test('relève : démarrage (premier relevé tout de suite) et arrêt', async () => {
  const { usage, calls } = setup();
  const handle = usage.start();
  await new Promise((r) => setTimeout(r, 20));
  handle.stop();
  assertEquals(calls.length, 2);
});
