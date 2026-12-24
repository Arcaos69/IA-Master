// Jusqu'à 8 chantiers en même temps, selon les ressources libres : ouverture des places, isolement, redémarrage et
// répartition entre les comptes Claude.
import {
  chantierBranch,
  effectiveSwitchSettings,
  type AiChoice,
  type EngineProfile,
  type MachineLoad,
  type QuotaReading,
} from '@ia-master/core';
import { assert, assertEquals, assertStringIncludes } from 'jsr:@std/assert@1';

import { type ChantierManager, createChantierManager, type ManagerDeps } from '../src/chantiers.ts';
import { createGit } from '../src/git.ts';
import type { ToolRequest, ToolRunner } from '../src/job.ts';
import { memoryStore } from './fake-store.ts';
import { makeRemote, sh } from './helpers.ts';

const GB = 1024 ** 3;
const NOW = Date.parse('2026-12-24T10:00:00Z');
const claude1: EngineProfile = { id: 'claude-1', tool: 'claude', label: 'Claude 1', ready: true, models: [] };
const claude2: EngineProfile = { id: 'claude-2', tool: 'claude', label: 'Claude 2', ready: true, models: [] };
const AFTER = 'a0000000-0000-4000-8000-000000000000';
const NINE = Array.from({ length: 9 }, (_, n) => `${n + 1}0000000-0000-4000-8000-000000000000`);
const EIGHT = NINE.slice(0, 8);

const pause = () => new Promise((r) => setTimeout(r, 20));

/**
 * Neuf chantiers en file sur une grande machine dont on règle l'horloge et la mémoire libre. Les sessions restent
 * ouvertes jusqu'à `open()` (ou jusqu'à leur arrêt).
 */
async function bigMachine(o: { deps?: Partial<ManagerDeps>; choice?: Partial<AiChoice> } = {}) {
  const root = Deno.makeTempDirSync({ prefix: 'ia-places-' });
  const remote = await makeRemote(root);
  const mem = memoryStore();
  mem.addProject({ id: 'p1' });
  mem.addMaster('p1');
  let open = () => {};
  const gate = new Promise<void>((r) => (open = r));
  const state = { now: NOW, load: { availableBytes: 20 * GB, load: 1, cpus: 4 } as MachineLoad | null };
  const published: number[] = [];
  const requests: ToolRequest[] = [];
  const runTool: ToolRunner = async (req) => {
    requests.push(req);
    req.onEvent({ kind: 'session', id: `sess-${requests.length}` });
    await Promise.race([gate, new Promise((r) => req.signal.addEventListener('abort', r))]);
    if (req.signal.aborted) return {};
    Deno.writeTextFileSync(`${req.cwd}/connexion.ts`, 'export const connexion = true;\n');
    req.onEvent({ kind: 'final', text: '**Ce qui a changé** : la page.' });
    return {};
  };
  const create = () =>
    createChantierManager({
      store: o.choice ? { ...mem.store, aiChoice: () => Promise.resolve(o.choice as AiChoice) } : mem.store,
      jobStore: mem.store,
      engineId: 'engine-1',
      engineKind: 'server',
      profiles: () => [claude1, claude2],
      runTool,
      github: (body) =>
        Promise.resolve(
          body.action === 'push_token'
            ? { ok: true, data: { token: 'jeton-de-test', repo: 'antoine/recettes', default_branch: 'main', branch: 'x' } }
            : { ok: true, data: { pr_number: 7, pr_url: 'https://github.com/antoine/recettes/pull/7', created: true } },
        ),
      git: createGit(root),
      remoteUrl: () => remote,
      chantierDir: (id) => `${root}/chantiers/${id}`,
      log: () => {},
      fetchRetryMs: 0,
      flushEveryMs: 0,
      maxParallel: 8,
      now: () => state.now,
      machineLoad: () => state.load,
      onSlots: (n) => published.push(n),
      ...o.deps,
    });
  const manager = create();
  const queue = (id: string, n: number, depends_on: string | null = null) =>
    mem.addTask({
      id,
      project_id: 'p1',
      title: `Chantier ${n}`,
      branch: chantierBranch(id, `Chantier ${n}`),
      run_state: 'queued',
      queued_at: `2026-01-${String(n + 1).padStart(2, '0')}T00:00:00.000Z`,
      depends_on,
    });
  const started = async (count: number) => {
    for (let n = 0; n < 1000 && requests.length < count; n++) await pause();
    assertEquals(requests.length, count);
  };
  /** Une minute passe, puis un passage de la file. */
  const minute = async (from: ChantierManager = manager) => {
    state.now += 60_000;
    await from.tick();
  };
  return {
    remote,
    mem,
    manager,
    create,
    state,
    published,
    requests,
    open: () => open(),
    started,
    minute,
    queue,
    queueNine: () => NINE.forEach((id, n) => queue(id, n + 1)),
    /** Démarre jusqu'à 8 chantiers, comme en vrai : 3 ensemble puis un par minute. */
    fill: async () => {
      await manager.tick();
      await started(3);
      for (let n = 4; n <= 8; n++) {
        await minute();
        await started(n);
      }
    },
    end: async () => {
      open();
      await manager.idle();
      await manager.stop();
      Deno.removeSync(root, { recursive: true });
    },
  };
}

Deno.test('8 places : 3 ensemble, puis une par minute, chacune dans son dossier et sa session ; « après » attend toujours', async () => {
  const h = await bigMachine();
  try {
    h.queue(AFTER, 0, NINE[0]);
    h.queueNine();
    await h.manager.tick();
    await h.started(3);
    await h.manager.tick();
    assertEquals(h.manager.runningIds().length, 3, 'le délai n’est pas passé');
    for (let n = 4; n <= 8; n++) {
      await h.minute();
      await h.started(n);
      assertEquals(h.manager.runningIds().length, n, 'un seul de plus à la fois');
    }
    await h.minute();
    assertEquals(h.manager.runningIds(), EIGHT);
    assertEquals(h.published, [3, 4, 5, 6, 7, 8]);
    assertEquals(h.mem.stateOf(AFTER), 'queued', '« après » attend la fusion');
    assertEquals(h.mem.stateOf(NINE[8]), 'queued', 'le neuvième attend une place');
    assertEquals(new Set(h.requests.map((r) => r.cwd)).size, 8);
    assertEquals(new Set(EIGHT.map((id) => h.mem.tasks.get(id)!.worker_chat_id)).size, 8);

    // En annuler un seul laisse les sept autres travailler (la place libérée reprend au neuvième).
    await h.mem.store.moveTask(NINE[1], ['running'], { run_state: 'cancelled' });
    await h.manager.tick();
    for (let n = 0; n < 500 && h.manager.runningIds().includes(NINE[1]); n++) await pause();
    const others = EIGHT.filter((id) => id !== NINE[1]);
    assert(others.every((id) => h.manager.runningIds().includes(id) && h.mem.stateOf(id) === 'running'));
    h.open();
    await h.manager.idle();
    for (const id of others) {
      const branch = h.mem.tasks.get(id)!.branch;
      assertEquals(h.mem.stateOf(id), 'reported', id);
      assertStringIncludes(await sh(h.remote, 'branch', '--list', branch), branch);
    }
  } finally {
    await h.end();
  }
});

Deno.test('peu de mémoire ou mesure impossible : 3 places', async () => {
  for (const load of [{ availableBytes: 3 * GB, load: 1, cpus: 4 }, null]) {
    const h = await bigMachine();
    try {
      h.state.load = load;
      h.queueNine();
      await h.manager.tick();
      await h.started(3);
      await h.minute();
      await h.minute();
      assertEquals(h.manager.runningIds(), NINE.slice(0, 3));
      assertEquals(h.published, [3]);
    } finally {
      await h.end();
    }
  }
});

Deno.test('la mémoire baisse en cours de route : rien n’est coupé, le nombre publié reste celui des chantiers en cours', async () => {
  const h = await bigMachine();
  try {
    h.queueNine();
    await h.manager.tick();
    await h.started(3);
    await h.minute();
    await h.started(4);
    await h.minute();
    await h.started(5);
    h.state.load = { availableBytes: GB, load: 1, cpus: 4 };
    await h.minute();
    await h.minute();
    assertEquals(h.manager.runningIds(), NINE.slice(0, 5));
    assert(h.requests.every((r) => !r.signal.aborted));
    assertEquals(h.manager.openSlots(), 5);
    assertEquals(h.published, [3, 4, 5]);
  } finally {
    await h.end();
  }
});

Deno.test('redémarrage avec 8 chantiers en cours : tous remis en file, puis relancés avec leur dossier et leur session', async () => {
  const h = await bigMachine();
  try {
    // Huit seulement : un chantier repris repasse derrière ceux qui attendaient déjà (la base redate son entrée en file).
    EIGHT.forEach((id, n) => h.queue(id, n + 1));
    await h.fill();
    const before = new Map(h.requests.map((r, n) => [r.cwd, { session: `sess-${n + 1}`, profile: r.profile.id }]));
    await h.manager.stop();
    assert(EIGHT.every((id) => h.mem.stateOf(id) === 'running'));

    const next = h.create();
    await next.recover();
    assert(EIGHT.every((id) => h.mem.stateOf(id) === 'queued'));
    await next.tick();
    await h.started(11);
    for (let n = 12; n <= 16; n++) {
      await h.minute(next);
      await h.started(n);
    }
    const resumed = h.requests.slice(8);
    assertEquals(new Set(resumed.map((r) => r.cwd)).size, 8);
    for (const r of resumed) assertEquals({ session: r.resume, profile: r.profile.id }, before.get(r.cwd), r.cwd);
    h.open();
    await next.idle();
    await next.stop();
  } finally {
    await h.end();
  }
});

// Comptes Claude, avec les mesures du cas observé (Claude 1 : 5 h 48 %, semaine 29 % ; Claude 2 : 5 h 3 %, semaine 48 %).
function accounts(five1: number, week1ResetHours: number): () => Promise<QuotaReading[]> {
  const reading = (profile_id: string, window: 'five_hour' | 'seven_day', used_pct: number, hours: number): QuotaReading => ({
    id: `${profile_id}-${window}`,
    label: profile_id,
    owner_id: 'u',
    engine_id: 'engine-1',
    profile_id,
    tool: 'claude',
    window,
    status: null,
    used_pct,
    resets_at: new Date(NOW + hours * 3_600_000).toISOString(),
    source: 'officiel',
    measured_at: new Date(NOW).toISOString(),
  });
  return () =>
    Promise.resolve([
      reading('claude-1', 'five_hour', five1, 3),
      reading('claude-1', 'seven_day', 29, week1ResetHours),
      reading('claude-2', 'five_hour', 3, 3),
      reading('claude-2', 'seven_day', 48, 120),
    ]);
}

const CASES: { name: string; expected: [number, number]; options: Parameters<typeof bigMachine>[0] }[] = [
  { name: 'semaines lointaines : répartis à égalité', expected: [4, 4], options: { deps: { quotas: accounts(48, 120) } } },
  { name: 'semaine de Claude 1 bientôt remise à zéro : tous sur lui (voulu)', expected: [8, 0], options: { deps: { quotas: accounts(48, 24) } } },
  { name: 'Claude 1 à 92 % sur 5 h : tous sur Claude 2', expected: [0, 8], options: { deps: { quotas: accounts(92, 24) } } },
  {
    name: 'mode focus : tous sur le compte du focus',
    expected: [0, 8],
    options: { deps: { quotas: accounts(48, 24), focus: () => Promise.resolve({ profileId: 'claude-2', until: null }) } },
  },
  {
    name: 'mode Urgence : à 92 % sur 5 h, Claude 1 n’est pas bloqué mais passe après Claude 2 (dès 80 %)',
    expected: [0, 8],
    options: { deps: { quotas: accounts(92, 120), switchSettings: () => effectiveSwitchSettings({ until: null }, NOW) } },
  },
  {
    name: 'IA choisie : tous sur le compte choisi',
    expected: [0, 8],
    options: { deps: { quotas: accounts(3, 120) }, choice: { worker_tool: 'claude', worker_profile_id: 'claude-2', worker_model: 'opus' } },
  },
];

for (const c of CASES) {
  Deno.test(`8 démarrages, comptes Claude : ${c.name}`, async () => {
    const h = await bigMachine(c.options);
    try {
      h.queueNine();
      await h.fill();
      const count = (id: string) => h.requests.filter((r) => r.profile.id === id).length;
      assertEquals([count('claude-1'), count('claude-2')], c.expected);
    } finally {
      await h.end();
    }
  });
}
