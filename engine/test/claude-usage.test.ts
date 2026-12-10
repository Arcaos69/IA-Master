// Relève du pourcentage Claude (adresse /api/oauth/usage) : réponse simulée, échecs tolérés, jeton jamais journalisé.
import type { EngineProfile } from '@ia-master/core';
import { assert, assertEquals, assertStringIncludes } from 'jsr:@std/assert@1';

import { CLAUDE_USAGE_URL, createClaudeUsage, parseClaudeUsage } from '../src/claude-usage.ts';
import { CLAUDE_WAKE_ARGS, createClaudeWake } from '../src/claude-wake.ts';
import type { QuotaWrite } from '../src/quotas.ts';
import { redact } from '../src/redact.ts';
import { claudeBusy, runOfficialTool } from '../src/runners.ts';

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

// Horloge toujours simulée : un mercredi à 11:00 de Paris, hors de la plage sans réveil.
function setup(over: Partial<Parameters<typeof createClaudeUsage>[0]> = {}, start = Date.parse('2026-12-09T10:00:00Z')) {
  const saved: QuotaWrite[] = [];
  const logs: string[] = [];
  const calls: { url: string; headers: Record<string, string> }[] = [];
  let clock = start;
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

// ---------------------------------------------------------------------------
// Réveil de Claude Code (jeton expiré faute d'utilisation)
// ---------------------------------------------------------------------------

const NOW = Date.parse('2026-12-09T10:00:00Z');
const HOUR = 3_600_000;

/** Un compte dont le jeton expire dans `expiresIn` ms ; le réveil le renouvelle (sauf `renews: false`). */
function wakeSetup(o: { at?: string; expiresIn?: number; renews?: boolean; statuses?: number[]; error?: string; busy?: () => boolean; profiles?: EngineProfile[] } = {}) {
  const start = o.at ? Date.parse(o.at) : NOW;
  let credentials = { accessToken: TOKEN, expiresAt: start + (o.expiresIn ?? -1000) };
  const woken: string[] = [];
  const statuses = [...(o.statuses ?? [])];
  const used: string[] = [];
  const s = setup({
    profiles: () => o.profiles ?? [claude1],
    readCredentials: () => Promise.resolve(credentials),
    busy: o.busy,
    wake: (profile) => {
      woken.push(profile.id);
      if (o.renews !== false) credentials = { accessToken: `${TOKEN}-neuf`, expiresAt: start + 24 * HOUR };
      return Promise.resolve(o.error);
    },
    fetch: ((_url: string, init: RequestInit) => {
      used.push((init.headers as Record<string, string>).authorization);
      return Promise.resolve(new Response(JSON.stringify(BODY), { status: statuses.shift() ?? 200 }));
    }) as typeof fetch,
  }, start);
  const tick = () => s.usage.refresh(undefined, { wake: true });
  return { ...s, woken, used, tick };
}

Deno.test('réveil : jeton expiré → Claude Code est réveillé puis le relevé est fait avec le nouveau jeton', async () => {
  const { tick, woken, used, saved, logs } = wakeSetup();
  assertEquals(await tick(), 3);
  assertEquals(woken, ['claude-1']);
  assertEquals(used, [`Bearer ${TOKEN}-neuf`]);
  assertEquals(saved.length, 3);
  assertEquals(logs, []);
});

Deno.test('réveil : jeton qui expire bientôt → réveil ; jeton valide → pas de réveil', async () => {
  const soon = wakeSetup({ expiresIn: 3 * 60_000 });
  await soon.tick();
  assertEquals(soon.woken, ['claude-1']);
  const valid = wakeSetup({ expiresIn: HOUR });
  assertEquals(await valid.tick(), 3);
  assertEquals(valid.woken, []);
});

Deno.test('réveil : HTTP 401 → réveil puis nouveau relevé', async () => {
  const { tick, woken, used, logs } = wakeSetup({ expiresIn: HOUR, statuses: [401] });
  assertEquals(await tick(), 3);
  assertEquals(woken, ['claude-1']);
  assertEquals(used, [`Bearer ${TOKEN}`, `Bearer ${TOKEN}-neuf`]);
  assertEquals(logs, []);
});

Deno.test('réveil : un seul par compte toutes les 2 h, échec journalisé une seule fois et sans le jeton', async () => {
  const { tick, woken, logs, advance } = wakeSetup({ renews: false, error: `refusé : ${TOKEN}`, profiles: [claude1, claude2] });
  // 24 relevés de 5 min en 5 min : de 0 à 1 h 55.
  for (let i = 0; i < 24; i++) {
    assertEquals(await tick(), 0);
    advance(5 * 60_000);
  }
  assertEquals(woken, ['claude-1', 'claude-2']);
  assertEquals(logs.length, 2, logs.join('\n'));
  assertStringIncludes(logs[0], 'n’a pas renouvelé');
  assertEquals(logs.some((l) => l.includes(TOKEN)), false);
  // 2 h après : un nouveau réveil, sans nouvelle ligne.
  await tick();
  assertEquals(woken.length, 4);
  assertEquals(logs.length, 2);
});

Deno.test('réveil : 401 persistant → un seul réveil et une seule ligne de journal', async () => {
  const { tick, woken, logs, advance } = wakeSetup({ expiresIn: 24 * HOUR, statuses: [401, 401, 401, 401] });
  for (let i = 0; i < 3; i++) {
    await tick();
    advance(5 * 60_000);
  }
  assertEquals(woken, ['claude-1']);
  assertEquals(logs.length, 1, logs.join('\n'));
});

Deno.test('réveil : jamais pendant un travail en cours, ni pour un compte pas prêt, ni juste avant un lancement', async () => {
  let busy = true;
  const s = wakeSetup({ busy: () => busy });
  await s.tick();
  assertEquals(s.woken, []);
  // Le travail est fini : le réveil n'a pas consommé son délai de 2 h.
  busy = false;
  s.advance(5 * 60_000);
  await s.tick();
  assertEquals(s.woken, ['claude-1']);

  const notReady = wakeSetup({ profiles: [{ ...claude1, ready: false }, gemini] });
  await notReady.tick();
  assertEquals(notReady.woken, []);

  const launch = wakeSetup();
  await launch.usage.refresh('claude-1');
  assertEquals(launch.woken, []);
});

// Les instants sont en UTC : Paris est à UTC+1 en hiver, UTC+2 en été.
Deno.test('réveil : aucun en semaine de 00:00 à 06:30 (Paris, hiver et été) ; le week-end, rien ne change', async () => {
  const cases: [string, string, boolean][] = [
    ['hiver, mercredi 00:00', '2026-12-08T23:00:00Z', false],
    ['hiver, mercredi 04:00', '2026-12-09T03:00:00Z', false],
    ['hiver, mercredi 06:30', '2026-12-09T05:30:00Z', false],
    ['hiver, mercredi 06:31', '2026-12-09T05:31:00Z', true],
    ['hiver, mardi 23:59', '2026-12-08T22:59:00Z', true],
    ['été, mercredi 04:00', '2026-06-10T02:00:00Z', false],
    ['été, mercredi 06:31', '2026-06-10T04:31:00Z', true],
    ['hiver, samedi 04:00', '2026-12-12T03:00:00Z', true],
    ['été, dimanche 04:00', '2026-06-14T02:00:00Z', true],
  ];
  for (const [name, at, expected] of cases) {
    const { tick, woken } = wakeSetup({ at });
    await tick();
    assertEquals(woken, expected ? ['claude-1'] : [], name);
  }
});

Deno.test('réveil bloqué la nuit : relevé tant que le jeton est valable, délai de 2 h intact, aucun échec journalisé', async () => {
  const at = '2026-12-09T05:00:00Z'; // mercredi 06:00 à Paris
  // Jeton encore valable (3 min) : le relevé se fait, sans réveil.
  const soon = wakeSetup({ at, expiresIn: 3 * 60_000 });
  assertEquals(await soon.tick(), 3);
  assertEquals(soon.woken, []);
  assertEquals(soon.logs, []);

  // Jeton expiré, puis 06:31 : le réveil part aussitôt.
  const expired = wakeSetup({ at });
  assertEquals(await expired.tick(), 0);
  assertEquals(expired.woken, []);
  assertEquals(expired.logs.some((l) => l.includes('réveil')), false, expired.logs.join('\n'));
  expired.advance(31 * 60_000);
  assertEquals(await expired.tick(), 3);
  assertEquals(expired.woken, ['claude-1']);

  // 401 : pas de réveil non plus avant 06:31.
  const refused = wakeSetup({ at, expiresIn: 24 * HOUR, statuses: [401, 401] });
  assertEquals(await refused.tick(), 0);
  assertEquals(refused.woken, []);
  assertEquals(refused.logs.some((l) => l.includes('réveil')), false, refused.logs.join('\n'));
  refused.advance(31 * 60_000);
  assertEquals(await refused.tick(), 3);
  assertEquals(refused.woken, ['claude-1']);
});

Deno.test('réveil : un lancement n’attend pas un réveil en cours', async () => {
  let finish = () => {};
  const { usage } = setup({
    profiles: () => [claude1],
    readCredentials: () => Promise.resolve({ accessToken: TOKEN, expiresAt: 1 }),
    wake: () => new Promise((resolve) => (finish = () => resolve(undefined))),
  });
  const periodic = usage.refresh(undefined, { wake: true });
  await new Promise((r) => setTimeout(r, 5));
  assertEquals(await usage.refresh('claude-1'), 0);
  finish();
  await periodic;
});

Deno.test('réveil réel : Haiku, sans outil ni session, dans le dossier du compte ; limites enregistrées ; compte occupé pendant un lancement', async () => {
  const dir = await Deno.makeTempDir();
  const env = {
    IA_MASTER_HOME: dir,
    IA_MASTER_CLAUDE_CMD: new URL('./fixtures/fake-claude.sh', import.meta.url).pathname,
    FAKE_LOG: `${dir}/log.txt`,
    ANTHROPIC_API_KEY: 'sk-ne-doit-pas-passer',
  };
  const before = Object.keys(env).map((k) => [k, Deno.env.get(k)] as const);
  for (const [k, v] of Object.entries(env)) Deno.env.set(k, v);
  try {
    const saved: QuotaWrite[] = [];
    const wake = createClaudeWake({ save: (q) => (saved.push(q), Promise.resolve()), log: () => {} });
    assertEquals(await wake(claude1, new AbortController().signal), undefined);
    const log = await Deno.readTextFile(env.FAKE_LOG);
    assertStringIncludes(log, `ARGS:${CLAUDE_WAKE_ARGS.join(' ')}`);
    assertStringIncludes(log, `CONFIG:${dir}/comptes/claude-1`);
    assertStringIncludes(log, 'APIKEY:absente');
    assertEquals(saved.map((q) => q.window), ['five_hour']);

    const run = runOfficialTool({
      profile: claude1, model: 'haiku', prompt: 'x', systemContext: null, resume: null, cwd: `${dir}/espace`,
      signal: new AbortController().signal, onEvent: () => {},
    });
    assertEquals(claudeBusy('claude-1'), true);
    assertEquals(claudeBusy('claude-2'), false);
    await run;
    assertEquals(claudeBusy('claude-1'), false);
  } finally {
    for (const [k, v] of before) v === undefined ? Deno.env.delete(k) : Deno.env.set(k, v);
    await Deno.remove(dir, { recursive: true });
  }
});
