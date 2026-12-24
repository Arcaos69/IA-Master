// Chantiers de bout en bout (sans réseau) : base en mémoire, vrai git avec un « GitHub » local, faux Claude Code.
import { type AiChoice, chantierBranch, type EngineProfile, type MachineLoad, type QuotaReading, type Task } from '@ia-master/core';
import { assert, assertEquals, assertFalse, assertMatch, assertStringIncludes } from 'jsr:@std/assert@1';

import { createChantierManager, type ChantierManager, pickMasterProfile } from '../src/chantiers.ts';
import type { GithubCall } from '../src/depot.ts';
import { createGit, type GitRunner } from '../src/git.ts';
import type { ToolRequest, ToolRunner } from '../src/job.ts';
import { installKit } from '../src/worker.ts';
import { memoryStore } from './fake-store.ts';
import { filesContaining, makeRemote, sh, waitFor } from './helpers.ts';

const TOKEN = 'gho_SENTINELCHANTIER0123456789abcdefABCDEF';
const B64 = btoa(`x-access-token:${TOKEN}`);
const claude1: EngineProfile = { id: 'claude-1', tool: 'claude', label: 'Claude 1', ready: true, models: [] };
const claude2: EngineProfile = { id: 'claude-2', tool: 'claude', label: 'Claude 2', ready: true, models: [] };
const gemini: EngineProfile = { id: 'antigravity', tool: 'antigravity', label: 'Gemini', ready: true, models: [] };

const ID1 = '3f9a1c2b-0000-4000-8000-000000000001';
const ID2 = '4a0b2d3c-0000-4000-8000-000000000002';
const ID3 = '5b1c3e4d-0000-4000-8000-000000000003';

type GithubLog = Record<string, unknown>[];

/** Faux « github » : donne le jeton comme la vraie fonction, ouvre une PR n° 7, fusionne ou attend selon le scénario. */
function fakeGithub(
  log: GithubLog,
  options: { merge?: (n: number) => Record<string, unknown>; pushToken?: () => ReturnType<GithubCall>; pr?: () => ReturnType<GithubCall> } = {},
): GithubCall {
  let merges = 0;
  return (body) => {
    log.push(body);
    switch (body.action) {
      case 'push_token':
        return options.pushToken?.() ?? Promise.resolve({ ok: true, data: { token: TOKEN, repo: 'antoine/recettes', default_branch: 'main', branch: 'x' } });
      case 'pr':
        return options.pr?.() ?? Promise.resolve({ ok: true, data: { pr_number: 7, pr_url: 'https://github.com/antoine/recettes/pull/7', created: true } });
      case 'merge':
        return Promise.resolve({ ok: true, data: options.merge?.(++merges) ?? { merged: true, message: 'PR fusionnée (squash). 1 test réussi.' } });
      case 'close_pr':
        return Promise.resolve({ ok: true, data: { closed: true, branch_deleted: true } });
      default:
        return Promise.resolve({ ok: false, code: 'unknown', message: 'action inconnue' });
    }
  };
}

type Script = (req: ToolRequest, call: number) => void | Promise<void>;

/** Faux Claude Code : exécute le script (il écrit dans le dossier de travail), puis répond. */
function fakeClaude(requests: ToolRequest[], script: Script, summary = '**Ce qui a changé** : la page.\n**Ce qui a été vérifié** : npm test OK.\n**Risques restants** : aucun.'): ToolRunner {
  return async (req) => {
    requests.push(req);
    req.onEvent({ kind: 'session', id: `sess-${requests.length}` });
    await script(req, requests.length);
    req.onEvent({ kind: 'delta', text: summary.slice(0, 10) });
    req.onEvent({ kind: 'final', text: summary, usage: { output_tokens: 12 } });
    return {};
  };
}

async function harness(
  o: {
    script?: Script;
    profiles?: EngineProfile[];
    project?: Record<string, unknown>;
    github?: Parameters<typeof fakeGithub>[1];
    maxParallel?: number;
    summary?: string;
    /** Choix des IA enregistré par l'utilisateur (absent = réglage par défaut). */
    choice?: Partial<AiChoice>;
    /** Horloge et délai de file bloquée injectés (tests de la file arrêtée). */
    now?: () => number;
    stallMs?: number;
    /** Mesures de quotas, lues avec un délai comme en vrai (elles se glissent entre le choix du compte et le départ). */
    quotas?: () => Promise<QuotaReading[]>;
    /** Autres dépendances du gestionnaire : ressources de la machine, focus, seuils, publication des places. */
    deps?: Partial<Parameters<typeof createChantierManager>[0]>;
    /** Enveloppe du git du moteur (pour simuler un fetch qui échoue). */
    wrapGit?: (git: GitRunner) => GitRunner;
  } = {},
) {
  const root = Deno.makeTempDirSync({ prefix: 'ia-chantiers-' });
  const remote = await makeRemote(root);
  const mem = memoryStore();
  mem.addProject({ id: 'p1', ...o.project });
  const masterId = mem.addMaster('p1');
  const github: GithubLog = [];
  const requests: ToolRequest[] = [];
  const logs: string[] = [];
  const profiles = o.profiles ?? [claude1];
  const create = () => createChantierManager({
    store: o.choice ? { ...mem.store, aiChoice: () => Promise.resolve(o.choice as AiChoice) } : mem.store,
    jobStore: mem.store,
    engineId: 'engine-1',
    engineKind: 'server',
    profiles: () => profiles,
    runTool: fakeClaude(requests, o.script ?? ((req) => Deno.writeTextFileSync(`${req.cwd}/connexion.ts`, 'export const connexion = true;\n')), o.summary),
    github: fakeGithub(github, o.github),
    git: o.wrapGit ? o.wrapGit(createGit(root)) : createGit(root),
    remoteUrl: () => remote,
    chantierDir: (id) => `${root}/chantiers/${id}`,
    log: (m) => logs.push(m),
    fetchRetryMs: 0,
    maxParallel: o.maxParallel,
    now: o.now,
    stallMs: o.stallMs,
    quotas: o.quotas,
    mergeRetryMs: 0,
    flushEveryMs: 0,
    ...o.deps,
  });
  const manager = create();
  const queue =(id: string, title: string, extra: Partial<Task> = {}) =>
    mem.addTask({ id, project_id: 'p1', title, branch: chantierBranch(id, title), run_state: 'queued', ...extra });
  return {
    root,
    remote,
    mem,
    masterId,
    github,
    requests,
    logs,
    manager,
    /** Un moteur neuf sur la même base et les mêmes dossiers (redémarrage). */
    create,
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

Deno.test('chantier de bout en bout : clone, travail de Claude Code, commit, poussée, PR, rapport au Master', async () => {
  const h = await harness({ summary: '**Ce qui a changé** : connexion.\n**Ce qui a été vérifié** : npm test OK.\n**Risques restants** : aucun.' });
  try {
    const task = h.queue(ID1, 'Écran de connexion');
    await h.run();

    // État : rapporté, avec le rapport et la PR (écrite par la fonction « github », simulée ici).
    const done = h.mem.tasks.get(ID1)!;
    assertEquals(done.run_state, 'reported');
    assertEquals(done.attempt, 1);
    assertEquals(done.engine_id, 'engine-1');
    assertEquals(done.status, 'in_progress');
    assertStringIncludes(done.last_report, 'Rapport du chantier « Écran de connexion » [3f9a1c2b], tentative 1.');
    assertStringIncludes(done.last_report, 'PR : #7 https://github.com/antoine/recettes/pull/7');
    assertStringIncludes(done.last_report, 'connexion.ts');
    assertStringIncludes(done.last_report, '+export const connexion = true;');
    assertStringIncludes(done.last_report, '**Ce qui a changé** : connexion.');

    // La branche du chantier est sur le « GitHub » ; main n'a pas bougé.
    assertStringIncludes(await sh(h.remote, 'branch', '--list', task.branch), task.branch);
    assertEquals((await sh(h.remote, 'log', '-1', '--format=%s', task.branch)).trim(), 'Écran de connexion');
    assertEquals((await sh(h.remote, 'log', '--format=%s', 'main')).trim(), 'Départ');

    // Claude Code : session de travail avec ses permissions, son dossier, son contexte, sa conversation.
    assertEquals(h.requests.length, 1);
    const req = h.requests[0];
    assertEquals(req.mode, 'worker');
    assertEquals(req.model, 'sonnet');
    assertEquals(req.effort, 'medium');
    assert(req.cwd.endsWith(`/chantiers/${ID1}/code`), req.cwd);
    assertStringIncludes(req.prompt, 'Objectif : ajouter la page.');
    assertStringIncludes(req.systemContext ?? '', 'Tu ne pousses pas');
    assertEquals(req.resume, null);
    const workerChat = h.mem.chats.get(done.worker_chat_id!)!;
    assertEquals(workerChat.kind, 'worker');
    assertEquals(workerChat.sessions, { 'claude-1': 'sess-1' });
    assertEquals(h.mem.messagesOf(workerChat.id).map((m) => [m.role, m.status]), [['user', 'done'], ['assistant', 'done']]);

    // Le Master reçoit le rapport comme un message automatique, puis une réponse (Claude Opus) est demandée.
    const master = h.mem.messagesOf(h.masterId);
    assertEquals(master.map((m) => [m.role, m.kind, m.status]), [['user', 'report', 'done'], ['assistant', 'text', 'pending']]);
    assertEquals(master[0].chantier_id, ID1);
    assertEquals(master[0].content, done.last_report);
    // Réaction automatique au rapport : Sonnet (Opus seulement quand Antoine écrit).
    assertEquals([master[1].profile_id, master[1].model, master[1].engine_id], ['claude-1', 'sonnet', 'engine-1']);

    // Le jeton : demandé deux fois (clone, poussée), jamais écrit nulle part.
    assertEquals(h.github.filter((g) => g.action === 'push_token').length, 2);
    assertEquals(h.github.map((g) => g.action), ['push_token', 'push_token', 'pr']);
    assertEquals(filesContaining(h.root, [TOKEN, B64]), []);
    const everything = JSON.stringify([...h.mem.messages, ...h.mem.tasks.values(), ...h.logs]);
    assertFalse(everything.includes(TOKEN));
    assertFalse(everything.includes(B64));
    assertFalse(Deno.readTextFileSync(`${h.root}/chantiers/${ID1}/code/.git/config`).includes('extraheader'));
  } finally {
    await h.clean();
  }
});

Deno.test('trois places : trois chantiers indépendants partent ensemble sur les deux comptes, le quatrième attend', async () => {
  let release = () => {};
  const gate = new Promise<void>((r) => (release = r));
  const h = await harness({
    maxParallel: 3,
    profiles: [claude1, claude2],
    quotas: () => new Promise((r) => setTimeout(() => r([]), 10)),
    script: async (req) => {
      await gate;
      Deno.writeTextFileSync(`${req.cwd}/connexion.ts`, 'export const connexion = true;\n');
    },
  });
  try {
    const ids = [ID1, ID2, ID3, '44444444-4444-4444-8444-444444444444'];
    ids.forEach((id, n) => h.queue(id, `Chantier ${n + 1}`, { queued_at: `2026-01-0${n + 1}T00:00:00.000Z` }));
    await h.manager.tick();
    for (let n = 0; n < 500 && h.requests.length < 3; n++) await new Promise((r) => setTimeout(r, 20));
    assertEquals(h.manager.runningIds(), ids.slice(0, 3));
    assertEquals(h.requests.map((r) => r.profile.id).sort(), ['claude-1', 'claude-1', 'claude-2']);
    assertEquals(new Set(h.requests.map((r) => r.cwd)).size, 3);

    // En arrêter un seul laisse les autres travailler.
    h.manager.abort(ID2);
    release();
    await h.manager.idle();
  } finally {
    release();
    await h.clean();
  }
});

Deno.test('file à 2 (réglage maxParallel) : jamais plus de 2 chantiers en même temps, le plus ancien d’abord, le suivant part dès qu’une place se libère', async () => {
  // Une « porte » par chantier : lequel démarre en premier dépend de la vitesse du clonage, pas de l'ancienneté.
  const gates = new Map<string, () => void>();
  let live = 0;
  let peak = 0;
  const order: string[] = [];
  const h = await harness({
    maxParallel: 2,
    script: async (req) => {
      const id = req.cwd.split('/').at(-2)!;
      order.push(id);
      live++;
      peak = Math.max(peak, live);
      Deno.writeTextFileSync(`${req.cwd}/${order.length}.txt`, 'x');
      await new Promise<void>((resolve) => gates.set(id, resolve));
      live--;
    },
  });
  try {
    h.queue(ID1, 'Premier');
    h.queue(ID2, 'Deuxième');
    h.queue(ID3, 'Troisième');
    await h.manager.tick();
    await waitFor(() => order.length === 2, 'le démarrage des deux premiers chantiers');
    assertEquals(h.manager.runningIds().sort(), [ID1, ID2].sort());
    assertEquals([h.mem.stateOf(ID1), h.mem.stateOf(ID2), h.mem.stateOf(ID3)], ['running', 'running', 'queued']);
    assertEquals(peak, 2);
    // Un tick de plus ne change rien : toutes les places sont prises.
    await h.manager.tick();
    assertEquals(h.manager.runningIds().length, 2);
    assertEquals(h.mem.stateOf(ID3), 'queued');

    // Le premier finit : le troisième démarre tout seul.
    gates.get(ID1)!();
    await waitFor(() => h.mem.stateOf(ID1) === 'reported', 'le rapport du premier chantier');
    await h.manager.tick();
    await waitFor(() => h.mem.stateOf(ID3) === 'running' && order.length === 3, 'le démarrage du troisième chantier');
    assertEquals(h.mem.stateOf(ID1), 'reported');
    assertEquals(h.mem.stateOf(ID3), 'running');
    assertEquals(peak, 2);
    assertEquals(order[2], ID3);
    gates.forEach((open) => open());
    await h.manager.idle();
    // Un 3e passage en parallèle n'a jamais eu lieu.
    assertEquals(peak, 2);
    assertEquals([h.mem.stateOf(ID1), h.mem.stateOf(ID2), h.mem.stateOf(ID3)], ['reported', 'reported', 'reported']);
  } finally {
    gates.forEach((open) => open());
    await h.clean();
  }
});

Deno.test('« après » : un chantier dont la dépendance n’est pas fusionnée ne démarre pas, sans bloquer les suivants ; il part une fois la dépendance fusionnée', async () => {
  // Horloge fixée 5 min après le rapport : la file n'est pas « bloquée », donc aucun événement.
  const h = await harness({ now: () => Date.parse('2026-12-09T10:05:00Z') });
  try {
    h.mem.addTask({ id: ID1, project_id: 'p1', title: 'Base', run_state: 'reported' });
    h.queue(ID2, 'Suite', { depends_on: ID1, queued_at: '2026-01-01T00:00:00.000Z' });
    h.queue(ID3, 'Indépendant', { queued_at: '2026-01-02T00:00:00.000Z' });
    await h.run();
    // Le plus ancien attend, le suivant (sans dépendance) est passé.
    assertEquals([h.mem.stateOf(ID2), h.mem.stateOf(ID3)], ['queued', 'reported']);
    assertEquals(h.mem.tasks.get(ID2)!.attempt, 0);
    assertEquals(h.mem.tasks.get(ID2)!.attention, '');
    await h.run();
    assertEquals(h.mem.stateOf(ID2), 'queued', 'dépendance encore « rapportée » : toujours en attente');
    // Dépendance fusionnée : le chantier démarre.
    h.mem.tasks.get(ID1)!.run_state = 'merged';
    await h.run();
    assertEquals(h.mem.stateOf(ID2), 'reported');
    assertEquals(h.mem.tasks.get(ID2)!.attempt, 1);
    // Aucun bruit pour le Master tant que la dépendance était simplement ouverte.
    assertFalse(h.mem.messagesOf(h.masterId).some((m) => m.kind === 'event'));
  } finally {
    await h.clean();
  }
});

Deno.test('« après » : dépendance fermée = prête ; abandonnée ou en échec = reste en file avec l’explication, Master prévenu une seule fois', async () => {
  const closed = await harness();
  try {
    closed.mem.addTask({ id: ID1, project_id: 'p1', title: 'Base', run_state: 'closed' });
    closed.queue(ID2, 'Suite', { depends_on: ID1 });
    await closed.run();
    assertEquals(closed.mem.stateOf(ID2), 'reported');
  } finally {
    await closed.clean();
  }

  const h = await harness();
  try {
    h.mem.addTask({ id: ID1, project_id: 'p1', title: 'Base', run_state: 'cancelled' });
    h.queue(ID2, 'Suite', { depends_on: ID1 });
    await h.run();
    await h.run();
    const expected = 'Attend « Base », qui a été abandonné ou a échoué : le Master doit décider.';
    assertEquals(h.mem.stateOf(ID2), 'queued');
    assertEquals(h.mem.tasks.get(ID2)!.attention, expected);
    assertEquals(h.requests.length, 0, 'rien n’est lancé');
    const events = h.mem.messagesOf(h.masterId).filter((m) => m.kind === 'event');
    assertEquals(events.length, 1, 'une seule annonce malgré deux passages de la file');
    assertStringIncludes(events[0].content, expected);

    // La dépendance échoue au lieu d'être annulée : même comportement, sans nouvelle annonce.
    h.mem.tasks.get(ID1)!.run_state = 'failed';
    await h.run();
    assertEquals(h.mem.stateOf(ID2), 'queued');
    assertEquals(h.mem.messagesOf(h.masterId).filter((m) => m.kind === 'event').length, 1);

    // Le Master relance la dépendance : le chantier attend de nouveau sans bruit, l'explication disparaît.
    h.mem.tasks.get(ID1)!.run_state = 'reported';
    await h.run();
    assertEquals(h.mem.tasks.get(ID2)!.attention, '');
    assertEquals(h.mem.stateOf(ID2), 'queued');
  } finally {
    await h.clean();
  }
});

Deno.test('file : sur un petit serveur (1 en même temps), un PC laisse les chantiers au serveur, ancienneté respectée', async () => {
  const gates: (() => void)[] = [];
  const h = await harness({
    maxParallel: 1,
    script: async () => {
      await new Promise<void>((resolve) => gates.push(resolve));
    },
  });
  try {
    h.queue(ID2, 'Récent', { queued_at: '2026-12-09T11:00:00.000Z' });
    h.queue(ID1, 'Ancien', { queued_at: '2026-12-09T09:00:00.000Z' });
    await h.manager.tick();
    await waitFor(() => gates.length === 1, 'le démarrage du chantier le plus ancien');
    assertEquals(h.manager.runningIds(), [ID1]);
    assertEquals(h.mem.stateOf(ID2), 'queued');
    gates.forEach((open) => open());
    await h.manager.idle();
  } finally {
    gates.forEach((open) => open());
    await h.clean();
  }

  // Un PC (engineKind « pc ») ne prend rien tant qu'un serveur est en ligne.
  const pc = await harness();
  try {
    const manager = createChantierManager({
      store: pc.mem.store,
      jobStore: pc.mem.store,
      engineId: 'engine-1',
      engineKind: 'pc',
      profiles: () => [claude1],
      runTool: fakeClaude([], () => {}),
      github: fakeGithub([]),
      git: createGit(pc.root),
      remoteUrl: () => pc.remote,
      chantierDir: (id) => `${pc.root}/chantiers/${id}`,
      log: () => {},
    });
    pc.queue(ID1, 'Pour le serveur');
    pc.mem.state.serverOnline = true;
    await manager.tick();
    assertEquals(pc.mem.stateOf(ID1), 'queued');
    pc.mem.state.serverOnline = false;
    await manager.tick();
    await manager.idle();
    assertEquals(pc.mem.stateOf(ID1), 'reported');
    await manager.stop();
  } finally {
    await pc.clean();
  }
});

Deno.test('chantier qui appartient à un autre moteur : ignoré', async () => {
  const h = await harness();
  try {
    h.queue(ID1, 'Ailleurs', { engine_id: 'engine-autre' });
    await h.run();
    assertEquals(h.mem.stateOf(ID1), 'queued');
    assertEquals(h.requests.length, 0);
  } finally {
    await h.clean();
  }
});

Deno.test('Claude Code s’arrête en erreur : chantier « en échec » avec le motif, le Master est prévenu', async () => {
  const h = await harness();
  try {
    const runTool: ToolRunner = (req) => {
      req.onEvent({ kind: 'final', text: '', error: 'Limite d’utilisation de ton abonnement Claude atteinte pour l’instant.' });
      return Promise.resolve({});
    };
    const failing = createChantierManager({
      store: h.mem.store, jobStore: h.mem.store, engineId: 'engine-1', engineKind: 'server', profiles: () => [claude1], runTool,
      github: fakeGithub(h.github), git: createGit(h.root), remoteUrl: () => h.remote, chantierDir: (id) => `${h.root}/chantiers/${id}`, log: () => {}, flushEveryMs: 0,
    });
    h.queue(ID1, 'Fragile');
    await failing.tick();
    await failing.idle();
    const task = h.mem.tasks.get(ID1)!;
    assertEquals(task.run_state, 'failed');
    assertEquals(task.status, 'review');
    assertMatch(task.attention, /Limite d’utilisation/);
    const master = h.mem.messagesOf(h.masterId);
    assertEquals(master[0].kind, 'event');
    assertEquals(master[0].chantier_id, ID1);
    assertStringIncludes(master[0].content, 'le travail a échoué');
    assertEquals(master[1].status, 'pending');
    assertFalse(h.github.some((g) => g.action === 'pr'), 'rien n’est poussé après un échec');
    await failing.stop();
  } finally {
    await h.clean();
  }
});

// Les codes not_connected et reconnect ne font plus échouer : voir chantiers-github-off.test.ts. Les autres erreurs, si.
Deno.test('autre erreur GitHub au démarrage : échec clair, aucun lancement de Claude Code', async () => {
  const h = await harness({
    github: { pushToken: () => Promise.resolve({ ok: false, code: 'github_error', message: 'GitHub n’est pas connecté. Connecte-le dans Réglages.' }) },
  });
  try {
    h.queue(ID1, 'Sans GitHub');
    await h.run();
    assertEquals(h.requests.length, 0);
    assertEquals(h.mem.stateOf(ID1), 'failed');
    assertStringIncludes(h.mem.tasks.get(ID1)!.attention, 'GitHub n’est pas connecté');
  } finally {
    await h.clean();
  }
});

Deno.test('projet sans dépôt, ou aucun compte Claude prêt, ou seulement Gemini : échec clair (jamais de repli sur Gemini)', async () => {
  const noRepo = await harness({ project: { repo_url: '' } });
  try {
    noRepo.queue(ID1, 'Sans dépôt');
    await noRepo.run();
    assertEquals(noRepo.mem.stateOf(ID1), 'failed');
    assertStringIncludes(noRepo.mem.tasks.get(ID1)!.attention, 'pas de dépôt GitHub');
  } finally {
    await noRepo.clean();
  }
  const onlyGemini = await harness({ profiles: [gemini, { ...claude1, ready: false }] });
  try {
    onlyGemini.queue(ID1, 'Sans Claude');
    await onlyGemini.run();
    assertEquals(onlyGemini.requests.length, 0);
    // Le chantier reste en file (il repartira dès qu'un compte Claude sera prêt), expliqué, le Master prévenu une seule fois.
    assertEquals(onlyGemini.mem.stateOf(ID1), 'queued');
    assertStringIncludes(onlyGemini.mem.tasks.get(ID1)!.attention, 'Aucune IA capable de faire des chantiers n’est connectée : il faut Claude (abonnement payant), ou Gemini si ton serveur l’autorise pour les chantiers.');
    assertEquals(onlyGemini.mem.tasks.get(ID1)!.attempt, 0);
    await onlyGemini.run();
    await onlyGemini.run();
    const told = onlyGemini.mem.messagesOf(onlyGemini.masterId).filter((m) => m.kind === 'event');
    assertEquals(told.length, 1, 'le Master est prévenu une seule fois, sans boucle');
    assertStringIncludes(told[0].content, 'Aucune IA capable de faire des chantiers');
  } finally {
    await onlyGemini.clean();
  }
});

Deno.test('rien changé : pas de poussée ni de PR, le rapport le dit', async () => {
  const h = await harness({ script: () => {} });
  try {
    h.queue(ID1, 'Rien à faire');
    await h.run();
    assertEquals(h.mem.stateOf(ID1), 'reported');
    assertStringIncludes(h.mem.tasks.get(ID1)!.last_report, 'rien changé');
    assertStringIncludes(h.mem.tasks.get(ID1)!.last_report, 'PR : aucune');
    assertFalse(h.github.some((g) => g.action === 'pr'));
    assertEquals((await sh(h.remote, 'branch', '--list', 'ia-master/*')).trim(), '');
  } finally {
    await h.clean();
  }
});

Deno.test('secret dans le diff : rien n’est poussé, le diff n’est pas recopié dans le rapport', async () => {
  const leaked = `ghp_${'a1B2c3D4e5'.repeat(4)}`;
  const h = await harness({ script: (req) => Deno.writeTextFileSync(`${req.cwd}/.env`, `TOKEN=${leaked}\n`) });
  try {
    h.queue(ID1, 'Avec un secret');
    await h.run();
    const task = h.mem.tasks.get(ID1)!;
    assertEquals(task.run_state, 'reported');
    assertStringIncludes(task.last_report, 'un jeton GitHub');
    assertStringIncludes(task.last_report, 'rien n’a été poussé');
    assertFalse(task.last_report.includes(leaked));
    assertFalse(JSON.stringify(h.mem.messages).includes(leaked));
    assertEquals((await sh(h.remote, 'branch', '--list', 'ia-master/*')).trim(), '');
    assertEquals(h.github.filter((g) => g.action === 'push_token').length, 1, 'le jeton de poussée n’est même pas demandé');
  } finally {
    await h.clean();
  }
});

Deno.test('poussée refusée ou PR impossible : le rapport garde le problème, le chantier n’est pas perdu', async () => {
  const h = await harness({ github: { pr: () => Promise.resolve({ ok: false, code: 'forbidden', message: 'GitHub refuse d’ouvrir la PR (droits manquants).' }) } });
  try {
    h.queue(ID1, 'PR refusée');
    await h.run();
    const task = h.mem.tasks.get(ID1)!;
    assertEquals(task.run_state, 'reported');
    assertStringIncludes(task.last_report, 'Problème : La branche est poussée mais la PR n’a pas pu être ouverte');
    assertStringIncludes(task.last_report, 'PR : aucune');
  } finally {
    await h.clean();
  }
});

Deno.test('correction : même session Claude Code, même dossier, même branche, la PR n’est pas dupliquée', async () => {
  const h = await harness({
    script: (req, call) => Deno.writeTextFileSync(`${req.cwd}/${call === 1 ? 'connexion' : 'correction'}.ts`, `export const n = ${call};\n`),
  });
  try {
    h.queue(ID1, 'Écran de connexion');
    await h.run();
    const first = h.mem.tasks.get(ID1)!;
    assertEquals(first.run_state, 'reported');
    const chatId = first.worker_chat_id!;

    // Le Master demande une correction : message dans la session, retour dans la file.
    await h.mem.store.addMessage(chatId, { role: 'user', content: 'Le test X échoue : corrige-le puis relance npm test.' });
    await h.mem.store.moveTask(ID1, ['reported'], { run_state: 'queued', attention: '' });
    await h.run();

    const second = h.mem.tasks.get(ID1)!;
    assertEquals(second.run_state, 'reported');
    assertEquals(second.attempt, 2);
    assertEquals(second.worker_chat_id, chatId, 'même conversation');
    assertEquals(h.requests.length, 2);
    assertEquals(h.requests[1].resume, 'sess-1', 'même session Claude Code');
    // Dès le second passage, le moteur prévient Claude Code que origin/main vient d'être mis à jour (rien de nouveau ici).
    assertMatch(h.requests[1].prompt, /^Note d’IA Master : origin\/main vient d’être mis à jour par le moteur \(commit [0-9a-f]+\)\. Ta branche le contient déjà\. Ne lance pas git fetch : c’est refusé et inutile\.\n\s*\nLe test X échoue : corrige-le puis relance npm test\.$/);
    assertEquals(h.requests[1].cwd, h.requests[0].cwd, 'même dossier');
    assertStringIncludes(second.last_report, 'tentative 2');
    assertStringIncludes(second.last_report, 'correction.ts');
    // Deux commits sur la même branche.
    assertEquals((await sh(h.remote, 'rev-list', '--count', `main..${first.branch}`)).trim(), '2');
    assertEquals(h.github.filter((g) => g.action === 'pr').length, 2, 'la fonction retrouve la PR ouverte (created: false) : pas de doublon côté GitHub');
    assertEquals(filesContaining(h.root, [TOKEN, B64]), []);
  } finally {
    await h.clean();
  }
});

/** Fait avancer main sur le « GitHub », comme une autre PR fusionnée entre deux passages. */
async function advanceMain(h: { root: string; remote: string }, file: string, content: string) {
  const other = `${h.root}/autre`;
  await sh(h.root, 'clone', h.remote, other);
  Deno.writeTextFileSync(`${other}/${file}`, content);
  await sh(other, 'add', '-A');
  await sh(other, 'commit', '-m', 'Avance');
  await sh(other, 'push', 'origin', 'main');
}

Deno.test('reprise, fusion propre : main est intégrée avant Claude Code, le prompt le dit', async () => {
  const h = await harness({
    script: (req, call) => Deno.writeTextFileSync(`${req.cwd}/${call === 1 ? 'connexion' : 'suite'}.ts`, `export const n = ${call};\n`),
  });
  try {
    h.queue(ID1, 'Écran de connexion');
    await h.run();
    const { branch } = h.mem.tasks.get(ID1)!;
    await advanceMain(h, 'autre.md', 'x\n');
    await h.mem.store.moveTask(ID1, ['reported'], { run_state: 'queued' });
    await h.run();

    assertEquals(h.mem.stateOf(ID1), 'reported');
    assertStringIncludes(h.requests[1].prompt, 'fusionnée dans ta branche, sans conflit');
    assertStringIncludes(h.requests[1].prompt, 'Reprends le chantier');
    assertStringIncludes(await sh(h.remote, 'ls-tree', '--name-only', branch), 'autre.md');
  } finally {
    await h.clean();
  }
});

/** Git dont les `failures` premiers « fetch » échouent (Infinity : tous), sans toucher au reste. */
function flakyFetch(failures: number) {
  const state = { fetches: 0 };
  const wrap = (git: GitRunner): GitRunner => (args, o) => {
    if (args.includes('fetch') && ++state.fetches <= failures) {
      return Promise.resolve({ code: 128, stdout: '', stderr: `fatal: impossible de joindre le dépôt (${TOKEN})` });
    }
    return git(args, o);
  };
  return { state, wrap };
}

const NO_FETCH = 'Ne lance pas git fetch : c’est refusé et inutile.';

Deno.test('reprise, fetch réussi, rien de nouveau : le prompt donne le commit et dit que la branche le contient', async () => {
  const flaky = flakyFetch(0);
  const h = await harness({ wrapGit: flaky.wrap });
  try {
    h.queue(ID1, 'Écran de connexion');
    await h.run();
    await h.mem.store.moveTask(ID1, ['reported'], { run_state: 'queued' });
    await h.run();
    const main = (await sh(h.remote, 'rev-parse', '--short', 'main')).trim();
    const prompt = h.requests[1].prompt;
    assertStringIncludes(prompt, `origin/main vient d’être mis à jour par le moteur (commit ${main}). Ta branche le contient déjà. ${NO_FETCH}`);
    assertEquals(h.requests[0].prompt.includes('Note d’IA Master'), false, 'premier passage : aucune note');
    assertEquals(flaky.state.fetches, 1);
  } finally {
    await h.clean();
  }
});

Deno.test('reprise, fetch réussi puis fusion : texte de fusion gardé, commit et consigne sur git fetch ajoutés', async () => {
  const h = await harness();
  try {
    h.queue(ID1, 'Écran de connexion');
    await h.run();
    await advanceMain(h, 'autre.md', 'x\n');
    const main = (await sh(h.remote, 'rev-parse', '--short', 'main')).trim();
    await h.mem.store.moveTask(ID1, ['reported'], { run_state: 'queued' });
    await h.run();
    const prompt = h.requests[1].prompt;
    assertStringIncludes(prompt, 'origin/main vient d’être fusionnée dans ta branche, sans conflit.');
    assertStringIncludes(prompt, `origin/main a été mis à jour par le moteur (commit ${main}). ${NO_FETCH}`);
  } finally {
    await h.clean();
  }
});

Deno.test('reprise, fetch en échec puis réussi au second essai : aucune alerte', async () => {
  const flaky = flakyFetch(1);
  const h = await harness({ wrapGit: flaky.wrap });
  try {
    h.queue(ID1, 'Écran de connexion');
    await h.run();
    await h.mem.store.moveTask(ID1, ['reported'], { run_state: 'queued' });
    await h.run();
    assertEquals(flaky.state.fetches, 2);
    assertStringIncludes(h.requests[1].prompt, 'vient d’être mis à jour par le moteur');
    assertEquals(h.requests[1].prompt.includes('n’a pas pu mettre à jour'), false);
    assertEquals(h.mem.tasks.get(ID1)!.last_report.includes('n’a pas pu être mis à jour'), false);
    assertEquals(h.logs.some((l) => l.includes('n’a pas pu être mis à jour')), false);
  } finally {
    await h.clean();
  }
});

Deno.test('reprise, fetch en échec deux fois : journal, note au prompt, ligne dans le rapport, passage non bloqué, jeton absent', async () => {
  const flaky = flakyFetch(Infinity);
  const h = await harness({ wrapGit: flaky.wrap, script: (req, call) => Deno.writeTextFileSync(`${req.cwd}/${call === 1 ? 'connexion' : 'suite'}.ts`, `export const n = ${call};\n`) });
  try {
    h.queue(ID1, 'Écran de connexion');
    await h.run();
    await h.mem.store.moveTask(ID1, ['reported'], { run_state: 'queued' });
    await h.run();
    assertEquals(flaky.state.fetches, 2, 'un seul nouvel essai');
    assertEquals(h.mem.stateOf(ID1), 'reported', 'passage non bloqué');
    assertStringIncludes(
      h.requests[1].prompt,
      'Note d’IA Master : le moteur n’a pas pu mettre à jour origin/main : ta base date peut-être de ton passage précédent. Signale-le dans ton rapport.',
    );
    assertStringIncludes(h.mem.tasks.get(ID1)!.last_report, 'origin/main n’a pas pu être mis à jour avant ce passage : le diff peut être faux.');
    assert(h.logs.some((l) => l.includes('origin/main n’a pas pu être mis à jour')));
    assertEquals(filesContaining(h.root, [TOKEN, B64]), []);
    assertEquals(h.logs.some((l) => l.includes(TOKEN)), false);
    assertEquals(h.mem.tasks.get(ID1)!.last_report.includes(TOKEN), false);
  } finally {
    await h.clean();
  }
});

Deno.test('reprise, conflit : consigne en tête du prompt, puis le moteur termine la fusion une fois résolue', async () => {
  const h = await harness({
    script: async (req, call) => {
      Deno.writeTextFileSync(`${req.cwd}/README.md`, call === 1 ? '# Chantier\n' : '# Chantier et main\n');
      if (call === 2) await sh(req.cwd, 'add', 'README.md');
    },
  });
  try {
    h.queue(ID1, 'Titre du projet');
    await h.run();
    const { branch } = h.mem.tasks.get(ID1)!;
    await advanceMain(h, 'README.md', '# Main\n');
    await h.mem.store.moveTask(ID1, ['reported'], { run_state: 'queued' });
    await h.run();

    const prompt = h.requests[1].prompt;
    assert(prompt.startsWith('Note d’IA Master : la fusion de origin/main'), prompt);
    assertStringIncludes(prompt, '- README.md');
    assertStringIncludes(prompt, 'Ne committe pas');
    assertEquals(h.mem.stateOf(ID1), 'reported');
    assertEquals((await sh(h.remote, 'log', '-1', '--format=%P', branch)).trim().split(' ').length, 2, 'commit de fusion');
    assertEquals(await sh(h.remote, 'show', `${branch}:README.md`), '# Chantier et main\n');
  } finally {
    await h.clean();
  }
});

Deno.test('reprise, conflit non résolu : tentative en échec avec les fichiers, rien n’est committé ni poussé', async () => {
  // 'rien' : les marqueurs restent, sans « git add » ; 'indexe' : « git add » avec les marqueurs.
  for (const mode of ['rien', 'indexe']) {
    const h = await harness({
      script: async (req, call) => {
        if (call === 1) Deno.writeTextFileSync(`${req.cwd}/README.md`, '# Chantier\n');
        else if (mode === 'indexe') await sh(req.cwd, 'add', 'README.md');
      },
    });
    try {
      h.queue(ID1, 'Titre du projet');
      await h.run();
      const { branch } = h.mem.tasks.get(ID1)!;
      const pushed = await sh(h.remote, 'rev-parse', branch);
      await advanceMain(h, 'README.md', '# Main\n');
      await h.mem.store.moveTask(ID1, ['reported'], { run_state: 'queued' });
      await h.run();

      const task = h.mem.tasks.get(ID1)!;
      assertEquals(task.run_state, 'failed', mode);
      assertStringIncludes(task.attention, 'README.md');
      assertStringIncludes(task.attention, 'Rien n’a été committé ni poussé');
      assertEquals(await sh(h.remote, 'rev-parse', branch), pushed);
      assertEquals(h.github.filter((g) => g.action === 'pr').length, 1);
    } finally {
      await h.clean();
    }
  }
});

Deno.test('relance sans nouvelle consigne : « Reprends le chantier là où il s’est arrêté »', async () => {
  const h = await harness();
  try {
    h.queue(ID1, 'À reprendre');
    await h.run();
    await h.mem.store.moveTask(ID1, ['reported'], { run_state: 'queued' });
    await h.run();
    assertMatch(h.requests[1].prompt, /Reprends le chantier là où il s’est arrêté/);
    assertEquals(h.requests[1].resume, 'sess-1');
  } finally {
    await h.clean();
  }
});

Deno.test('kit Claude Code : installé dans le clone si le projet l’a activé, sans écraser ni partir dans la PR', async () => {
  const h = await harness({ project: { claude_kit: true }, script: (req) => Deno.writeTextFileSync(`${req.cwd}/page.ts`, 'export {};\n') });
  try {
    h.queue(ID1, 'Avec le kit');
    await h.run();
    const code = `${h.root}/chantiers/${ID1}/code`;
    assert(Deno.statSync(`${code}/.claude/agents/deep-worker.md`).isFile);
    assert(Deno.statSync(`${code}/CLAUDE.md`).isFile);
    const branch = h.mem.tasks.get(ID1)!.branch;
    const files = (await sh(h.remote, 'ls-tree', '-r', '--name-only', branch)).trim().split('\n');
    assertEquals(files.sort(), ['README.md', 'page.ts']);
  } finally {
    await h.clean();
  }

  // Un fichier du projet n'est jamais remplacé.
  const dir = Deno.makeTempDirSync();
  try {
    await sh(dir, 'init', '-b', 'main');
    Deno.writeTextFileSync(`${dir}/CLAUDE.md`, '# Règles du projet\n');
    const created = await installKit(dir);
    assertFalse(created.includes('CLAUDE.md'));
    assertEquals(Deno.readTextFileSync(`${dir}/CLAUDE.md`), '# Règles du projet\n');
    assert(created.includes('.claude/settings.json'));
  } finally {
    Deno.removeSync(dir, { recursive: true });
  }
});

Deno.test('chantier abandonné pendant qu’il tourne : session arrêtée, dossier supprimé', async () => {
  let started: () => void = () => {};
  const running = new Promise<void>((r) => (started = r));
  const h = await harness({
    script: async (req) => {
      started();
      await new Promise<void>((resolve) => {
        if (req.signal.aborted) return resolve();
        req.signal.addEventListener('abort', () => resolve());
      });
    },
  });
  try {
    h.queue(ID1, 'À abandonner');
    await h.manager.tick();
    await running;
    await h.mem.store.moveTask(ID1, ['running'], { run_state: 'cancelled' });
    await h.manager.tick();
    await h.manager.idle();
    assertEquals(h.mem.stateOf(ID1), 'cancelled');
    assertEquals(h.manager.runningIds(), []);
    assertFalse(h.github.some((g) => g.action === 'pr'));
    assertEquals(await Deno.stat(`${h.root}/chantiers/${ID1}`).then(() => true, () => false), false, 'dossier supprimé');
  } finally {
    await h.clean();
  }
});

Deno.test('redémarrage du serveur : les chantiers en cours repartent (même dossier), les fusions en attente reprennent', async () => {
  const h = await harness();
  try {
    h.queue(ID1, 'Interrompu', { run_state: 'running', engine_id: 'engine-1', attempt: 1 });
    h.queue(ID2, 'En fusion', { run_state: 'merging', engine_id: 'engine-1', pr_number: 7 });
    h.queue(ID3, 'Autre moteur', { run_state: 'running', engine_id: 'engine-autre' });
    await h.manager.recover();
    assertEquals(h.mem.stateOf(ID1), 'queued');
    assertEquals(h.mem.stateOf(ID3), 'running', 'pas touché : il appartient à un autre moteur');
    await h.manager.tick();
    await h.manager.idle();
    assertEquals(h.mem.stateOf(ID1), 'reported');
    assertEquals(h.mem.tasks.get(ID1)!.attempt, 2);
    // La fusion en attente est reprise au tick suivant.
    await h.manager.tick();
    assertEquals(h.github.filter((g) => g.action === 'merge').length, 1);
    assertEquals(h.mem.stateOf(ID2), 'merged');
  } finally {
    await h.clean();
  }
});

Deno.test('fusion : un chantier resté « fusion » sans surveillance (panne) est repris sans redémarrer le moteur', async () => {
  const h = await harness();
  try {
    h.queue(ID1, 'Orphelin', { run_state: 'merging', engine_id: 'engine-1', pr_number: 7 });
    await h.manager.tick();
    await h.manager.tick();
    assertEquals(h.mem.stateOf(ID1), 'merged');
  } finally {
    await h.clean();
  }
});

Deno.test('fusion : l’appel à GitHub qui lève une erreur rend le chantier à « rapporté »', async () => {
  const h = await harness({
    github: {
      merge: () => {
        throw new Error('réseau coupé');
      },
    },
  });
  try {
    h.queue(ID1, 'Panne', { run_state: 'reported', pr_number: 7 });
    const r = await h.manager.startMerge(h.mem.tasks.get(ID1)!);
    assertEquals(r.status, 'error');
    assertEquals(h.mem.stateOf(ID1), 'reported');
  } finally {
    await h.clean();
  }
});

Deno.test('fusion : la panne d’un chantier en attente ne bloque pas les autres', async () => {
  const h = await harness();
  try {
    h.queue(ID1, 'En panne', { run_state: 'merging', engine_id: 'engine-1', pr_number: 7 });
    h.queue(ID2, 'Sain', { run_state: 'merging', engine_id: 'engine-1', pr_number: 8 });
    await h.manager.recover();
    const read = h.mem.store.task.bind(h.mem.store);
    h.mem.store.task = (id) => id === ID1 ? Promise.reject(new Error('base injoignable')) : read(id);
    await h.manager.tick();
    assertEquals(h.mem.stateOf(ID2), 'merged');
    assertEquals(h.mem.stateOf(ID1), 'merging');
    h.mem.store.task = read;
    await h.manager.tick();
    assertEquals(h.mem.stateOf(ID1), 'merged');
  } finally {
    await h.clean();
  }
});

Deno.test('fusion : refus, attente des tests puis fusion tardive annoncée au Master, abandon au bout du délai', async () => {
  // Refus (conflit) : le chantier redevient « rapporté ».
  const refused = await harness({ github: { merge: () => ({ merged: false, code: 'conflict', retry: false, message: 'La PR a un conflit.' }) } });
  try {
    refused.queue(ID1, 'Conflit', { run_state: 'reported', pr_number: 7 });
    const r = await refused.manager.startMerge(refused.mem.tasks.get(ID1)!);
    assertEquals(r, { status: 'refused', code: 'conflict', message: 'La PR a un conflit.' });
    assertEquals(refused.mem.stateOf(ID1), 'reported');
  } finally {
    await refused.clean();
  }

  // Tests en cours : attente, puis la fusion se fait toute seule et le Master est prévenu.
  const waiting = await harness({
    github: {
      merge: (n) => n < 3 ? { merged: false, code: 'checks_pending', retry: true, message: '1 test pas encore terminé : la fusion attend.' } : { merged: true, message: 'PR fusionnée (squash). 2 tests réussis.' },
    },
  });
  try {
    waiting.queue(ID1, 'Tests lents', { run_state: 'reported', pr_number: 7 });
    const first = await waiting.manager.startMerge(waiting.mem.tasks.get(ID1)!);
    assertEquals(first.status, 'waiting');
    assertEquals(waiting.mem.stateOf(ID1), 'merging');
    await waiting.manager.tick(); // 2e essai : toujours en cours
    assertEquals(waiting.mem.stateOf(ID1), 'merging');
    assertEquals(waiting.mem.messagesOf(waiting.masterId).length, 0, 'le Master n’est pas dérangé pour rien');
    await waiting.manager.tick(); // 3e essai : fusionné
    assertEquals(waiting.mem.stateOf(ID1), 'merged');
    assertEquals(waiting.mem.tasks.get(ID1)!.status, 'done');
    await waiting.manager.tick();
    assertEquals(waiting.github.filter((g) => g.action === 'merge').length, 3, 'plus d’essai une fois fusionné');
    assertStringIncludes(waiting.mem.messagesOf(waiting.masterId)[0].content, 'les tests sont terminés');
  } finally {
    await waiting.clean();
  }

  const late = await harness({
    github: { merge: (n) => n < 2 ? { merged: false, code: 'checks_pending', retry: true, message: 'attente' } : { merged: true, message: 'PR fusionnée (squash).' } },
  });
  try {
    late.queue(ID1, 'Tardif', { run_state: 'reported', pr_number: 7 });
    await late.manager.startMerge(late.mem.tasks.get(ID1)!);
    await late.manager.tick();
    const events = late.mem.messagesOf(late.masterId);
    assertEquals(events[0].kind, 'event');
    assertStringIncludes(events[0].content, 'la PR est fusionnée');
    // Simple information : le Master n'est pas réveillé (économie de crédits), il la lira à son prochain message.
    assertEquals(events.length, 1, 'pas de réponse du Master pour une PR fusionnée');
  } finally {
    await late.clean();
  }

  // Les tests ne finissent jamais : abandon, le Master est prévenu.
  const never = await harness({ github: { merge: () => ({ merged: false, code: 'checks_pending', retry: true, message: '1 test pas terminé.' }) } });
  try {
    never.queue(ID1, 'Interminable', { run_state: 'reported', pr_number: 7 });
    const manager: ChantierManager = createChantierManager({
      store: never.mem.store, jobStore: never.mem.store, engineId: 'engine-1', engineKind: 'server', profiles: () => [claude1],
      runTool: fakeClaude([], () => {}), github: fakeGithub(never.github, { merge: () => ({ merged: false, code: 'checks_pending', retry: true, message: '1 test pas terminé.' }) }),
      git: createGit(never.root), remoteUrl: () => never.remote, chantierDir: (id) => `${never.root}/chantiers/${id}`, log: () => {},
      mergeRetryMs: 0, mergeGiveUpMs: -1,
    });
    await manager.startMerge(never.mem.tasks.get(ID1)!);
    await manager.tick();
    assertEquals(never.mem.stateOf(ID1), 'reported');
    const events = never.mem.messagesOf(never.masterId);
    assertStringIncludes(events[0].content, 'la fusion est abandonnée');
    await manager.stop();
  } finally {
    await never.clean();
  }
});

Deno.test('Master : un rapport déjà suivi d’une réponse terminée n’est pas renvoyé, même si la base accepte la demande (garde du moteur)', async () => {
  const h = await harness();
  try {
    // Base « naïve » : elle crée une réponse en attente à chaque demande (seule la réponse en cours la bloque).
    const store = {
      ...h.mem.store,
      requestMasterReply: async (chatId: string) => {
        if (h.mem.messagesOf(chatId).some((m) => m.status === 'pending')) return null;
        return (await h.mem.store.addMessage(chatId, { role: 'assistant', status: 'pending' })).id;
      },
    };
    const manager = createChantierManager({
      store, jobStore: h.mem.store, engineId: 'engine-1', engineKind: 'server', profiles: () => [claude1],
      runTool: fakeClaude([], () => {}), github: fakeGithub(h.github), git: createGit(h.root), remoteUrl: () => h.remote,
      chantierDir: (id) => `${h.root}/chantiers/${id}`, log: () => {},
    });
    const pending = () => h.mem.messagesOf(h.masterId).filter((m) => m.status === 'pending').length;
    await store.addMessage(h.masterId, { role: 'user', kind: 'report', chantier_id: ID1, content: 'Rapport du chantier « Apparence » [33311707], tentative 1.' });
    await manager.requestReply('p1');
    assertEquals(pending(), 1, 'le rapport reçoit une réponse');
    h.mem.messages.find((m) => m.status === 'pending')!.status = 'done';
    for (let i = 0; i < 3; i++) await manager.requestReply('p1');
    assertEquals(pending(), 0, 'rien de neuf : pas de nouvelle réponse');

    // Un nouveau message (événement, rapport…) rouvre la réponse, une seule fois.
    await store.addMessage(h.masterId, { role: 'user', kind: 'event', chantier_id: ID1, content: 'fusion refusée' });
    await manager.requestReply('p1');
    await manager.requestReply('p1');
    assertEquals(pending(), 1);
    await manager.stop();
  } finally {
    await h.clean();
  }
});

Deno.test('PR fusionnée hors du moteur : l’événement est écrit une seule fois, sans réveiller le Master', async () => {
  const h = await harness();
  try {
    h.queue(ID1, 'Apparence', { run_state: 'merged', engine_id: 'engine-1', pr_number: 72, updated_at: new Date().toISOString() });
    for (let i = 0; i < 3; i++) await h.manager.tick();
    const messages = h.mem.messagesOf(h.masterId);
    assertEquals(messages.length, 1, 'un seul événement');
    assertEquals(messages[0].kind, 'event');
    assertEquals(messages[0].chantier_id, ID1);
    assertStringIncludes(messages[0].content, 'la PR est fusionnée');
    assertEquals(messages.filter((m) => m.status === 'pending').length, 0, 'le Master n’est pas réveillé');
  } finally {
    await h.clean();
  }
});

Deno.test('PR fusionnée hors du moteur : le Master est réveillé seulement s’il reste une décision à prendre dans le projet', async () => {
  const h = await harness();
  try {
    h.queue(ID1, 'Apparence', { run_state: 'merged', engine_id: 'engine-1', pr_number: 72, updated_at: new Date().toISOString() });
    h.queue(ID2, 'Cassé', { run_state: 'failed', engine_id: 'engine-2' });
    await h.manager.tick();
    const messages = h.mem.messagesOf(h.masterId);
    assertEquals(messages.filter((m) => m.kind === 'event').length, 1);
    assertEquals(messages.filter((m) => m.status === 'pending').length, 1, 'le Master est réveillé : un chantier échoué attend une décision');
  } finally {
    await h.clean();
  }
});

/** 22 minutes après le rapport (l'horloge de la fausse base démarre à 10:00:00). */
const LATER = () => Date.parse('2026-12-09T10:22:00Z');

function stalledQueue(h: Awaited<ReturnType<typeof harness>>) {
  h.queue(ID1, 'Page A', { run_state: 'reported', engine_id: 'engine-2', pr_number: 7 });
  h.queue(ID2, 'Page B', { depends_on: ID1 });
}

Deno.test('file bloquée : alerte unique, Antoine prévenu par « attention », Master réveillé une seule fois', async () => {
  const h = await harness({ now: LATER });
  try {
    stalledQueue(h);
    for (let i = 0; i < 3; i++) await h.manager.tick();
    const a = h.mem.tasks.get(ID1)!;
    assertMatch(a.attention, /^La file est arrêtée : « Page B » attend « Page A »/);
    assertEquals(a.run_state, 'reported');
    assertEquals(h.mem.tasks.get(ID2)!.run_state, 'queued');
    const events = h.mem.messagesOf(h.masterId).filter((m) => m.kind === 'event');
    assertEquals(events.length, 1, 'une seule alerte malgré plusieurs ticks');
    assertEquals(events[0].chantier_id, ID1);
    assertStringIncludes(events[0].content, 'fusionner, corriger ou fermer');
    assertEquals(h.mem.messagesOf(h.masterId).filter((m) => m.status === 'pending').length, 1, 'le Master est réveillé une fois');
  } finally {
    await h.clean();
  }
});

Deno.test('file bloquée : rien si le rapport est récent, si le Master est actif, ou si un chantier tourne', async () => {
  // Rapport rendu il y a 5 minutes.
  const recent = await harness({ now: () => Date.parse('2026-12-09T10:05:00Z') });
  try {
    stalledQueue(recent);
    await recent.manager.tick();
    assertEquals(recent.mem.tasks.get(ID1)!.attention, '');
    assertEquals(recent.mem.messagesOf(recent.masterId).length, 0);
  } finally {
    await recent.clean();
  }
  // Le Master a écrit il y a 1 minute.
  const active = await harness({ now: LATER });
  try {
    stalledQueue(active);
    await active.mem.store.addMessage(active.masterId, { role: 'user', content: 'Alors ?' });
    active.mem.messagesOf(active.masterId)[0].created_at = '2026-12-09T10:21:00.000Z';
    await active.manager.tick();
    assertEquals(active.mem.tasks.get(ID1)!.attention, '');
    assertEquals(active.mem.messagesOf(active.masterId).length, 1);
  } finally {
    await active.clean();
  }
  // Un autre chantier du projet tourne.
  const busy = await harness({ now: LATER });
  try {
    stalledQueue(busy);
    busy.queue(ID3, 'Autre', { run_state: 'running', engine_id: 'engine-2' });
    await busy.manager.tick();
    assertEquals(busy.mem.tasks.get(ID1)!.attention, '');
    assertEquals(busy.mem.messagesOf(busy.masterId).length, 0);
  } finally {
    await busy.clean();
  }
});

Deno.test('file bloquée : une file sans dépendance en attente d’un rapport ne déclenche rien', async () => {
  const h = await harness({ now: LATER });
  try {
    h.queue(ID1, 'Page A', { run_state: 'reported', engine_id: 'engine-2' });
    await h.manager.tick();
    assertEquals(h.mem.tasks.get(ID1)!.attention, '');
    assertEquals(h.mem.messagesOf(h.masterId).length, 0);
  } finally {
    await h.clean();
  }
});

Deno.test('compte du Master : celui de sa dernière réponse s’il est prêt, sinon un autre compte Claude, jamais Gemini', () => {
  assertEquals(pickMasterProfile([claude1, claude2], 'claude-2')?.id, 'claude-2');
  assertEquals(pickMasterProfile([claude1, claude2], 'inconnu')?.id, 'claude-1');
  assertEquals(pickMasterProfile([{ ...claude1, ready: false }, claude2], 'claude-1')?.id, 'claude-2');
  assertEquals(pickMasterProfile([gemini], 'antigravity'), null);
  assertEquals(pickMasterProfile([gemini, { ...claude1, ready: false }], null), null);
});

Deno.test('chantier : le compte et le modèle Claude choisis sont utilisés (Sonnet par défaut)', async () => {
  const chosen = await harness({
    profiles: [claude1, claude2],
    choice: { worker_tool: 'claude', worker_profile_id: 'claude-2', worker_model: 'opus' },
  });
  try {
    chosen.queue(ID1, 'Avec Opus');
    await chosen.run();
    assertEquals(chosen.mem.stateOf(ID1), 'reported');
    assertEquals([chosen.requests[0].profile.id, chosen.requests[0].model], ['claude-2', 'opus']);
  } finally {
    await chosen.clean();
  }
  const byDefault = await harness({ profiles: [claude1, claude2] });
  try {
    byDefault.queue(ID1, 'Par défaut');
    await byDefault.run();
    assertEquals(byDefault.requests[0].model, 'sonnet');
  } finally {
    await byDefault.clean();
  }
});

Deno.test('chantier : un choix impossible (Groq) est ignoré, jamais de repli sur une IA qui ne modifie pas le code', async () => {
  const h = await harness({ profiles: [claude1], choice: { worker_tool: 'groq', worker_profile_id: 'groq', worker_model: 'x' } });
  try {
    h.queue(ID1, 'Choix impossible');
    await h.run();
    assertEquals(h.mem.stateOf(ID1), 'reported');
    assertEquals([h.requests[0].profile.id, h.requests[0].model], ['claude-1', 'sonnet']);
  } finally {
    await h.clean();
  }
});

const geminiReady: EngineProfile = { ...gemini, worker_ready: true };
const geminiChoice: Partial<AiChoice> = { worker_tool: 'antigravity', worker_profile_id: 'antigravity', worker_model: null };

Deno.test('chantier Gemini (activé par le serveur et choisi) : travail, commit, PR, rapport, puis correction dans la même session', async () => {
  const h = await harness({
    profiles: [claude1, geminiReady],
    choice: geminiChoice,
    script: (req, call) => Deno.writeTextFileSync(`${req.cwd}/${call === 1 ? 'connexion' : 'correction'}.ts`, `export const n = ${call};\n`),
  });
  try {
    h.queue(ID1, 'Avec Gemini');
    await h.run();
    const first = h.mem.tasks.get(ID1)!;
    assertEquals(first.run_state, 'reported');
    assertEquals(h.requests[0].profile.tool, 'antigravity');
    assertEquals(h.requests[0].mode, 'worker');
    assertStringIncludes(h.requests[0].systemContext ?? '', 'Tu es Gemini');
    assertEquals(h.github.filter((g) => g.action === 'pr').length, 1);
    assertEquals((await sh(h.remote, 'rev-list', '--count', `main..${first.branch}`)).trim(), '1');
    assertEquals(filesContaining(h.root, [TOKEN, B64]), []);

    await h.mem.store.addMessage(first.worker_chat_id!, { role: 'user', content: 'Corrige le test X.' });
    await h.mem.store.moveTask(ID1, ['reported'], { run_state: 'queued', attention: '' });
    await h.run();
    const second = h.mem.tasks.get(ID1)!;
    assertEquals(second.run_state, 'reported');
    assertEquals(second.attempt, 2);
    assertEquals(h.requests[1].profile.tool, 'antigravity');
    assertEquals(h.requests[1].resume, 'sess-1', 'même conversation Gemini');
    assertStringIncludes(h.requests[1].prompt, 'Corrige le test X.');
    assertEquals((await sh(h.remote, 'rev-list', '--count', `main..${first.branch}`)).trim(), '2');
  } finally {
    await h.clean();
  }
});

Deno.test('chantier : Gemini prêt mais non choisi, jamais utilisé (Claude par défaut)', async () => {
  const h = await harness({ profiles: [geminiReady, claude1] });
  try {
    h.queue(ID1, 'Défaut Claude');
    await h.run();
    assertEquals(h.mem.stateOf(ID1), 'reported');
    assertEquals(h.requests[0].profile.id, 'claude-1');
  } finally {
    await h.clean();
  }
});

Deno.test('chantier : Gemini choisi mais non activé pour les chantiers, repli sur Claude sans toucher à Gemini', async () => {
  const h = await harness({ profiles: [gemini, claude1], choice: geminiChoice });
  try {
    h.queue(ID1, 'Gemini non activé');
    await h.run();
    assertEquals(h.mem.stateOf(ID1), 'reported');
    assertEquals(h.requests[0].profile.id, 'claude-1');
  } finally {
    await h.clean();
  }
});

Deno.test('jamais de compte Gemini pour un chantier, même si c’est le seul prêt', async () => {
  const h = await harness({ profiles: [gemini] });
  try {
    h.queue(ID1, 'Pas Gemini');
    await h.run();
    assertEquals(h.requests.length, 0);
    assertEquals(h.mem.stateOf(ID1), 'queued');
  } finally {
    await h.clean();
  }
});

Deno.test('chantier : une panne de la base pendant le passage ne laisse pas la réponse « en cours »', async () => {
  const h = await harness();
  try {
    h.mem.store.loadHistory = () => Promise.reject(new Error('base injoignable'));
    h.queue(ID1, 'Écran de connexion');
    await h.run();
    assertEquals(h.mem.stateOf(ID1), 'failed');
    const replies = h.mem.messages.filter((m) => m.role === 'assistant' && m.chat_id !== h.masterId);
    assertEquals(replies.map((m) => m.status), ['error']);
  } finally {
    await h.clean();
  }
});

Deno.test('file de plus de 50 chantiers : un chantier prêt part même derrière des pauses et des attentes', async () => {
  const h = await harness({ maxParallel: 1 });
  const id = (i: number) => `7c000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
  try {
    h.mem.addTask({ id: ID1, project_id: 'p1', title: 'Base', run_state: 'reported' });
    // Plus anciens que le chantier prêt : la moitié en pause, la moitié en attente de « Base ».
    for (let i = 0; i < 60; i++) {
      const held = i % 2 ? { depends_on: ID1 } : { paused_at: '2026-12-09T09:00:00Z' };
      h.queue(id(i), `Retenu ${i}`, { queued_at: '2026-12-09T09:00:00Z', ...held });
    }
    h.queue(ID2, 'Prêt', { queued_at: '2026-12-09T10:00:00Z' });
    await h.run();
    assertEquals(h.requests.length, 1);
    assertEquals(h.mem.stateOf(ID2), 'reported');
    assert([...h.mem.tasks.values()].filter((t) => t.title.startsWith('Retenu')).every((t) => t.run_state === 'queued'));
  } finally {
    await h.clean();
  }
});

/** Un fichier différent à chaque passage, pour qu'il y ait toujours quelque chose à committer. */
const eachPass: Script = (req, call) => Deno.writeTextFileSync(`${req.cwd}/passage-${call}.ts`, `export const n = ${call};\n`);

Deno.test('renfort : un passage avec Opus, même conversation, puis retour à Sonnet', async () => {
  const h = await harness({ script: eachPass });
  try {
    h.queue(ID1, 'Délicat', { renfort: true });
    await h.run();
    const first = h.mem.tasks.get(ID1)!;
    assertEquals([h.requests[0].model, first.renfort, first.run_state], ['opus', false, 'reported']);
    assertStringIncludes(first.last_report, 'Renfort Opus : ce passage a été fait avec Claude Opus.');
    assertEquals(h.mem.messagesOf(first.worker_chat_id!).at(-1)!.model, 'opus', 'consommation comptée sur le bon modèle');

    await h.mem.store.addMessage(first.worker_chat_id!, { role: 'user', content: 'Petit réglage.' });
    await h.mem.store.moveTask(ID1, ['reported'], { run_state: 'queued', attention: '' });
    await h.run();
    assertEquals([h.requests[1].model, h.requests[1].resume], ['sonnet', 'sess-1']);
    assertEquals(h.requests[1].cwd, h.requests[0].cwd);
    assertFalse(h.mem.tasks.get(ID1)!.last_report.includes('Renfort'));
  } finally {
    await h.clean();
  }
});

Deno.test('renfort : la demande survit à un redémarrage, en file comme en plein passage', async () => {
  for (const extra of [{}, { run_state: 'running' as const, engine_id: 'engine-1', attempt: 1 }]) {
    const h = await harness();
    try {
      h.queue(ID1, 'Redémarré', { renfort: true, ...extra });
      const restarted = h.create();
      await restarted.recover();
      await restarted.tick();
      await restarted.idle();
      assertEquals([h.requests[0].model, h.mem.stateOf(ID1), h.mem.tasks.get(ID1)!.renfort], ['opus', 'reported', false]);
      await restarted.stop();
    } finally {
      await h.clean();
    }
  }
});

/** Claude refuse (quota) les `refusals` premiers passages, puis travaille. */
function quotaRunner(requests: ToolRequest[], refusals: number): ToolRunner {
  const work = fakeClaude(requests, eachPass);
  return (req) => {
    if (requests.length >= refusals) return work(req);
    requests.push(req);
    req.onEvent({ kind: 'final', text: '', error: 'Claude AI usage limit reached' });
    return Promise.resolve({});
  };
}

Deno.test('renfort : changement de compte pendant le passage, Opus est gardé', async () => {
  const requests: ToolRequest[] = [];
  const h = await harness({ profiles: [claude1, claude2], quotas: () => Promise.resolve([]), deps: { runTool: quotaRunner(requests, 1) } });
  try {
    h.queue(ID1, 'Bascule', { renfort: true });
    await h.run();
    assertEquals(requests.map((r) => r.model), ['opus', 'opus']);
    assert(requests[0].profile.id !== requests[1].profile.id, 'autre compte');
    assertEquals(h.mem.tasks.get(ID1)!.renfort, false);
  } finally {
    await h.clean();
  }
});

Deno.test('renfort : une pause de quota garde la demande', async () => {
  const requests: ToolRequest[] = [];
  const h = await harness({ quotas: () => Promise.resolve([]), deps: { runTool: quotaRunner(requests, 1) } });
  try {
    h.queue(ID1, 'Pause', { renfort: true });
    await h.run();
    assertEquals(requests.map((r) => r.model), ['opus']);
    assertEquals(h.mem.tasks.get(ID1)!.renfort, true);
  } finally {
    await h.clean();
  }
});

Deno.test('renfort : Gemini ou modèle précis choisi, le choix d’Antoine gagne', async () => {
  const cases = [
    { profiles: [claude1, geminiReady], choice: geminiChoice, expected: ['antigravity', null] },
    { profiles: [claude1], choice: { worker_tool: 'claude', worker_profile_id: 'claude-1', worker_model: 'haiku' } as Partial<AiChoice>, expected: ['claude-1', 'haiku'] },
  ];
  for (const c of cases) {
    const h = await harness({ profiles: c.profiles, choice: c.choice });
    try {
      h.queue(ID1, 'Choisi', { renfort: true });
      await h.run();
      assertEquals(h.requests[0].profile.id, c.expected[0]);
      assert(h.requests[0].model !== 'opus');
      if (c.expected[1]) assertEquals(h.requests[0].model, c.expected[1]);
      assertStringIncludes(h.mem.tasks.get(ID1)!.last_report, 'Renfort Opus ignoré');
    } finally {
      await h.clean();
    }
  }
});

Deno.test('renfort : base sans la migration, le chantier tourne en Sonnet et n’écrit jamais la colonne', async () => {
  const h = await harness();
  try {
    delete h.queue(ID1, 'Vieille base').renfort;
    await h.run();
    assertEquals([h.requests[0].model, h.mem.stateOf(ID1)], ['sonnet', 'reported']);
    assertFalse('renfort' in h.mem.tasks.get(ID1)!);
  } finally {
    await h.clean();
  }
});
