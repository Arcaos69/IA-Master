// « Hello » du matin : quand l'envoyer (heure de Paris, jours ouvrés, une fois par jour) et ce qu'il envoie.
import type { EngineProfile } from '@ia-master/core';
import { assert, assertEquals, assertStringIncludes } from 'jsr:@std/assert@1';

import { fileHelloState, type HelloDeps, type HelloState, helloTick, parisTime, sendHello, shouldSendHello } from '../src/hello.ts';
import type { ToolRequest } from '../src/job.ts';
import type { QuotaWrite } from '../src/quotas.ts';
import { runOfficialTool } from '../src/runners.ts';

const here = new URL('.', import.meta.url).pathname;
const home = Deno.makeTempDirSync();
const log = `${home}/log.txt`;
Deno.env.set('IA_MASTER_HOME', home);
Deno.env.set('IA_MASTER_CLAUDE_CMD', `${here}fixtures/fake-claude.sh`);
Deno.env.set('FAKE_LOG', log);
Deno.env.set('ANTHROPIC_API_KEY', 'sk-ne-doit-pas-passer');

const claude1: EngineProfile = { id: 'claude-1', tool: 'claude', label: 'Claude (compte 1)', ready: true, models: [] };
const claude2: EngineProfile = { id: 'claude-2', tool: 'claude', label: 'Claude (compte 2)', ready: true, models: [] };
const gemini: EngineProfile = { id: 'antigravity', tool: 'antigravity', label: 'Gemini', ready: true, models: [] };

const at = (iso: string) => new Date(iso);

Deno.test('shouldSendHello : lundi 06:05 à Paris oui, samedi non, mardi 05:59 non, 06:31 non', () => {
  // Hiver (UTC+1) : 06:05 à Paris = 05:05 UTC.
  assertEquals(shouldSendHello(at('2026-12-07T05:05:00Z'), null), true); // lundi
  assertEquals(shouldSendHello(at('2026-12-12T05:05:00Z'), null), false); // samedi
  assertEquals(shouldSendHello(at('2026-12-13T05:05:00Z'), null), false); // dimanche
  assertEquals(shouldSendHello(at('2026-12-08T04:59:00Z'), null), false); // mardi 05:59
  assertEquals(shouldSendHello(at('2026-12-08T05:00:00Z'), null), true); // mardi 06:00
  assertEquals(shouldSendHello(at('2026-12-08T05:30:00Z'), null), true); // mardi 06:30
  assertEquals(shouldSendHello(at('2026-12-08T05:31:00Z'), null), false); // mardi 06:31
  for (const day of ['07', '08', '09', '10', '11']) assertEquals(shouldSendHello(at(`2026-12-${day}T05:10:00Z`), null), true, `2026-12-${day}`);
});

Deno.test('shouldSendHello : une seule fois par jour, y compris après un redémarrage', () => {
  assertEquals(shouldSendHello(at('2026-12-07T05:05:00Z'), '2026-12-07'), false, 'déjà envoyé ce jour');
  assertEquals(shouldSendHello(at('2026-12-07T05:05:00Z'), '2026-12-04'), true, 'dernier envoi : vendredi précédent');
  assertEquals(shouldSendHello(at('2026-12-08T05:05:00Z'), '2026-12-07'), true, 'dernier envoi : la veille');
});

Deno.test('shouldSendHello : heure d’été et heure d’hiver (Europe/Paris)', () => {
  // Été (UTC+2) : 06:05 à Paris = 04:05 UTC.
  assertEquals(shouldSendHello(at('2026-06-08T04:05:00Z'), null), true);
  assertEquals(shouldSendHello(at('2026-06-08T05:05:00Z'), null), false, '07:05 à Paris');
  assertEquals(shouldSendHello(at('2026-06-08T03:59:00Z'), null), false, '05:59 à Paris');
  // Hiver (UTC+1) : 04:05 UTC = 05:05 à Paris.
  assertEquals(shouldSendHello(at('2026-12-07T04:05:00Z'), null), false);
  // Jours de changement d'heure : le lundi suivant reste à 06:00 heure de Paris.
  assertEquals(shouldSendHello(at('2026-03-30T04:05:00Z'), null), true, 'lundi 30 mars 2026 (été, UTC+2)');
  assertEquals(shouldSendHello(at('2026-10-26T05:05:00Z'), null), true, 'lundi 26 octobre 2026 (hiver, UTC+1)');
  // Le jour à Paris, pas en UTC : lundi 23:30 UTC = mardi 00:30 à Paris.
  assertEquals(parisTime(at('2026-12-07T23:30:00Z')), { day: '2026-12-08', weekday: 2, minutes: 30 });
});

function memoryState(initial: string | null = null): HelloState & { day: string | null } {
  const state = {
    day: initial,
    load: () => state.day,
    save: (d: string) => void (state.day = d),
  };
  return state;
}

function fakeDeps(profiles: EngineProfile[], script: (req: ToolRequest) => void = () => {}) {
  const calls: ToolRequest[] = [];
  const quotas: QuotaWrite[] = [];
  const logs: string[] = [];
  const deps: HelloDeps = {
    profiles: () => profiles,
    runTool: (req) => {
      calls.push(req);
      script(req);
      return Promise.resolve({});
    },
    saveQuota: (q) => (quotas.push(q), Promise.resolve()),
    log: (m) => logs.push(m),
    cwd: '/tmp/hello',
  };
  return { deps, calls, quotas, logs };
}

Deno.test('hello : chaque compte Claude prêt, Haiku, sans session, sans discussion ; Gemini et comptes non prêts ignorés', async () => {
  const { deps, calls, logs } = fakeDeps([claude1, { ...claude2, ready: false }, gemini, { ...claude2, id: 'claude-3', label: 'Claude (compte 3)' }]);
  const r = await sendHello(deps);
  assertEquals(r, { sent: ['claude-1', 'claude-3'], failed: [] });
  assertEquals(calls.map((c) => c.profile.id), ['claude-1', 'claude-3']);
  for (const c of calls) {
    assertEquals([c.prompt, c.model, c.resume, c.systemContext, c.effort ?? null], ['hello', 'haiku', null, null, null]);
    assertEquals(c.cwd, '/tmp/hello');
  }
  assertEquals(logs.length, 2);
});

Deno.test('hello : les limites reçues sont enregistrées, un échec n’arrête pas les autres comptes', async () => {
  const { deps, quotas, logs } = fakeDeps([claude1, claude2], (req) => {
    if (req.profile.id === 'claude-1') {
      req.onEvent({ kind: 'limit', window: 'five_hour', status: 'allowed', usedPct: 0, resetsAt: '2026-12-09T11:00:00.000Z' });
      req.onEvent({ kind: 'limit', window: 'unknown', status: 'allowed', usedPct: null, resetsAt: null });
      req.onEvent({ kind: 'final', text: 'Bonjour' });
    } else {
      req.onEvent({ kind: 'final', text: '', error: 'Limite d’utilisation de ton abonnement Claude atteinte' });
    }
  });
  const r = await sendHello(deps);
  assertEquals(r, { sent: ['claude-1'], failed: ['claude-2'] });
  assertEquals(quotas, [
    { profile_id: 'claude-1', tool: 'claude', window: 'five_hour', label: '5 heures', status: 'allowed', used_pct: 0, resets_at: '2026-12-09T11:00:00.000Z' },
  ]);
  assertStringIncludes(logs.join('\n'), '✗ Hello à Claude (compte 2) : Limite');
});

Deno.test('hello : une exception de l’outil est journalisée, jamais levée', async () => {
  const { deps, logs } = fakeDeps([claude1], () => {
    throw new Error('boum');
  });
  assertEquals(await sendHello(deps), { sent: [], failed: ['claude-1'] });
  assertStringIncludes(logs[0], 'boum');
});

Deno.test('hello : arrêté au bout du délai, signalé comme échec', async () => {
  const calls: ToolRequest[] = [];
  const { deps, logs } = fakeDeps([claude1]);
  deps.timeoutMs = 20;
  deps.runTool = async (req) => {
    calls.push(req);
    await new Promise((r) => req.signal.addEventListener('abort', r));
    return {};
  };
  assertEquals(await sendHello(deps), { sent: [], failed: ['claude-1'] });
  assertStringIncludes(logs[0], 'pas de réponse');
});

Deno.test('hello : envoyé une fois, pas de doublon ni de rattrapage', async () => {
  const state = memoryState();
  const { deps, calls } = fakeDeps([claude1, claude2]);
  // Lundi 07/12/2026, 06:05 à Paris : envoi, jour noté.
  assertEquals(await helloTick(deps, state, at('2026-12-07T05:05:00Z')), true);
  assertEquals([state.day, calls.length], ['2026-12-07', 2]);
  // Une minute plus tard, ou après un redémarrage du serveur : rien.
  assertEquals(await helloTick(deps, state, at('2026-12-07T05:06:00Z')), false);
  assertEquals(await helloTick(deps, state, at('2026-12-07T05:20:00Z')), false);
  assertEquals(calls.length, 2);
  // Serveur démarré à 08:00 un jour sans envoi : pas de rattrapage.
  assertEquals(await helloTick(deps, state, at('2026-12-08T07:00:00Z')), false);
  // Samedi : rien. Mardi à 06:00 : envoi.
  assertEquals(await helloTick(deps, state, at('2026-12-12T05:05:00Z')), false);
  assertEquals(await helloTick(deps, state, at('2026-12-08T05:00:00Z')), true);
  assertEquals([state.day, calls.length], ['2026-12-08', 4]);
});

Deno.test('hello : le jour est noté avant l’envoi (un redémarrage pendant l’envoi n’envoie pas deux fois)', async () => {
  const state = memoryState();
  let dayDuringSend: string | null = null;
  const { deps } = fakeDeps([claude1], () => (dayDuringSend = state.day));
  await helloTick(deps, state, at('2026-12-07T05:05:00Z'));
  assertEquals(dayDuringSend, '2026-12-07');
});

Deno.test('hello : date du dernier envoi gardée dans un fichier, relue après redémarrage', () => {
  const path = `${home}/hello.json`;
  const first = fileHelloState(path);
  assertEquals(first.load(), null);
  first.save('2026-12-07');
  assertEquals(fileHelloState(path).load(), '2026-12-07');
  assertEquals(JSON.parse(Deno.readTextFileSync(path)), { lastSentDay: '2026-12-07' });
  Deno.writeTextFileSync(path, 'abîmé');
  assertEquals(fileHelloState(path).load(), null);
  Deno.writeTextFileSync(path, '{"lastSentDay":"hier"}');
  assertEquals(fileHelloState(path).load(), null);
});

Deno.test('hello : avec l’outil réel (faux Claude), compte du profil, jamais de clé API, Haiku, sans reprise', async () => {
  Deno.writeTextFileSync(log, '');
  const saved: QuotaWrite[] = [];
  const logs: string[] = [];
  const r = await sendHello({
    profiles: () => [claude2],
    runTool: runOfficialTool,
    saveQuota: (q) => (saved.push(q), Promise.resolve()),
    log: (m) => logs.push(m),
    cwd: `${home}/espaces/hello`,
  });
  assertEquals(r, { sent: ['claude-2'], failed: [] }, logs.join('\n'));
  const fake = Deno.readTextFileSync(log);
  assertStringIncludes(fake, 'PROMPT:hello');
  assertStringIncludes(fake, '--model haiku');
  assertStringIncludes(fake, `CONFIG:${home}/comptes/claude-2`);
  assertStringIncludes(fake, 'APIKEY:absente');
  assert(!fake.includes('--resume'), 'jamais de reprise de session');
  assertEquals(saved.map((q) => [q.profile_id, q.window, q.used_pct]), [['claude-2', 'five_hour', 30]]);
});
