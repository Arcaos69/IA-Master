// GitHub déconnecté (not_connected / reconnect) : le chantier attend au lieu d'échouer, puis repart tout seul.
import { chantierBranch, type EngineProfile } from '@ia-master/core';
import { assert, assertEquals, assertFalse } from 'jsr:@std/assert@1';

import { createChantierManager } from '../src/chantiers.ts';
import type { GithubCall } from '../src/depot.ts';
import { createGit } from '../src/git.ts';
import type { ToolRequest, ToolRunner } from '../src/job.ts';
import { GITHUB_OFF_MESSAGE } from '../src/worker.ts';
import { memoryStore } from './fake-store.ts';
import { makeRemote } from './helpers.ts';

const claude1: EngineProfile = { id: 'claude-1', tool: 'claude', label: 'Claude 1', ready: true, models: [] };
const ID1 = '3f9a1c2b-0000-4000-8000-000000000001';
const TOKEN = 'jeton-factice-1';

async function harness(failOn: 'start' | 'final', failCode: string = 'reconnect') {
  const root = Deno.makeTempDirSync({ prefix: 'ia-ghoff-' });
  const remote = await makeRemote(root);
  const mem = memoryStore();
  mem.addProject({ id: 'p1' });
  const masterId = mem.addMaster('p1');
  const requests: ToolRequest[] = [];
  let pushTokenCalls = 0;
  let off = failOn === 'start';
  let clock = Date.parse('2026-12-18T10:00:00Z');
  const github: GithubCall = (body) => {
    switch (body.action) {
      case 'push_token':
        pushTokenCalls++;
        if (off) return Promise.resolve({ ok: false, code: failCode, message: 'Reconnecte GitHub.' });
        return Promise.resolve({ ok: true, data: { token: TOKEN, repo: 'antoine/recettes', default_branch: 'main', branch: 'x' } });
      case 'pr':
        return Promise.resolve({ ok: true, data: { pr_number: 7, pr_url: 'https://github.com/antoine/recettes/pull/7', created: true } });
      default:
        return Promise.resolve({ ok: true, data: {} });
    }
  };
  const summary = '**Ce qui a changé** : la page.\n**Ce qui a été vérifié** : npm test OK.\n**Risques restants** : aucun.';
  const runTool: ToolRunner = (req) => {
    requests.push(req);
    req.onEvent({ kind: 'session', id: `sess-${requests.length}` });
    Deno.writeTextFileSync(`${req.cwd}/connexion.ts`, 'export const connexion = true;\n');
    // Le travail est fini : GitHub se déconnecte avant la poussée finale.
    if (failOn === 'final') off = true;
    req.onEvent({ kind: 'final', text: summary, usage: { output_tokens: 12 } });
    return Promise.resolve({});
  };
  const manager = createChantierManager({
    store: mem.store,
    jobStore: mem.store,
    engineId: 'engine-1',
    engineKind: 'server',
    profiles: () => [claude1],
    runTool,
    github,
    git: createGit(root),
    remoteUrl: () => remote,
    chantierDir: (id) => `${root}/chantiers/${id}`,
    log: () => {},
    fetchRetryMs: 0,
    now: () => clock,
    githubRetryMs: 5 * 60_000,
    stallMs: 1,
    mergeRetryMs: 0,
    flushEveryMs: 0,
  });
  mem.addTask({ id: ID1, project_id: 'p1', title: 'Connexion', branch: chantierBranch(ID1, 'Connexion'), run_state: 'queued' });
  return {
    mem,
    masterId,
    requests,
    manager,
    calls: () => pushTokenCalls,
    reconnect: () => (off = false),
    advance: (ms: number) => (clock += ms),
    run: async () => {
      await manager.tick();
      await manager.idle();
    },
    clean: async () => {
      await manager.stop();
      Deno.removeSync(root, { recursive: true });
    },
  };
}

for (const code of ['reconnect', 'not_connected']) {
  Deno.test(`GitHub déconnecté au démarrage (${code}) : en attente sans échec ni tentative, Master prévenu une fois, reprise toute seule`, async () => {
    const h = await harness('start', code);
    try {
      await h.run();
      const waiting = h.mem.tasks.get(ID1)!;
      assertEquals(waiting.run_state, 'queued', 'pas en échec');
      assertEquals(waiting.attempt, 0, 'aucune tentative comptée');
      assertEquals(waiting.attention, GITHUB_OFF_MESSAGE);
      assertEquals(h.requests.length, 0);
      const notices = h.mem.messagesOf(h.masterId).filter((m) => m.content.includes(GITHUB_OFF_MESSAGE));
      assertEquals(notices.length, 1, 'Master prévenu');
      assertFalse(h.mem.messagesOf(h.masterId).some((m) => m.content.includes('échoué')));
      assertEquals(h.mem.messagesOf(h.masterId).filter((m) => m.role === 'assistant').length, 0, 'sans réveil du Master');

      // Avant 5 minutes, GitHub n'est même pas interrogé.
      const before = h.calls();
      h.advance(60_000);
      await h.run();
      assertEquals(h.calls(), before);

      // Après 5 minutes, GitHub est toujours déconnecté : une nouvelle attente, sans nouvelle alerte.
      h.advance(5 * 60_000);
      await h.run();
      assertEquals(h.calls(), before + 1);
      assertEquals(h.mem.stateOf(ID1), 'queued');
      assertEquals(h.mem.tasks.get(ID1)!.attempt, 0);
      assertEquals(h.mem.messagesOf(h.masterId).filter((m) => m.content.includes(GITHUB_OFF_MESSAGE)).length, 1);

      // Antoine reconnecte : le chantier repart seul à la prochaine vérification.
      h.reconnect();
      h.advance(5 * 60_000);
      await h.run();
      assertEquals(h.mem.stateOf(ID1), 'reported');
      assertEquals(h.mem.tasks.get(ID1)!.attempt, 1);
      assertEquals(h.requests.length, 1);
    } finally {
      await h.clean();
    }
  });
}

Deno.test('GitHub déconnecté à la poussée finale : travail gardé, pas de rapport ni d’échec, reprise sans relancer Claude Code', async () => {
  const h = await harness('final');
  try {
    await h.run();
    const waiting = h.mem.tasks.get(ID1)!;
    assertEquals(waiting.run_state, 'queued', 'pas en échec');
    assertEquals(waiting.attempt, 0);
    assertEquals(waiting.attention, GITHUB_OFF_MESSAGE);
    assertEquals(waiting.last_report, '');
    assert(waiting.worker_chat_id, 'conversation du chantier gardée');
    assertFalse(h.mem.messagesOf(h.masterId).some((m) => m.kind === 'report' || m.content.includes('échoué')));

    h.reconnect();
    h.advance(5 * 60_000);
    await h.run();
    assertEquals(h.requests.length, 1, 'Claude Code n’est pas relancé');
    assertEquals(h.mem.stateOf(ID1), 'reported');
    assert(h.mem.tasks.get(ID1)!.last_report.includes('https://github.com/antoine/recettes/pull/7'), 'la PR est ouverte à la reprise');
  } finally {
    await h.clean();
  }
});
