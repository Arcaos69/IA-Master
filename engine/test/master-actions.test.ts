// Exécution des blocs d'action du Master : chaque action, ses refus, le renvoi des échecs au Master et le garde-fou.
import { type ActionResult, type AiChoice, type EngineProfile, isChantierBranch, type Task } from '@ia-master/core';
import { assert, assertEquals, assertFalse, assertMatch, assertStringIncludes } from 'jsr:@std/assert@1';

import { createChantierManager } from '../src/chantiers.ts';
import type { GithubCall } from '../src/depot.ts';
import { createGit } from '../src/git.ts';
import { runMasterActions } from '../src/master-actions.ts';
import { memoryStore } from './fake-store.ts';

const claude1: EngineProfile = { id: 'claude-1', tool: 'claude', label: 'Claude 1', ready: true, models: [] };
const ID1 = '3f9a1c2b-0000-4000-8000-000000000001';
const ID2 = '4a0b2d3c-0000-4000-8000-000000000002';

const block = (kind: string, body: unknown) => `\`\`\`${kind}\n${typeof body === 'string' ? body : JSON.stringify(body)}\n\`\`\``;
const PROMPT = 'Objectif : ajouter la page de connexion.\nVérifications : npm test, npm run lint.';

function harness(o: { merge?: () => Record<string, unknown>; project?: Record<string, unknown> } = {}) {
  const mem = memoryStore();
  mem.addProject({ id: 'p1', ...o.project });
  const masterId = mem.addMaster('p1');
  const calls: Record<string, unknown>[] = [];
  const github: GithubCall = (body) => {
    calls.push(body);
    if (body.action === 'merge') {
      return Promise.resolve({ ok: true, data: o.merge?.() ?? { merged: true, message: 'PR fusionnée (squash). 1 test réussi.' } });
    }
    if (body.action === 'close_pr') return Promise.resolve({ ok: true, data: { closed: true, branch_deleted: true } });
    return Promise.resolve({ ok: false, code: 'unknown', message: 'action inconnue' });
  };
  const logs: string[] = [];
  const manager = createChantierManager({
    store: mem.store,
    jobStore: mem.store,
    engineId: 'engine-1',
    engineKind: 'server',
    profiles: () => [claude1],
    runTool: () => Promise.resolve({}),
    github,
    git: createGit(Deno.makeTempDirSync()),
    remoteUrl: () => '',
    chantierDir: (id) => `/tmp/ia-master-inexistant/${id}`,
    log: (m) => logs.push(m),
  });
  let n = 0;
  const deps = { store: mem.store, manager, github, engineId: 'engine-1', log: (m: string) => logs.push(m), newId: () => `00000000-0000-4000-8000-0000000000${String(++n).padStart(2, '0')}` };
  const run = async (text: string): Promise<{ results: ActionResult[]; messageId: string }> => {
    // La réponse du Master est déjà enregistrée « terminée » quand le moteur exécute ses blocs.
    const message = await mem.store.addMessage(masterId, { role: 'assistant', content: text, status: 'done', profile_id: 'claude-1', model: 'opus' });
    const results = await runMasterActions(deps, { chatId: masterId, projectId: 'p1', messageId: message.id, text });
    return { results, messageId: message.id };
  };
  const reported = (id: string, extra: Partial<Task> = {}) =>
    mem.addTask({ id, project_id: 'p1', title: 'Connexion', run_state: 'reported', pr_number: 7, worker_chat_id: 'chat-w', branch: `ia-master/${id.slice(0, 8)}-connexion`, ...extra });
  return { mem, masterId, calls, logs, manager, run, reported, stop: () => manager.stop() };
}

Deno.test('chantier : créé en file avec sa branche, son prompt et un identifiant court ; le résultat est enregistré sur le message', async () => {
  const h = harness();
  try {
    const { results, messageId } = await h.run(`Je lance.\n\n${block('chantier', { titre: 'Écran de connexion', prompt: PROMPT })}\n\nC'est parti.`);
    assertEquals(results.length, 1);
    assertEquals(results[0].kind, 'chantier');
    assertEquals(results[0].status, 'done');
    assertMatch(results[0].message, /« Écran de connexion » \[00000000\] créé : Claude Code démarre/);
    const task = [...h.mem.tasks.values()][0];
    assertEquals(results[0].chantier_id, task.id);
    assertEquals([task.run_state, task.title, task.prompt, task.attempt], ['queued', 'Écran de connexion', PROMPT, 0]);
    assert(isChantierBranch(task.branch));
    assertMatch(task.branch, /^ia-master\/00000000-ecran-de-connexion$/);
    assertEquals(h.mem.messages.find((m) => m.id === messageId)!.actions, results, 'carte d’action écrite sur le message');
  } finally {
    await h.stop();
  }
});

Deno.test('chantier : le 3e attend sa place, refus sans dépôt, doublon, file sans limite', async () => {
  const h = harness();
  try {
    const titles = ['Un', 'Deux', 'Trois'].map((t) => `Chantier ${t}`);
    const out = [];
    for (const titre of titles) out.push((await h.run(block('chantier', { titre, prompt: PROMPT }))).results[0]);
    assertEquals(out.map((r) => r.status), ['done', 'done', 'queued']);
    assertMatch(out[2].message, /mis en file : les 2 places sont prises/);
    // Doublon : un chantier ouvert porte déjà ce titre.
    const twin = (await h.run(block('chantier', { titre: 'chantier un', prompt: PROMPT }))).results[0];
    assertEquals(twin.status, 'refused');
    assertMatch(twin.message, /déjà ouvert/);
    assertEquals(h.mem.tasks.size, 3);
    // La file n'a pas de limite : bien au-delà de 12 chantiers ouverts, la création reste acceptée.
    for (let i = 4; i <= 20; i++) {
      const r = (await h.run(block('chantier', { titre: `Chantier numéro ${i}`, prompt: PROMPT }))).results[0];
      assertEquals(r.status, 'queued');
    }
    assertEquals(h.mem.tasks.size, 20);
    // Le doublon reste refusé dans une longue file.
    const late = (await h.run(block('chantier', { titre: 'Chantier numéro 17', prompt: PROMPT }))).results[0];
    assertEquals(late.status, 'refused');
    assertMatch(late.message, /déjà ouvert/);
  } finally {
    await h.stop();
  }
  const noRepo = harness({ project: { repo_url: '' } });
  try {
    const r = (await noRepo.run(block('chantier', { titre: 'Sans dépôt', prompt: PROMPT }))).results[0];
    assertEquals(r.status, 'refused');
    assertMatch(r.message, /pas de dépôt GitHub/);
    assertEquals(noRepo.mem.tasks.size, 0);
  } finally {
    await noRepo.stop();
  }
});

Deno.test('anciennes parties « en attente » : elles ne sont pas des chantiers ouverts', async () => {
  const h = harness();
  try {
    // Même titre qu'une ancienne partie : ce n'est pas un doublon.
    h.mem.addTask({ id: '00000000-0000-4000-8000-900000000000', project_id: 'p1', title: 'Nouveau', run_state: 'draft' });
    const r = (await h.run(block('chantier', { titre: 'Nouveau', prompt: PROMPT }))).results[0];
    assertEquals(r.status, 'done');
  } finally {
    await h.stop();
  }
});

Deno.test('chantier « apres » : id court, « precedent », et refus clairs (introuvable, ambigu, autre projet, abandonné)', async () => {
  const h = harness();
  try {
    const OPEN = '5b1c0000-0000-4000-8000-000000000001';
    h.mem.addTask({ id: OPEN, project_id: 'p1', title: 'Base', run_state: 'reported' });
    // Par identifiant court.
    const a = (await h.run(block('chantier', { titre: 'Suite', prompt: PROMPT, apres: '5b1c0000' }))).results[0];
    assertEquals(a.status, 'queued');
    assertMatch(a.message, /attend la fin de « Base » \[5b1c0000\]/);
    assertEquals(h.mem.tasks.get(a.chantier_id!)!.depends_on, OPEN);
    // « precedent » : le chantier créé juste avant, dans la même réponse.
    const { results } = await h.run(
      `${block('chantier', { titre: 'Premier', prompt: PROMPT })}\n${block('chantier', { titre: 'Second', prompt: PROMPT, apres: 'precedent' })}`,
    );
    assertEquals(results.map((r) => r.status === 'refused'), [false, false]);
    assertEquals(h.mem.tasks.get(results[1].chantier_id!)!.depends_on, results[0].chantier_id);
    assertEquals(h.mem.tasks.get(results[0].chantier_id!)!.depends_on, null);
    // « precedent » sans chantier créé avant.
    const none = (await h.run(block('chantier', { titre: 'Orphelin', prompt: PROMPT, apres: 'precedent' }))).results[0];
    assertEquals(none.status, 'refused');
    assertMatch(none.message, /precedent/);
    // Introuvable.
    const lost = (await h.run(block('chantier', { titre: 'Perdu', prompt: PROMPT, apres: 'deadbeef' }))).results[0];
    assertEquals(lost.status, 'refused');
    assertMatch(lost.message, /aucun chantier de ce projet/);
    // Autre projet.
    h.mem.addProject({ id: 'p2' });
    h.mem.addTask({ id: '77aa0000-0000-4000-8000-000000000009', project_id: 'p2', title: 'Ailleurs', run_state: 'reported' });
    const other = (await h.run(block('chantier', { titre: 'Voisin', prompt: PROMPT, apres: '77aa0000' }))).results[0];
    assertEquals(other.status, 'refused');
    assertMatch(other.message, /autre projet/);
    // Ambigu.
    h.mem.addTask({ id: '5b1c0000-0000-4000-8000-000000000002', project_id: 'p1', title: 'Jumeau', run_state: 'reported' });
    const amb = (await h.run(block('chantier', { titre: 'Confus', prompt: PROMPT, apres: '5b1c00' }))).results[0];
    assertEquals(amb.status, 'refused');
    assertMatch(amb.message, /Plusieurs chantiers/);
    // Abandonné.
    h.mem.addTask({ id: 'c0de0000-0000-4000-8000-000000000003', project_id: 'p1', title: 'Annulé', run_state: 'cancelled' });
    const dead = (await h.run(block('chantier', { titre: 'Après le mort', prompt: PROMPT, apres: 'c0de0000' }))).results[0];
    assertEquals(dead.status, 'refused');
    assertMatch(dead.message, /abandonné/);
    // Rien n'a été créé par les refus.
    assertFalse([...h.mem.tasks.values()].some((t) => ['Orphelin', 'Perdu', 'Voisin', 'Confus', 'Après le mort'].includes(t.title)));
  } finally {
    await h.stop();
  }
});

Deno.test('corriger : message dans la session, retour en file ; refusé si le chantier n’a pas rendu de rapport', async () => {
  const h = harness();
  try {
    h.reported(ID1);
    const r = (await h.run(block('corriger', { chantier: '3f9a1c', prompt: 'Le test X échoue : corrige-le puis relance npm test.' }))).results[0];
    assertEquals(r.status, 'queued');
    assertMatch(r.message, /même session, même dossier/);
    assertEquals(h.mem.stateOf(ID1), 'queued');
    assertEquals(h.mem.messagesOf('chat-w').map((m) => [m.role, m.content]), [['user', 'Le test X échoue : corrige-le puis relance npm test.']]);

    // Déjà en file : on ne relance pas un chantier qui n'a rien rendu.
    const again = (await h.run(block('corriger', { chantier: ID1, prompt: 'Encore une correction, plus longue.' }))).results[0];
    assertEquals(again.status, 'refused');
    assertMatch(again.message, /« En file »/);
    assertEquals(h.mem.messagesOf('chat-w').length, 1);

    // Échec : corrigeable. Inconnu ou ambigu : refusé avec l'explication.
    h.mem.addTask({ id: ID2, project_id: 'p1', title: 'Cassé', run_state: 'failed', worker_chat_id: 'chat-w2', attention: 'Plantage.' });
    assertEquals((await h.run(block('corriger', { chantier: '4a0b2d', prompt: 'Reprends et termine le travail.' }))).results[0].status, 'queued');
    assertEquals(h.mem.tasks.get(ID2)!.attention, '');
    assertMatch((await h.run(block('corriger', { chantier: 'aaaaaa', prompt: 'Un chantier qui n’existe pas du tout.' }))).results[0].message, /Aucun chantier ne correspond/);
    h.mem.addTask({ id: '3f9a1c2b-0000-4000-8000-0000000000ff', project_id: 'p1', title: 'Jumeau', run_state: 'reported' });
    assertMatch((await h.run(block('corriger', { chantier: '3f9a1c', prompt: 'Deux chantiers commencent par ces caractères.' }))).results[0].message, /Plusieurs chantiers/);
  } finally {
    await h.stop();
  }
});

Deno.test('corriger avec « apres » : message tout de suite, chantier en file qui attend ; dépendance déjà fusionnée = relance normale', async () => {
  const h = harness();
  try {
    h.reported(ID1);
    h.mem.addTask({ id: ID2, project_id: 'p1', title: 'Base', run_state: 'reported', worker_chat_id: 'chat-w2' });
    const r = (await h.run(block('corriger', { chantier: '3f9a1c', prompt: 'Corrige le test X, puis relance npm test.', apres: '4a0b2d' }))).results[0];
    assertEquals(r.status, 'queued');
    assertMatch(r.message, /attend la fin de « Base » \[4a0b2d3c\]/);
    assertEquals(h.mem.stateOf(ID1), 'queued');
    assertEquals(h.mem.tasks.get(ID1)!.depends_on, ID2);
    assertEquals(h.mem.messagesOf('chat-w').map((m) => m.content), ['Corrige le test X, puis relance npm test.']);

    // Sans « apres » : l'ancienne dépendance est effacée.
    h.mem.tasks.get(ID1)!.run_state = 'reported';
    assertEquals((await h.run(block('corriger', { chantier: ID1, prompt: 'Relance sans attendre personne, merci.' }))).results[0].status, 'queued');
    assertEquals(h.mem.tasks.get(ID1)!.depends_on, null);

    // Dépendance déjà fusionnée : relance normale, rien à attendre.
    h.mem.tasks.get(ID1)!.run_state = 'reported';
    h.mem.tasks.get(ID2)!.run_state = 'merged';
    const merged = (await h.run(block('corriger', { chantier: ID1, prompt: 'Corrige encore le test X, merci.', apres: ID2 }))).results[0];
    assertEquals(merged.status, 'queued');
    assertMatch(merged.message, /nouveau passage en file/);
    assertEquals(h.mem.tasks.get(ID1)!.depends_on, null);
  } finally {
    await h.stop();
  }
});

Deno.test('corriger avec « apres » : « precedent » désigne le chantier créé juste avant', async () => {
  const h = harness();
  try {
    h.reported(ID1);
    const text = `${block('chantier', { titre: 'Écran de connexion', prompt: PROMPT })}\n${block('corriger', { chantier: ID1, prompt: 'Corrige le test X après le nouvel écran.', apres: 'precedent' })}`;
    const results = (await h.run(text)).results;
    assertEquals(results.map((r) => r.status), ['done', 'queued']);
    assertEquals(h.mem.tasks.get(ID1)!.depends_on, results[0].chantier_id);

    // Sans chantier créé avant : refusé.
    h.mem.tasks.get(ID1)!.run_state = 'reported';
    const none = (await harness().run(block('corriger', { chantier: ID1, prompt: 'Corrige le test X, merci.', apres: 'precedent' }))).results[0];
    assertEquals(none.status, 'refused');
  } finally {
    await h.stop();
  }
});

Deno.test('corriger avec « apres » : refus clairs (soi-même, autre projet, introuvable, ambigu, abandonné, cercle), rien d’écrit', async () => {
  const h = harness();
  try {
    h.reported(ID1);
    h.mem.addTask({ id: '5b1c3e4d-0000-4000-8000-000000000003', project_id: 'p2', title: 'Ailleurs', run_state: 'reported' });
    h.mem.addTask({ id: '6c2d4f5e-0000-4000-8000-000000000004', project_id: 'p1', title: 'Annulé', run_state: 'cancelled' });
    const refuse = async (apres: string) => {
      const r = (await h.run(block('corriger', { chantier: ID1, prompt: 'Corrige le test X, puis relance npm test.', apres }))).results[0];
      assertEquals(r.status, 'refused', apres);
      return r.message;
    };
    assertMatch(await refuse('3f9a1c'), /s’attendre lui-même/);
    assertMatch(await refuse('5b1c3e'), /autre projet/);
    assertMatch(await refuse('aaaaaa'), /aucun chantier de ce projet/);
    assertMatch(await refuse('6c2d4f'), /abandonn|annul|fermé|ne peut pas/i);
    // Ambigu : deux chantiers du projet commencent par « 7d ».
    h.mem.addTask({ id: '7d2e5a10-0000-4000-8000-000000000005', project_id: 'p1', title: 'Jumeau 1', run_state: 'reported' });
    h.mem.addTask({ id: '7d2e5a11-0000-4000-8000-000000000006', project_id: 'p1', title: 'Jumeau 2', run_state: 'reported' });
    assertMatch(await refuse('7d2e5a'), /Plusieurs chantiers/);
    // Cercle : « Suite » attend déjà ID1.
    h.mem.addTask({ id: ID2, project_id: 'p1', title: 'Suite', run_state: 'queued', depends_on: ID1, worker_chat_id: 'chat-w2' });
    assertMatch(await refuse(ID2), /cercle/);
    assertEquals(h.mem.stateOf(ID1), 'reported');
    assertEquals(h.mem.messagesOf('chat-w').length, 0, 'aucun message envoyé à la session');
  } finally {
    await h.stop();
  }
});

Deno.test('fusionner : fait, en attente des tests, refusé par le serveur, refusé si pas de rapport ou fusion automatique coupée', async () => {
  const done = harness();
  try {
    done.reported(ID1);
    const r = (await done.run(block('fusionner', { chantier: '3f9a1c2b' }))).results[0];
    assertEquals(r.status, 'done');
    assertMatch(r.message, /PR n° 7 de « Connexion » \[3f9a1c2b\] fusionnée/);
    assertEquals(done.mem.stateOf(ID1), 'merged');
    assertEquals(done.calls.map((c) => [c.action, c.by]), [['merge', 'master']]);
  } finally {
    await done.stop();
  }

  const pending = harness({ merge: () => ({ merged: false, code: 'checks_pending', retry: true, message: '1 test pas encore terminé : la fusion attend.' }) });
  try {
    pending.reported(ID1);
    const r = (await pending.run(block('fusionner', { chantier: ID1 }))).results[0];
    assertEquals(r.status, 'queued');
    assertMatch(r.message, /sera refaite toute seule/);
    assertEquals(pending.mem.stateOf(ID1), 'merging');
    // Demander encore : « déjà en cours ».
    assertEquals((await pending.run(block('fusionner', { chantier: ID1 }))).results[0].message.includes('déjà en cours'), true);
    assertEquals(pending.calls.length, 1);
  } finally {
    await pending.stop();
  }

  const conflict = harness({ merge: () => ({ merged: false, code: 'conflict', retry: false, message: 'La PR a un conflit avec la branche par défaut.' }) });
  try {
    conflict.reported(ID1);
    const { results } = await conflict.run(block('fusionner', { chantier: ID1 }));
    assertEquals([results[0].status, results[0].message], ['refused', 'La PR a un conflit avec la branche par défaut.']);
    assertEquals(conflict.mem.stateOf(ID1), 'reported');
    // Le refus est renvoyé au Master, qui est réveillé pour corriger.
    const master = conflict.mem.messagesOf(conflict.masterId);
    assertEquals(master.at(-2)!.kind, 'event');
    assertStringIncludes(master.at(-2)!.content, 'refusé. La PR a un conflit');
    assertEquals(master.at(-1)!.status, 'pending');
  } finally {
    await conflict.stop();
  }

  const off = harness({ project: { auto_merge: false } });
  try {
    off.reported(ID1);
    const r = (await off.run(block('fusionner', { chantier: ID1 }))).results[0];
    assertEquals(r.status, 'refused');
    assertMatch(r.message, /Fusion automatique/);
    assertEquals(off.calls.length, 0, 'le serveur n’est même pas appelé');
    assertEquals(off.mem.stateOf(ID1), 'reported');
  } finally {
    await off.stop();
  }

  const early = harness();
  try {
    for (const state of ['draft', 'queued', 'running', 'failed', 'merged', 'cancelled'] as const) {
      early.mem.addTask({ id: `00000000-0000-4000-8000-1${state.length}0000000000`.slice(0, 36), project_id: 'p1', title: state, run_state: state });
    }
    for (const t of early.mem.tasks.values()) {
      const r = (await early.run(block('fusionner', { chantier: t.id }))).results[0];
      assertEquals([t.run_state, r.status], [t.run_state, 'refused']);
    }
    assertEquals(early.calls.length, 0);
  } finally {
    await early.stop();
  }
});

Deno.test('fermer : PR fermée sur GitHub, chantier abandonné ; refusé pendant une fusion ou s’il est déjà fini', async () => {
  const h = harness();
  try {
    h.reported(ID1);
    const r = (await h.run(block('fermer', { chantier: ID1, raison: 'Doublon avec un autre chantier.' }))).results[0];
    assertEquals(r.status, 'done');
    assertMatch(r.message, /abandonné\. La PR est fermée sur GitHub\. Raison : Doublon/);
    assertEquals(h.mem.stateOf(ID1), 'cancelled');
    assertEquals(h.mem.tasks.get(ID1)!.status, 'done');
    assertEquals(h.calls.map((c) => c.action), ['close_pr']);

    // Pas encore lancé : pas besoin d'appeler GitHub.
    h.mem.addTask({ id: ID2, project_id: 'p1', title: 'Pas lancé', run_state: 'queued', branch: 'ia-master/4a0b2d3c-pas-lance' });
    assertEquals((await h.run(block('fermer', { chantier: ID2 }))).results[0].status, 'done');
    assertEquals(h.calls.length, 1);

    // Déjà fini, ou en cours de fusion : refusé.
    assertMatch((await h.run(block('fermer', { chantier: ID1 }))).results[0].message, /déjà « Abandonné »/);
    h.mem.addTask({ id: '5b1c3e4d-0000-4000-8000-000000000003', project_id: 'p1', title: 'En fusion', run_state: 'merging' });
    assertMatch((await h.run(block('fermer', { chantier: '5b1c3e' }))).results[0].message, /fusion de .* est en cours/);
  } finally {
    await h.stop();
  }
});

Deno.test('terminer : supprime la note du projet ; préfixe inconnu ou ambigu refusé ; autre projet intact', async () => {
  const h = harness();
  try {
    const note = (id: string, project_id: string, title: string, body = '', kind: 'step' | 'idea' = 'step') => {
      h.mem.notes.push({ id, owner_id: 'u', project_id, task_id: null, title, body, kind, created_at: '2026-12-09T10:00:00Z', updated_at: '2026-12-09T10:00:00Z' });
    };
    note('1a2b3c4d-0000-4000-8000-000000000001', 'p1', 'Brancher les notifications');
    note('1a2b9999-0000-4000-8000-000000000002', 'p1', 'Autre étape');
    note('7e7e7e7e-0000-4000-8000-000000000003', 'p1', `${'y'.repeat(119)}…`, 'y'.repeat(300));
    note('5c5c5c5c-0000-4000-8000-000000000004', 'p2', 'Étape d’un autre projet');

    const ambiguous = (await h.run(block('terminer', { etape: '1a2b' }))).results[0];
    assertEquals([ambiguous.status, h.mem.notes.length], ['refused', 4]);
    assertStringIncludes(ambiguous.message, 'Plusieurs');

    const unknown = (await h.run(block('terminer', { etape: 'deadbeef' }))).results[0];
    assertEquals([unknown.status, h.mem.notes.length], ['refused', 4]);
    assertStringIncludes(unknown.message, 'Aucune prochaine étape');

    // Une note d'un autre projet ne se termine pas, même avec son identifiant exact.
    assertEquals((await h.run(block('terminer', { etape: '5c5c5c5c' }))).results[0].status, 'refused');
    assertEquals(h.mem.notes.length, 4);

    const done = (await h.run(block('terminer', { etape: '1a2b3c4d' }))).results[0];
    assertEquals([done.kind, done.status], ['terminer', 'done']);
    assertEquals(done.message, 'Étape terminée : Brancher les notifications');
    assertEquals(h.mem.notes.map((n) => n.id.slice(0, 8)), ['1a2b9999', '7e7e7e7e', '5c5c5c5c']);

    const long = (await h.run(block('terminer', { etape: '7e7e7e7e' }))).results[0];
    assertEquals(long.status, 'done');
    assertEquals(long.message.includes('y…'), true);
    assertEquals(h.mem.notes.map((n) => n.id.slice(0, 8)), ['1a2b9999', '5c5c5c5c']);

    // Une idée d'Antoine ne se retire pas.
    note('9d9d9d9d-0000-4000-8000-000000000005', 'p1', 'Mode sombre', '', 'idea');
    const idea = (await h.run(block('terminer', { etape: '9d9d9d9d' }))).results[0];
    assertEquals([idea.status, idea.message], ['refused', 'C’est une idée d’Antoine : tu ne peux pas la retirer.']);
    assertEquals(h.mem.notes.map((n) => n.id.slice(0, 8)), ['1a2b9999', '5c5c5c5c', '9d9d9d9d']);
  } finally {
    await h.stop();
  }
});

Deno.test('note et question : la note est ajoutée aux prochaines étapes, la question est affichée telle quelle', async () => {
  const h = harness();
  try {
    const { results } = await h.run(
      [block('note', { texte: 'Brancher les notifications sur l’écran Réglages.' }), block('question', { texte: 'Un écran de connexion ou deux ?' })].join('\n'),
    );
    assertEquals(results.map((r) => [r.kind, r.status]), [['note', 'done'], ['question', 'done']]);
    assertEquals(results[1].message, 'Un écran de connexion ou deux ?');
    assertEquals(h.mem.notes.map((n) => [n.title, n.project_id]), [['Brancher les notifications sur l’écran Réglages.', 'p1']]);
    const long = 'x'.repeat(300);
    await h.run(block('note', { texte: long }));
    assertEquals(h.mem.notes[1].body, long);
    assertEquals(h.mem.notes.map((n) => n.kind), ['step', 'step']);
    assertEquals(h.mem.notes[1].title.length <= 120, true);
  } finally {
    await h.stop();
  }
});

Deno.test('reagir : résultat « done » avec l’emoji, rien d’autre n’est écrit, pas de message automatique', async () => {
  const h = harness();
  try {
    const { results, messageId } = await h.run(block('reagir', { emoji: '👍' }));
    assertEquals(results, [{ kind: 'reagir', status: 'done', message: '👍' }]);
    assertEquals(h.mem.messages.find((m) => m.id === messageId)!.actions, results);
    assertEquals(h.mem.tasks.size, 0);
    assertEquals(h.mem.notes.length, 0);
    assertEquals(h.calls.length, 0);
    // Aucun message automatique renvoyé au Master.
    assertEquals(h.mem.messagesOf(h.masterId).some((m) => m.kind === 'event'), false);
  } finally {
    await h.stop();
  }
});

Deno.test('reagir : emoji hors liste ou clé en trop refusés, un seul bloc par réponse', async () => {
  const h = harness();
  try {
    const { results } = await h.run(
      [block('reagir', { emoji: '😂' }), block('reagir', { emoji: '👍', texte: 'x' }), block('reagir', { emoji: '✅' }), block('reagir', { emoji: '🙏' })].join('\n'),
    );
    assertEquals(results.map((r) => r.status), ['invalid', 'invalid', 'done', 'refused']);
    assertMatch(results[0].message, /« emoji » non autorisé/);
    assertMatch(results[1].message, /clé inconnue/);
    assertEquals(results[2].message, '✅');
    assertMatch(results[3].message, /Un seul bloc « reagir »/);
  } finally {
    await h.stop();
  }
});

Deno.test('blocs invalides : jamais exécutés, l’erreur est montrée et renvoyée au Master', async () => {
  const h = harness();
  try {
    const text = [
      block('chantier', '{"titre": "Mal fermé", "prompt": "court"}'),
      block('fusionner', { chantier: ID1, extra: true }),
      block('corriger', 'pas du JSON'),
      '```fermer\n{"chantier": "3f9a1c2b"',
    ].join('\n');
    const { results, messageId } = await h.run(text);
    assertEquals(results.map((r) => r.status), ['invalid', 'invalid', 'invalid', 'invalid']);
    assertMatch(results[0].message, /« prompt » est trop court/);
    assertMatch(results[1].message, /clé inconnue/);
    assertMatch(results[3].message, /jamais fermé/);
    assertEquals(h.mem.tasks.size, 0);
    assertEquals(h.calls.length, 0);
    assertEquals(h.mem.messages.find((m) => m.id === messageId)!.actions.length, 4);
    const master = h.mem.messagesOf(h.masterId);
    const feedback = master.at(-2)!;
    assertEquals([feedback.role, feedback.kind], ['user', 'event']);
    assertStringIncludes(feedback.content, '4 de tes actions n’ont pas été exécutées');
    assertStringIncludes(feedback.content, 'bloc invalide');
    assertEquals(master.at(-1)!.status, 'pending');
  } finally {
    await h.stop();
  }
});

Deno.test('plus de 9 blocs : les suivants sont refusés', async () => {
  const h = harness();
  try {
    const { results } = await h.run(Array.from({ length: 11 }, (_, i) => block('note', { texte: `Étape ${i}` })).join('\n'));
    assertEquals(results.map((r) => r.status), [...Array(9).fill('done'), 'invalid', 'invalid']);
    assertEquals(h.mem.notes.length, 9);
  } finally {
    await h.stop();
  }
});

Deno.test('garde-fou : après 3 réponses de suite en échec, le moteur ne relance plus le Master tout seul', async () => {
  const h = harness();
  try {
    // Antoine parle, le Master répond mal trois fois d'affilée (chaque échec est renvoyé et provoque une nouvelle réponse).
    await h.mem.store.addMessage(h.masterId, { role: 'user', content: 'Lance la connexion', kind: 'text' });
    const bad = block('fusionner', { chantier: 'aaaaaa' });
    const dropPending = () => {
      for (let i = h.mem.messages.length - 1; i >= 0; i--) if (h.mem.messages[i].status === 'pending') h.mem.messages.splice(i, 1);
    };
    const sent: number[] = [];
    for (let i = 0; i < 5; i++) {
      // La réponse en attente EST la réponse suivante du Master (ici, `run` en crée une : on retire l'ancienne).
      dropPending();
      const before = h.mem.messagesOf(h.masterId).filter((m) => m.kind === 'event').length;
      await h.run(bad);
      sent.push(h.mem.messagesOf(h.masterId).filter((m) => m.kind === 'event').length - before);
    }
    assertEquals(sent, [1, 1, 1, 0, 0], 'trois renvois, puis plus rien');
    assert(h.logs.some((l) => l.includes('je ne le relance plus tout seul')));
    // Un message d'Antoine remet le compteur à zéro.
    await h.mem.store.addMessage(h.masterId, { role: 'user', content: 'Reprends calmement', kind: 'text' });
    dropPending();
    const before = h.mem.messagesOf(h.masterId).filter((m) => m.kind === 'event').length;
    await h.run(bad);
    assertEquals(h.mem.messagesOf(h.masterId).filter((m) => m.kind === 'event').length - before, 1);
  } finally {
    await h.stop();
  }
});

Deno.test('réponse sans bloc : rien n’est écrit, mais un rapport arrivé pendant la réponse est traité ensuite', async () => {
  const h = harness();
  try {
    const { results, messageId } = await h.run('Voici où nous en sommes : tout avance.');
    assertEquals(results, []);
    assertEquals(h.mem.messages.find((m) => m.id === messageId)!.actions, []);
    assertEquals(h.mem.messagesOf(h.masterId).length, 1, 'rien à répondre : pas de nouvelle réponse');

    // Un rapport est arrivé pendant que le Master répondait : à la fin de sa réponse, une nouvelle est demandée.
    const message = await h.mem.store.addMessage(h.masterId, { role: 'assistant', content: 'Je relis…', status: 'running' });
    await h.mem.store.addMessage(h.masterId, { role: 'user', kind: 'report', chantier_id: ID1, content: 'Rapport du chantier' });
    message.status = 'done';
    h.mem.messages.find((m) => m.id === message.id)!.status = 'done';
    await runMasterActions(
      { store: h.mem.store, manager: h.manager, github: () => Promise.resolve({ ok: false, code: 'x', message: 'x' }), engineId: 'engine-1', log: () => {} },
      { chatId: h.masterId, projectId: 'p1', messageId: message.id, text: 'Je relis…' },
    );
    const last = h.mem.messagesOf(h.masterId).at(-1)!;
    // Réaction automatique (pas de message d'Antoine) : Sonnet, pas Opus.
    assertEquals([last.role, last.status, last.model], ['assistant', 'pending', 'sonnet']);
  } finally {
    await h.stop();
  }
});

Deno.test('une action qui plante devient une erreur lisible sans arrêter les suivantes', async () => {
  const h = harness();
  try {
    const failing = { ...h.mem.store, addNote: () => Promise.reject(new Error(`base indisponible ghp_${'a1B2c3D4e5'.repeat(4)}`)) };
    const message = await h.mem.store.addMessage(h.masterId, { role: 'assistant', content: 'x', status: 'done' });
    const results = await runMasterActions(
      { store: failing, manager: h.manager, github: () => Promise.resolve({ ok: false, code: 'x', message: 'x' }), engineId: 'engine-1', log: () => {} },
      { chatId: h.masterId, projectId: 'p1', messageId: message.id, text: [block('note', { texte: 'Une note' }), block('question', { texte: 'Une question ?' })].join('\n') },
    );
    assertEquals(results.map((r) => r.status), ['error', 'done']);
    assertMatch(results[0].message, /Erreur technique : base indisponible/);
    assertFalse(results[0].message.includes('ghp_'), 'un secret dans une erreur est masqué');
  } finally {
    await h.stop();
  }
});

Deno.test('renfort : demandé au départ (avec « apres » aussi), absent sans la clé', async () => {
  const h = harness();
  try {
    const simple = await h.run(block('chantier', { titre: 'Simple', prompt: PROMPT }));
    assertEquals(h.mem.tasks.get(simple.results[0].chantier_id!)!.renfort, false);
    assertEquals(simple.results[0].renfort, undefined);
    assertFalse(simple.results[0].message.includes('Renfort'));

    const fort = await h.run(block('chantier', { titre: 'Sécurité', prompt: PROMPT, renfort: true, apres: simple.results[0].chantier_id }));
    const task = h.mem.tasks.get(fort.results[0].chantier_id!)!;
    assertEquals([task.renfort, task.depends_on, task.run_state], [true, simple.results[0].chantier_id, 'queued']);
    assertEquals(fort.results[0].renfort, true);
    assertStringIncludes(fort.results[0].message, 'Renfort Opus pour ce passage.');
  } finally {
    await h.stop();
  }
});

Deno.test('renfort : sur une correction, puis retour au modèle normal à la correction suivante', async () => {
  const h = harness();
  try {
    h.reported(ID1);
    const fort = await h.run(block('corriger', { chantier: ID1.slice(0, 8), prompt: 'Corrige encore la connexion qui échoue.', renfort: true }));
    assertEquals([fort.results[0].status, fort.results[0].renfort, h.mem.tasks.get(ID1)!.renfort], ['queued', true, true]);

    Object.assign(h.mem.tasks.get(ID1)!, { run_state: 'reported', renfort: false });
    const normal = await h.run(block('corriger', { chantier: ID1.slice(0, 8), prompt: 'Un petit réglage sur le titre de la page.' }));
    assertEquals([normal.results[0].status, normal.results[0].renfort, h.mem.tasks.get(ID1)!.renfort], ['queued', undefined, false]);
  } finally {
    await h.stop();
  }
});

Deno.test('renfort : valeur non booléenne refusée avec un message clair, aucun chantier créé', async () => {
  const h = harness();
  try {
    const { results } = await h.run(block('chantier', { titre: 'Mauvais', prompt: PROMPT, renfort: 'true' }));
    assertEquals(results[0].status, 'invalid');
    assertStringIncludes(results[0].message, '« renfort » doit être true ou false');
    assertEquals(h.mem.tasks.size, 0);
  } finally {
    await h.stop();
  }
});

Deno.test('renfort : Gemini ou modèle précis choisi par Antoine, le Master est informé que le renfort est ignoré', async () => {
  const choices = [
    { worker_tool: 'antigravity', worker_profile_id: 'antigravity', worker_model: null },
    { worker_tool: 'claude', worker_profile_id: 'claude-1', worker_model: 'haiku' },
  ];
  for (const choice of choices) {
    const h = harness();
    try {
      h.mem.store.aiChoice = () => Promise.resolve(choice as AiChoice);
      const { results } = await h.run(block('chantier', { titre: 'Choisi', prompt: PROMPT, renfort: true }));
      assertEquals([results[0].status, results[0].renfort], ['done', undefined]);
      assertStringIncludes(results[0].message, 'Renfort Opus ignoré');
    } finally {
      await h.stop();
    }
  }
});

Deno.test('renfort : base sans la migration, le chantier est créé et corrigé quand même, sans renfort', async () => {
  const h = harness();
  try {
    const create = h.mem.store.createTask.bind(h.mem.store);
    h.mem.store.createTask = async (t) => {
      if ('renfort' in t) throw new Error("Could not find the 'renfort' column of 'tasks' in the schema cache");
      const task = await create(t);
      delete h.mem.tasks.get(task.id)!.renfort;
      return task;
    };
    const made = await h.run(block('chantier', { titre: 'Vieille base', prompt: PROMPT, renfort: true }));
    assertEquals([made.results[0].status, made.results[0].renfort], ['done', undefined]);
    assertStringIncludes(made.results[0].message, 'la base n’est pas à jour');

    const old = h.reported(ID2);
    delete old.renfort;
    const fixed = await h.run(block('corriger', { chantier: ID2.slice(0, 8), prompt: 'Corrige la page de connexion.', renfort: true }));
    assertEquals([fixed.results[0].status, fixed.results[0].renfort], ['queued', undefined]);
    assertFalse('renfort' in h.mem.tasks.get(ID2)!, 'colonne absente : jamais écrite');
  } finally {
    await h.stop();
  }
});
