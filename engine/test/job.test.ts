import type { ChatMessage, EngineProfile } from '@ia-master/core';
import { assertEquals, assertStringIncludes } from 'jsr:@std/assert@1';

import type { ToolEvent } from '../src/events.ts';
import { buildPrompt, type ChatInfo, type JobStore, type MessagePatch, processJob, type ToolRequest } from '../src/job.ts';

const claude: EngineProfile = { id: 'claude-1', tool: 'claude', label: 'Claude 1', ready: true, models: [] };

function msg(id: string, role: 'user' | 'assistant', content: string, at: number, extra: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id,
    owner_id: 'u',
    chat_id: 'c',
    role,
    content,
    status: 'done',
    engine_id: null,
    profile_id: null,
    model: null,
    error: null,
    usage: null,
    attachments: [],
    created_at: new Date(1_700_000_000_000 + at * 1000).toISOString(),
    updated_at: '',
    ...extra,
  };
}

function setup(history: ChatMessage[], sessions: Record<string, string> = {}) {
  const job = history[history.length - 1];
  const updates: MessagePatch[] = [];
  const saved: Record<string, string> = {};
  const chat: ChatInfo = { id: 'c', project_id: 'p', system_context: 'Projet : Site vitrine', sessions };
  const store: JobStore = {
    loadChat: () => Promise.resolve(chat),
    loadHistory: () => Promise.resolve(history),
    updateMessage: (_id, patch) => (updates.push(patch), Promise.resolve()),
    saveSession: (_c, p, s) => ((saved[p] = s), Promise.resolve()),
    downloadAttachment: (path) =>
      path.includes('absent') ? Promise.reject(new Error('Object not found')) : Promise.resolve(new TextEncoder().encode(`contenu de ${path}`)),
  };
  return { job, updates, saved, store };
}

function fakeRunner(scripts: ((req: ToolRequest) => ToolEvent[] | Promise<ToolEvent[]>)[], calls: ToolRequest[]) {
  return async (req: ToolRequest) => {
    calls.push(req);
    const events = await scripts[calls.length - 1](req);
    for (const e of events) req.onEvent(e);
    return {};
  };
}

Deno.test('première réponse : contexte du projet, message seul, session enregistrée', async () => {
  const history = [msg('1', 'user', 'Bonjour', 1), msg('2', 'assistant', '', 2, { status: 'running', profile_id: 'claude-1', model: 'sonnet' })];
  const { job, updates, saved, store } = setup(history);
  const calls: ToolRequest[] = [];
  const runTool = fakeRunner([() => [
    { kind: 'session', id: 's1' },
    { kind: 'delta', text: 'Sal' },
    { kind: 'delta', text: 'ut' },
    { kind: 'final', text: 'Salut', usage: { output_tokens: 2 } },
  ]], calls);
  await processJob(job, { store, profiles: () => [claude], runTool, workspace: () => '/tmp/x', flushEveryMs: 0 }, new AbortController().signal);
  assertEquals(calls[0].prompt, 'Bonjour');
  assertEquals(calls[0].systemContext, 'Projet : Site vitrine');
  assertEquals(calls[0].resume, null);
  assertEquals(calls[0].model, 'sonnet');
  assertEquals(saved, { 'claude-1': 's1' });
  assertEquals(updates.at(-1), { status: 'done', content: 'Salut', error: null, usage: { output_tokens: 2 } });
  assertEquals(updates.some((u) => u.content === 'Sal'), true, 'texte envoyé au fil de l’eau');
});

Deno.test('suite de conversation : reprise de la session, sans contexte ni historique', async () => {
  const history = [
    msg('1', 'user', 'Bonjour', 1),
    msg('2', 'assistant', 'Salut', 2),
    msg('3', 'user', 'Et ensuite ?', 3),
    msg('4', 'assistant', '', 4, { status: 'running', profile_id: 'claude-1' }),
  ];
  const { job, store } = setup(history, { 'claude-1': 's1' });
  const calls: ToolRequest[] = [];
  const runTool = fakeRunner([() => [{ kind: 'final', text: 'Voilà' }]], calls);
  await processJob(job, { store, profiles: () => [claude], runTool, workspace: () => '/tmp/x' }, new AbortController().signal);
  assertEquals(calls[0].resume, 's1');
  assertEquals(calls[0].prompt, 'Et ensuite ?');
  assertEquals(calls[0].systemContext, null);
});

Deno.test('changement d’IA en cours de route : l’historique est transmis', () => {
  const history = [msg('1', 'user', 'Bonjour', 1), msg('2', 'assistant', 'Salut', 2), msg('3', 'user', 'Résume', 3)];
  const p = buildPrompt(history, false);
  assertStringIncludes(p, 'Antoine : Bonjour');
  assertStringIncludes(p, 'IA : Salut');
  assertStringIncludes(p, 'Nouveau message d’Antoine :\nRésume');
});

Deno.test('session perdue : on repart avec l’historique', async () => {
  const history = [msg('1', 'user', 'Bonjour', 1), msg('2', 'assistant', 'Salut', 2), msg('3', 'user', 'Suite', 3), msg('4', 'assistant', '', 4, { status: 'running', profile_id: 'claude-1' })];
  const { job, updates, store } = setup(history, { 'claude-1': 'perdue' });
  const calls: ToolRequest[] = [];
  const runTool = fakeRunner([
    () => [{ kind: 'final', text: '', error: 'SESSION_INTROUVABLE' }],
    () => [{ kind: 'session', id: 's2' }, { kind: 'final', text: 'Repris' }],
  ], calls);
  await processJob(job, { store, profiles: () => [claude], runTool, workspace: () => '/tmp/x' }, new AbortController().signal);
  assertEquals(calls.length, 2);
  assertEquals(calls[1].resume, null);
  assertStringIncludes(calls[1].prompt, 'IA : Salut');
  assertEquals(updates.at(-1)?.status, 'done');
  assertEquals(updates.at(-1)?.content, 'Repris');
});

Deno.test('erreur de l’outil : message lisible, texte partiel gardé', async () => {
  const history = [msg('1', 'user', 'Bonjour', 1), msg('2', 'assistant', '', 2, { status: 'running', profile_id: 'claude-1' })];
  const { job, updates, store } = setup(history);
  const runTool = fakeRunner([() => [{ kind: 'delta', text: 'Déb' }, { kind: 'final', text: '', error: 'Limite atteinte' }]], []);
  await processJob(job, { store, profiles: () => [claude], runTool, workspace: () => '/tmp/x', flushEveryMs: 0 }, new AbortController().signal);
  assertEquals(updates.at(-1), { status: 'error', content: 'Déb', error: 'Limite atteinte', usage: null });
});

Deno.test('profil absent ou pas prêt : erreur claire sans lancer d’outil', async () => {
  const history = [msg('1', 'user', 'Bonjour', 1), msg('2', 'assistant', '', 2, { status: 'running', profile_id: 'claude-2' })];
  const { job, updates, store } = setup(history);
  const calls: ToolRequest[] = [];
  await processJob(job, { store, profiles: () => [claude, { ...claude, id: 'claude-2', ready: false, detail: 'pas connecté' }], runTool: fakeRunner([], calls), workspace: () => '/tmp/x' }, new AbortController().signal);
  assertEquals(calls.length, 0);
  assertEquals(updates.at(-1)?.status, 'error');
  assertStringIncludes(String(updates.at(-1)?.error), 'pas connecté');
});

Deno.test('arrêt demandé : réponse marquée arrêtée avec le texte déjà reçu', async () => {
  const history = [msg('1', 'user', 'Bonjour', 1), msg('2', 'assistant', '', 2, { status: 'running', profile_id: 'claude-1' })];
  const { job, updates, store } = setup(history);
  const ctrl = new AbortController();
  const runTool = fakeRunner([() => {
    ctrl.abort();
    return [{ kind: 'delta', text: 'Début' }];
  }], []);
  await processJob(job, { store, profiles: () => [claude], runTool, workspace: () => '/tmp/x' }, ctrl.signal);
  assertEquals(updates.at(-1), { status: 'cancelled', content: 'Début' });
});

Deno.test('pièces jointes : déposées dans le dossier de travail et signalées à l’IA', async () => {
  const photo = { path: 'u/c/1-photo.jpg', name: 'Ma photo.jpg', type: 'image/jpeg', size: 10 };
  const history = [
    msg('a1', 'user', 'Voici un devis', 1, { attachments: [{ path: 'u/c/0-devis.pdf', name: 'devis.pdf', type: 'application/pdf', size: 5 }] }),
    msg('a2', 'assistant', 'Bien reçu', 2),
    msg('a3abcdef99', 'user', '', 3, { attachments: [photo] }),
    msg('a4', 'assistant', '', 4, { status: 'running', profile_id: 'claude-1' }),
  ];
  const { job, updates, store } = setup(history);
  const written: Record<string, string> = {};
  const calls: ToolRequest[] = [];
  const runTool = fakeRunner([() => [{ kind: 'final', text: 'Jolie photo' }]], calls);
  await processJob(
    job,
    {
      store,
      profiles: () => [claude],
      runTool,
      workspace: () => '/ws',
      writeFile: (p, d) => ((written[p] = new TextDecoder().decode(d)), Promise.resolve()),
      flushEveryMs: 0,
    },
    new AbortController().signal,
  );
  assertEquals(written, { '/ws/fichiers-joints/a3abcdef-1-Ma-photo.jpg': 'contenu de u/c/1-photo.jpg' });
  assertStringIncludes(calls[0].prompt, 'Antoine : Voici un devis [fichiers joints : devis.pdf]');
  assertStringIncludes(calls[0].prompt, 'fichiers-joints/a3abcdef-1-Ma-photo.jpg (image, nom d\'origine : Ma photo.jpg)');
  assertStringIncludes(calls[0].prompt, 'outil de lecture');
  assertEquals(calls[0].cwd, '/ws');
  assertEquals(updates.at(-1)?.status, 'done');
});

Deno.test('pièces jointes : fichier introuvable, erreur claire sans lancer l’IA', async () => {
  const history = [
    msg('b1', 'user', 'Regarde', 1, { attachments: [{ path: 'u/c/absent.png', name: 'absent.png', type: 'image/png', size: 1 }] }),
    msg('b2', 'assistant', '', 2, { status: 'running', profile_id: 'claude-1' }),
  ];
  const { job, updates, store } = setup(history);
  const calls: ToolRequest[] = [];
  await processJob(
    job,
    { store, profiles: () => [claude], runTool: fakeRunner([], calls), workspace: () => '/ws', writeFile: () => Promise.resolve() },
    new AbortController().signal,
  );
  assertEquals(calls.length, 0);
  assertEquals(updates.at(-1)?.status, 'error');
  assertStringIncludes(updates.at(-1)?.error ?? '', 'absent.png');
});
