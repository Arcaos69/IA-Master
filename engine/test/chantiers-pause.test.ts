// Pause manuelle d'un chantier par Antoine : la file, l'arrêt de la session, la reprise, la correction du Master.
import { type ActionResult, chantierBranch, type EngineProfile, type Task } from '@ia-master/core';
import { assert, assertEquals, assertFalse, assertMatch, assertStringIncludes } from 'jsr:@std/assert@1';

import { createChantierManager } from '../src/chantiers.ts';
import type { GithubCall } from '../src/depot.ts';
import { createGit } from '../src/git.ts';
import type { ToolRequest, ToolRunner } from '../src/job.ts';
import { runMasterActions } from '../src/master-actions.ts';
import { memoryStore } from './fake-store.ts';
import { makeRemote } from './helpers.ts';

const TOKEN = 'gho_SENTINELPAUSE0123456789abcdefABCDEF';
const claude1: EngineProfile = { id: 'claude-1', tool: 'claude', label: 'Claude 1', ready: true, models: [] };
const ID1 = '3f9a1c2b-0000-4000-8000-000000000001';
const ID2 = '4a0b2d3c-0000-4000-8000-000000000002';
const ID3 = '5b1c3e4d-0000-4000-8000-000000000003';
const PAUSED_AT = '2026-12-09T10:05:00.000Z';

const github: GithubCall = (body) => {
  switch (body.action) {
    case 'push_token':
      return Promise.resolve({ ok: true, data: { token: TOKEN, repo: 'antoine/recettes', default_branch: 'main', branch: 'x' } });
    case 'pr':
      return Promise.resolve({ ok: true, data: { pr_number: 7, pr_url: 'https://github.com/antoine/recettes/pull/7', created: true } });
    case 'close_pr':
      return Promise.resolve({ ok: true, data: { closed: true, branch_deleted: true } });
    default:
      return Promise.resolve({ ok: true, data: { merged: true, message: 'PR fusionnée.' } });
  }
};

type Script = (req: ToolRequest, call: number) => void | Promise<void>;

function fakeClaude(requests: ToolRequest[], script: Script): ToolRunner {
  const summary = '**Ce qui a changé** : la page.\n**Ce qui a été vérifié** : npm test OK.\n**Risques restants** : aucun.';
  return async (req) => {
    requests.push(req);
    req.onEvent({ kind: 'session', id: `sess-${requests.length}` });
    await script(req, requests.length);
    if (req.signal.aborted) return {};
    req.onEvent({ kind: 'delta', text: summary.slice(0, 10) });
    req.onEvent({ kind: 'final', text: summary, usage: { output_tokens: 12 } });
    return {};
  };
}

const waitAbort = (req: ToolRequest) =>
  new Promise<void>((resolve) => {
    if (req.signal.aborted) return resolve();
    req.signal.addEventListener('abort', () => resolve());
  });

async function harness(o: { script?: Script; maxParallel?: number; held?: Set<string>; now?: () => number } = {}) {
  const root = Deno.makeTempDirSync({ prefix: 'ia-pause-' });
  const remote = await makeRemote(root);
  const mem = memoryStore();
  mem.addProject({ id: 'p1' });
  const masterId = mem.addMaster('p1');
  const requests: ToolRequest[] = [];
  const prs: string[] = [];
  const gh: GithubCall = (body) => {
    if (body.action === 'pr') prs.push(String(body.task_id));
    return github(body);
  };
  const manager = createChantierManager({
    store: o.held ? { ...mem.store, heldTaskIds: () => Promise.resolve(o.held!) } : mem.store,
    jobStore: mem.store,
    engineId: 'engine-1',
    engineKind: 'server',
    profiles: () => [claude1],
    runTool: fakeClaude(requests, o.script ?? ((req) => Deno.writeTextFileSync(`${req.cwd}/connexion.ts`, 'export const connexion = true;\n'))),
    github: gh,
    git: createGit(root),
    remoteUrl: () => remote,
    chantierDir: (id) => `${root}/chantiers/${id}`,
    log: () => {},
    fetchRetryMs: 0,
    maxParallel: o.maxParallel,
    now: o.now,
    stallMs: 1,
    mergeRetryMs: 0,
    flushEveryMs: 0,
  });
  const queue = (id: string, title: string, extra: Partial<Task> = {}) =>
    mem.addTask({ id, project_id: 'p1', title, branch: chantierBranch(id, title), run_state: 'queued', ...extra });
  return {
    root,
    mem,
    masterId,
    requests,
    prs,
    manager,
    queue,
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

Deno.test('pause : un chantier en file en pause ne démarre pas, le suivant démarre, aucune alerte de file bloquée', async () => {
  const h = await harness({ maxParallel: 1, now: () => Date.parse('2026-12-09T12:00:00Z') });
  try {
    h.queue(ID1, 'Premier', { paused_at: PAUSED_AT });
    h.queue(ID2, 'Deuxième');
    h.queue(ID3, 'Après le premier', { depends_on: ID1 });
    await h.run();
    assertEquals(h.mem.stateOf(ID1), 'queued', 'le chantier en pause reste en file');
    assertEquals(h.mem.tasks.get(ID1)!.attempt, 0);
    assertEquals(h.mem.stateOf(ID2), 'reported', 'le suivant est passé devant');
    assertEquals(h.mem.stateOf(ID3), 'queued', 'celui qui l’attend continue d’attendre');
    assertFalse(h.mem.tasks.get(ID3)!.attention.includes('abandonn'), 'pas de message « abandonné »');
    const texts = h.mem.messagesOf(h.masterId).map((m) => m.content);
    assert(texts.some((t) => t.includes('Antoine a mis ce chantier en pause.')), 'le Master est prévenu');
    assertFalse(texts.some((t) => t.includes('abandonn') || t.includes('bloquée')));
    // La pause est annoncée une seule fois.
    await h.run();
    assertEquals(h.mem.messagesOf(h.masterId).filter((m) => m.content.includes('mis ce chantier en pause')).length, 1);
  } finally {
    await h.clean();
  }
});

Deno.test('pause : un chantier en cours est arrêté, revient en file sans rapport ni échec ; la reprise relance la même session sans nouvelle tentative', async () => {
  let started: () => void = () => {};
  const running = new Promise<void>((r) => (started = r));
  const h = await harness({
    script: async (req, call) => {
      if (call > 1) return;
      Deno.writeTextFileSync(`${req.cwd}/travail.ts`, 'export const a = 1;\n');
      started();
      await waitAbort(req);
    },
  });
  try {
    h.queue(ID1, 'Écran de connexion');
    await h.manager.tick();
    await running;
    assertEquals(h.mem.tasks.get(ID1)!.attempt, 1);
    // Antoine met en pause.
    h.mem.tasks.get(ID1)!.paused_at = PAUSED_AT;
    await h.manager.tick();
    await h.manager.idle();
    const paused = h.mem.tasks.get(ID1)!;
    assertEquals(paused.run_state, 'queued');
    assertEquals(paused.attempt, 0, 'la tentative interrompue ne compte pas');
    assertEquals(paused.paused_at, PAUSED_AT);
    assertEquals(paused.last_report, '');
    assertEquals(h.prs, [], 'ni PR ni rapport');
    assertFalse(h.mem.messagesOf(h.masterId).some((m) => m.kind === 'report' || m.content.includes('échoué')));
    assertEquals(await Deno.stat(`${h.requests[0].cwd}/travail.ts`).then(() => true, () => false), true, 'dossier gardé');

    // Tant qu'il est en pause, rien ne le relance.
    await h.run();
    assertEquals(h.requests.length, 1);
    assertEquals(h.mem.stateOf(ID1), 'queued');

    // Reprise : même session Claude Code, message court de reprise, attempt à 1 (pas 2).
    h.mem.tasks.get(ID1)!.paused_at = null;
    await h.run();
    assertEquals(h.requests.length, 2);
    assertEquals(h.requests[1].resume, 'sess-1', 'même session');
    assertEquals(h.requests[1].cwd, h.requests[0].cwd, 'même dossier');
    assertStringIncludes(h.requests[1].prompt, 'Reprise après une pause manuelle');
    assertEquals(h.mem.tasks.get(ID1)!.attempt, 1);
    assertEquals(h.mem.stateOf(ID1), 'reported');
    assert(h.mem.messagesOf(h.masterId).some((m) => m.content.includes('Antoine a repris ce chantier.')));
  } finally {
    await h.clean();
  }
});

Deno.test('pause : une correction du Master arrivée pendant la pause ne relance rien et part à la reprise', async () => {
  const h = await harness();
  try {
    h.queue(ID1, 'Connexion');
    await h.run();
    const chatId = h.mem.tasks.get(ID1)!.worker_chat_id!;
    await h.mem.store.addMessage(chatId, { role: 'user', content: 'Le test X échoue : corrige-le.' });
    await h.mem.store.moveTask(ID1, ['reported'], { run_state: 'queued', attention: '' });
    h.mem.tasks.get(ID1)!.paused_at = PAUSED_AT;
    await h.run();
    assertEquals(h.requests.length, 1, 'rien n’est relancé');
    assertEquals(h.mem.stateOf(ID1), 'queued');
    h.mem.tasks.get(ID1)!.paused_at = null;
    await h.run();
    assertEquals(h.requests.length, 2);
    assertStringIncludes(h.requests[1].prompt, 'Le test X échoue : corrige-le.');
  } finally {
    await h.clean();
  }
});

Deno.test('pause et reprise programmée : le chantier ne repart que quand les deux sont levées', async () => {
  const held = new Set<string>([ID1]);
  const h = await harness({ held });
  try {
    h.queue(ID1, 'Connexion', { paused_at: PAUSED_AT });
    await h.run();
    assertEquals(h.requests.length, 0, 'en pause et programmé');
    held.clear();
    await h.run();
    assertEquals(h.requests.length, 0, 'programmation levée, mais toujours en pause');
    h.mem.tasks.get(ID1)!.paused_at = null;
    held.add(ID1);
    await h.run();
    assertEquals(h.requests.length, 0, 'pause levée, mais reprise programmée toujours en attente');
    held.clear();
    await h.run();
    assertEquals(h.requests.length, 1);
  } finally {
    await h.clean();
  }
});

Deno.test('pause : « corriger » du Master est enregistré sans relancer le chantier, « fermer » reste possible', async () => {
  const h = await harness();
  try {
    h.queue(ID1, 'Connexion', { paused_at: PAUSED_AT, worker_chat_id: 'chat-w' });
    const text = (kind: string, body: unknown) => `\`\`\`${kind}\n${JSON.stringify(body)}\n\`\`\``;
    const act = async (content: string): Promise<ActionResult> => {
      const message = await h.mem.store.addMessage(h.masterId, { role: 'assistant', content, status: 'done', profile_id: 'claude-1', model: 'opus' });
      const deps = { store: h.mem.store, manager: h.manager, github, engineId: 'engine-1', log: () => {} };
      return (await runMasterActions(deps, { chatId: h.masterId, projectId: 'p1', messageId: message.id, text: content }))[0];
    };
    const r = await act(text('corriger', { chantier: ID1, prompt: 'Le test X échoue : corrige-le puis relance npm test.' }));
    assertEquals(r.status, 'queued');
    assertMatch(r.message, /en pause/);
    const task = h.mem.tasks.get(ID1)!;
    assertEquals(task.run_state, 'queued');
    assert(task.paused_at, 'la pause est gardée');
    assertEquals(h.manager.runningIds(), []);
    assert(h.mem.messagesOf('chat-w').some((m) => m.content.includes('Le test X échoue')), 'correction enregistrée');
    const closed = await act(text('fermer', { chantier: ID1 }));
    assertEquals(closed.status, 'done');
    assertEquals(h.mem.stateOf(ID1), 'cancelled');
  } finally {
    await h.clean();
  }
});
