// Mise à jour automatique du serveur : horloge et dépendances injectées.
import { assertEquals } from 'jsr:@std/assert@1';

import {
  type AttemptState,
  type AutoUpdateDeps,
  autoUpdateTick,
  CLAUDE_EVERY_MS,
  engineIsFree,
  isNewer,
  RETRY_SAME_VERSION_MS,
  startAutoUpdate,
} from '../src/auto-update.ts';

function setup(o: Partial<AutoUpdateDeps> & { published?: string | Error; free?: boolean } = {}) {
  const calls = { restart: 0, claude: 0, redetect: 0, logs: [] as string[] };
  let t = 1_000_000;
  let saved: AttemptState | null = null;
  const deps: AutoUpdateDeps = {
    currentVersion: '1.0.10',
    fetchVersion: async () => {
      if (o.published instanceof Error) throw o.published;
      return o.published ?? '1.0.11\n';
    },
    isFree: async () => o.free ?? true,
    restart: () => void calls.restart++,
    updateClaude: async () => {
      calls.claude++;
      return true;
    },
    redetect: async () => void calls.redetect++,
    state: { load: () => saved, save: (s) => void (saved = s) },
    log: (m) => calls.logs.push(m),
    now: () => t,
    ...o,
  };
  const ctx = { lastClaudeAt: t, fetchFailed: false };
  return { deps, ctx, calls, advance: (ms: number) => void (t += ms), saved: () => saved };
}

Deno.test('version : les nombres sont comparés, pas les chaînes', () => {
  assertEquals(isNewer('1.0.100', '1.0.99'), true);
  assertEquals(isNewer('1.0.9', '1.0.10'), false);
  assertEquals(isNewer('1.0.10', '1.0.10'), false);
  assertEquals(isNewer('n’importe quoi', '1.0.10'), false);
});

Deno.test('redémarre si la version publiée est plus récente et le moteur libre', async () => {
  const s = setup();
  assertEquals(await autoUpdateTick(s.deps, s.ctx), 'restart');
  assertEquals(s.calls.restart, 1);
  assertEquals(s.calls.logs, ['Nouveau moteur 1.0.11 disponible, redémarrage (rien ne tourne).']);
  assertEquals(s.saved()?.version, '1.0.11');
});

Deno.test('ne redémarre pas si le moteur est occupé', async () => {
  const s = setup({ free: false });
  assertEquals(await autoUpdateTick(s.deps, s.ctx), 'none');
  assertEquals(s.calls.restart, 0);
});

Deno.test('revérifie « libre » juste avant de redémarrer', async () => {
  const answers = [true, false];
  const s = setup({ isFree: async () => answers.shift() ?? false });
  assertEquals(await autoUpdateTick(s.deps, s.ctx), 'none');
  assertEquals(s.calls.restart, 0);
});

Deno.test('ne redémarre pas si la version est égale ou plus ancienne', async () => {
  for (const published of ['1.0.10', '1.0.9']) {
    const s = setup({ published });
    assertEquals(await autoUpdateTick(s.deps, s.ctx), 'none');
    assertEquals(s.calls.restart, 0);
  }
});

Deno.test('garde-fou : un seul redémarrage par 6 h pour la même version', async () => {
  const s = setup();
  assertEquals(await autoUpdateTick(s.deps, s.ctx), 'restart');
  s.advance(30 * 60_000);
  assertEquals(await autoUpdateTick(s.deps, s.ctx), 'none');
  s.advance(RETRY_SAME_VERSION_MS);
  assertEquals(await autoUpdateTick(s.deps, s.ctx), 'restart');
  assertEquals(s.calls.restart, 2);
});

Deno.test('garde-fou : une version encore plus récente n’est pas bloquée', async () => {
  let published = '1.0.11';
  const s = setup({ fetchVersion: async () => published });
  await autoUpdateTick(s.deps, s.ctx);
  published = '1.0.12';
  s.advance(60_000);
  assertEquals(await autoUpdateTick(s.deps, s.ctx), 'restart');
});

Deno.test('lecture impossible : journalisée une seule fois, aucun effet', async () => {
  const s = setup({ published: new Error('HTTP 404') });
  await autoUpdateTick(s.deps, s.ctx);
  await autoUpdateTick(s.deps, s.ctx);
  assertEquals(s.calls.restart, 0);
  assertEquals(s.calls.logs.length, 1);
});

Deno.test('Claude Code : mis à jour toutes les 6 h seulement si libre, détection relancée si la version change', async () => {
  const s = setup({ published: '1.0.10' });
  await autoUpdateTick(s.deps, s.ctx);
  assertEquals(s.calls.claude, 0);
  s.advance(CLAUDE_EVERY_MS);
  const busy = setup({ published: '1.0.10', free: false });
  busy.advance(CLAUDE_EVERY_MS);
  await autoUpdateTick(busy.deps, busy.ctx);
  assertEquals(busy.calls.claude, 0);
  await autoUpdateTick(s.deps, s.ctx);
  assertEquals([s.calls.claude, s.calls.redetect, s.calls.restart], [1, 1, 0]);
  await autoUpdateTick(s.deps, s.ctx);
  assertEquals(s.calls.claude, 1);
});

Deno.test('mode bureau : aucune minuterie, aucun effet', async () => {
  const s = setup();
  const h = startAutoUpdate(s.deps, 'desktop');
  h.stop();
  assertEquals(s.calls.restart, 0);
});

Deno.test('mode serveur : les minuteries sont nettoyées à l’arrêt (sinon Deno signale une fuite)', () => {
  const s = setup();
  startAutoUpdate(s.deps, 'server').stop();
});

function fakeDb(chats: unknown, commands: unknown) {
  const q = (r: unknown) => {
    const b: Record<string, unknown> = {};
    for (const m of ['select', 'eq', 'in']) b[m] = () => b;
    b.limit = () => Promise.resolve(r);
    return b;
  };
  return { from: (t: string) => q(t === 'chat_messages' ? chats : commands) } as never;
}

Deno.test('« libre » : chantier, réponse, commande, erreur de lecture = occupé', async () => {
  const none = { data: [], error: null };
  const some = { data: [{ id: 'x' }], error: null };
  const ok = (db: never, ids: string[] = []) => engineIsFree({ db, engineId: 'e', runningIds: () => ids });
  assertEquals(await ok(fakeDb(none, none)), true);
  assertEquals(await ok(fakeDb(none, none), ['chantier']), false);
  assertEquals(await ok(fakeDb(some, none)), false);
  assertEquals(await ok(fakeDb(none, some)), false);
  assertEquals(await ok(fakeDb({ data: null, error: { message: 'x' } }, none)), false);
  assertEquals(await engineIsFree({ db: fakeDb(none, none), engineId: 'e', runningIds: () => [], inFlight: () => 1 }), false);
  assertEquals(await engineIsFree({ db: {} as never, engineId: 'e', runningIds: () => [] }), false);
});
