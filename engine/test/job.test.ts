import type { ChatMessage, EngineProfile } from '@ia-master/core';
import { assertEquals, assertStringIncludes } from 'jsr:@std/assert@1';

import type { ToolEvent } from '../src/events.ts';
import {
  buildPrompt,
  type ChatInfo,
  finalReply,
  sessionTooCostly,
  NOTE_UNCHANGED,
  normalizeNote,
  type JobStore,
  type MessagePatch,
  processJob,
  sessionKey,
  type ToolRequest,
} from '../src/job.ts';
import type { QuotaWrite } from '../src/quotas.ts';
import { explainClaudeError } from '../src/tools/claude.ts';

const claude: EngineProfile = { id: 'claude-1', tool: 'claude', label: 'Claude 1', ready: true, models: [] };
const claude2: EngineProfile = { id: 'claude-2', tool: 'claude', label: 'Claude 2', ready: true, models: [] };
const gemini: EngineProfile = { id: 'antigravity', tool: 'antigravity', label: 'Gemini (Google AI Plus, via Antigravity)', ready: true, models: [] };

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
    notice: null,
    kind: 'text',
    chantier_id: null,
    actions: [],
    created_at: new Date(1_700_000_000_000 + at * 1000).toISOString(),
    updated_at: '',
    ...extra,
  };
}

function setup(history: ChatMessage[], sessions: Record<string, string> = {}, effort: string | null = null, kind?: string) {
  const job = history[history.length - 1];
  const updates: MessagePatch[] = [];
  const saved: Record<string, string> = {};
  const quotas: QuotaWrite[] = [];
  const chat: ChatInfo = { id: 'c', project_id: 'p', system_context: 'Projet : Site vitrine', sessions, effort, kind };
  const store: JobStore = {
    loadChat: () => Promise.resolve(chat),
    loadHistory: () => Promise.resolve(history),
    updateMessage: (_id, patch) => (updates.push(patch), Promise.resolve()),
    saveSession: (_c, p, s) => ((saved[p] = s), Promise.resolve()),
    saveQuota: (q) => (quotas.push(q), Promise.resolve()),
    downloadAttachment: (path) =>
      path.includes('absent') ? Promise.reject(new Error('Object not found')) : Promise.resolve(new TextEncoder().encode(`contenu de ${path}`)),
  };
  return { job, updates, saved, quotas, store };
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

Deno.test('reprise Antigravity : le contexte n’est pas recollé dans le message', async () => {
  const history = [
    msg('1', 'user', 'Bonjour', 1),
    msg('2', 'assistant', 'Salut', 2),
    msg('3', 'user', 'Suite', 3),
    msg('4', 'assistant', '', 4, { status: 'running', profile_id: 'antigravity' }),
  ];
  const { job, store } = setup(history, { antigravity: 'conv-1' });
  const calls: ToolRequest[] = [];
  const runTool = fakeRunner([() => [{ kind: 'final', text: 'ok' }]], calls);
  await processJob(job, { store, profiles: () => [gemini], runTool, workspace: () => '/tmp/x' }, new AbortController().signal);
  assertEquals(calls[0].resume, 'conv-1');
  assertEquals(calls[0].systemContext, null);
});

Deno.test('suite de conversation : reprise de la session, avec le contexte pour Claude, sans historique', async () => {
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
  assertEquals(calls[0].systemContext, 'Projet : Site vitrine');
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

Deno.test('session liée à une autre conversation : une seule relance depuis l’historique, sans boucle', async () => {
  const history = [msg('1', 'user', 'Bonjour', 1), msg('2', 'assistant', 'Salut', 2), msg('3', 'user', 'Suite', 3), msg('4', 'assistant', '', 4, { status: 'running', profile_id: 'claude-1' })];
  const { job, updates, store } = setup(history, { 'claude-1': 's1' });
  const calls: ToolRequest[] = [];
  const failing = (): ToolEvent[] => [{ kind: 'final', text: '', error: explainClaudeError('API Error: 400 thinking block is bound to a different conversation') }];
  const outcome = await processJob(job, { store, profiles: () => [claude], runTool: fakeRunner([failing, failing, failing], calls), workspace: () => '/tmp/x' }, new AbortController().signal);
  assertEquals(calls.map((c) => c.resume), ['s1', null]);
  assertEquals(outcome, 'error');
  assertEquals(updates.at(-1)?.error, 'La conversation n’a pas pu reprendre.');
});

Deno.test('préparation en parallèle : code, état des chantiers et compte sont lancés sans s’attendre', async () => {
  const history = [msg('1', 'user', 'Où en est-on ?', 1), msg('2', 'assistant', '', 2, { status: 'running', profile_id: 'claude-1' })];
  const { job, store } = setup(history, {}, null, 'master');
  const started: string[] = [];
  let release = () => {};
  const gate = new Promise<void>((r) => (release = r));
  const step = async (name: string) => {
    started.push(name);
    if (started.length === 3) release();
    await gate; // en série, la première étape resterait bloquée ici
  };
  const calls: ToolRequest[] = [];
  await processJob(job, {
    store,
    profiles: () => [claude],
    runTool: fakeRunner([() => [{ kind: 'final', text: 'ok' }]], calls),
    workspace: () => '/tmp/x',
    pilotCode: async () => (await step('code'), 'NOTE CODE'),
    masterNote: async () => {
      await step('état');
      throw new Error('base en panne');
    },
    quotas: () => Promise.resolve([]),
    refreshQuotas: () => step('compte'),
  }, new AbortController().signal);
  assertEquals(started.sort(), ['code', 'compte', 'état']);
  assertStringIncludes(calls[0].prompt, 'NOTE CODE');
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

// ---------------------------------------------------------------------------
// Limites d'abonnement : mesures enregistrées, bascule vers l'autre compte Claude
// ---------------------------------------------------------------------------

const LIMIT_ERROR = explainClaudeError('Claude AI usage limit reached|1796814000');
const limitEvent = (window: string, status: 'allowed' | 'allowed_warning' | 'rejected', usedPct: number | null = null, resetsAt: string | null = null): ToolEvent => ({
  kind: 'limit',
  window,
  status,
  usedPct,
  resetsAt,
});

/** Une discussion avec un échange passé, une session Claude 1 et une demande en cours sur Claude 1. */
function limitedChat(effort: string | null = 'high', model = 'opus') {
  const history = [
    msg('1', 'user', 'Bonjour', 1),
    msg('2', 'assistant', 'Salut', 2, { profile_id: 'claude-1' }),
    msg('3', 'user', 'Résume le projet', 3),
    msg('4', 'assistant', '', 4, { status: 'running', profile_id: 'claude-1', model }),
  ];
  return setup(history, { 'claude-1': 's1' }, effort);
}

Deno.test('limite atteinte : la demande repart sur l’autre compte Claude, sans session, avec le même modèle et le même effort', async () => {
  const { job, updates, saved, store } = limitedChat('high', 'opus');
  const calls: ToolRequest[] = [];
  const runTool = fakeRunner([
    () => [{ kind: 'session', id: 's1' }, { kind: 'final', text: '', error: LIMIT_ERROR }],
    () => [{ kind: 'session', id: 's2' }, { kind: 'delta', text: 'Voi' }, { kind: 'delta', text: 'là' }, { kind: 'final', text: 'Voilà', usage: { output_tokens: 3 } }],
  ], calls);
  await processJob(job, { store, profiles: () => [claude, claude2], runTool, workspace: () => '/tmp/x', flushEveryMs: 0 }, new AbortController().signal);

  assertEquals(calls.length, 2);
  assertEquals(calls[0].profile.id, 'claude-1');
  assertEquals(calls[0].resume, 's1');
  assertEquals(calls[1].profile.id, 'claude-2');
  assertEquals(calls[1].resume, null);
  assertEquals(calls[1].model, 'opus');
  assertEquals(calls[1].effort, 'high');
  assertEquals(calls[1].systemContext, 'Projet : Site vitrine');
  assertStringIncludes(calls[1].prompt, 'Antoine : Bonjour');
  assertStringIncludes(calls[1].prompt, 'IA : Salut');
  assertStringIncludes(calls[1].prompt, 'Nouveau message d’Antoine :\nRésume le projet');
  // Le message annonce tout de suite le changement de compte, puis la réponse arrive.
  const notice = 'Limite atteinte sur Claude 1 : réponse faite avec Claude 2.';
  assertEquals(updates.find((u) => u.profile_id === 'claude-2'), { profile_id: 'claude-2', notice, content: '', error: null });
  assertEquals(updates.at(-1), { status: 'done', content: 'Voilà', error: null, usage: { output_tokens: 3 }, profile_id: 'claude-2', notice });
  assertEquals(updates.some((u) => u.status === 'error'), false);
  // La conversation de Claude 1 (déjà connue) reste telle quelle ; Claude 2 a maintenant la sienne.
  assertEquals(saved, { 'claude-2': 's2' });
});

Deno.test('limite atteinte : un évènement « rejected » suffit, même si l’erreur ne dit rien de la limite', async () => {
  const { job, updates, store } = limitedChat();
  const calls: ToolRequest[] = [];
  const runTool = fakeRunner([
    () => [limitEvent('five_hour', 'rejected', 100, '2026-12-09T11:00:00.000Z'), { kind: 'final', text: '', error: 'Claude Code a échoué sans message.' }],
    () => [{ kind: 'final', text: 'Fait' }],
  ], calls);
  await processJob(job, { store, profiles: () => [claude, claude2], runTool, workspace: () => '/tmp/x' }, new AbortController().signal);
  assertEquals(calls.map((c) => c.profile.id), ['claude-1', 'claude-2']);
  assertEquals(updates.at(-1)?.status, 'done');
  assertEquals(updates.at(-1)?.profile_id, 'claude-2');
});

Deno.test('limite atteinte : libellés courts, sans l’adresse e-mail', async () => {
  const { job, updates, store } = limitedChat();
  const runTool = fakeRunner([
    () => [{ kind: 'final', text: '', error: LIMIT_ERROR }],
    () => [{ kind: 'final', text: 'Fait' }],
  ], []);
  const one = { ...claude, label: 'Claude (compte 1) · antoine@example.com' };
  const two = { ...claude2, label: 'Claude (compte 2) · autre@example.com' };
  await processJob(job, { store, profiles: () => [one, two], runTool, workspace: () => '/tmp/x' }, new AbortController().signal);
  assertEquals(updates.at(-1)?.notice, 'Limite atteinte sur Claude 1 : réponse faite avec Claude 2.');
});

Deno.test('limite atteinte : le texte partiel du premier compte n’est pas gardé quand l’autre répond', async () => {
  const { job, updates, store } = limitedChat();
  const runTool = fakeRunner([
    () => [{ kind: 'delta', text: 'Déb' }, { kind: 'final', text: '', error: LIMIT_ERROR }],
    () => [{ kind: 'delta', text: 'Réponse' }, { kind: 'final', text: 'Réponse' }],
  ], []);
  await processJob(job, { store, profiles: () => [claude, claude2], runTool, workspace: () => '/tmp/x', flushEveryMs: 0 }, new AbortController().signal);
  assertEquals(updates.at(-1)?.content, 'Réponse');
  assertEquals(updates.findIndex((u) => u.content === 'Déb') < updates.findIndex((u) => u.profile_id === 'claude-2'), true);
});

Deno.test('limite atteinte et pas d’autre compte prêt : l’erreur d’origine est gardée', async () => {
  for (const others of [[], [{ ...claude2, ready: false, detail: 'pas connecté' }], [gemini]]) {
    const { job, updates, store } = limitedChat();
    const calls: ToolRequest[] = [];
    const runTool = fakeRunner([() => [{ kind: 'final', text: '', error: LIMIT_ERROR }]], calls);
    await processJob(job, { store, profiles: () => [claude, ...others], runTool, workspace: () => '/tmp/x' }, new AbortController().signal);
    assertEquals(calls.length, 1, 'aucune seconde tentative (Gemini n’est jamais choisi automatiquement)');
    assertEquals(updates.at(-1), { status: 'error', content: '', error: LIMIT_ERROR, usage: null });
    assertEquals(updates.some((u) => 'profile_id' in u || 'notice' in u), false);
  }
});

Deno.test('limite atteinte sur les deux comptes : une seule relance, erreur et état d’origine gardés', async () => {
  const { job, updates, store } = limitedChat();
  const calls: ToolRequest[] = [];
  const claude3 = { ...claude2, id: 'claude-3', label: 'Claude 3' };
  const runTool = fakeRunner([
    () => [{ kind: 'delta', text: 'Déb' }, { kind: 'final', text: '', error: LIMIT_ERROR, usage: { output_tokens: 1 } }],
    () => [limitEvent('five_hour', 'rejected'), { kind: 'final', text: '', error: explainClaudeError('Claude AI usage limit reached') }],
  ], calls);
  await processJob(job, { store, profiles: () => [claude, claude2, claude3], runTool, workspace: () => '/tmp/x', flushEveryMs: 0 }, new AbortController().signal);
  assertEquals(calls.map((c) => c.profile.id), ['claude-1', 'claude-2']);
  // Le message est remis au nom du premier compte, sans information de bascule.
  assertEquals(updates.find((u) => u.profile_id === 'claude-1'), { profile_id: 'claude-1', notice: null, content: 'Déb' });
  assertEquals(updates.at(-1), { status: 'error', content: 'Déb', error: LIMIT_ERROR, usage: { output_tokens: 1 } });
});

Deno.test('limite atteinte : l’autre compte plante, l’erreur d’origine est gardée', async () => {
  const { job, updates, store } = limitedChat();
  const runTool = fakeRunner([
    () => [{ kind: 'final', text: '', error: LIMIT_ERROR }],
    () => {
      throw new Error('boum');
    },
  ], []);
  await processJob(job, { store, profiles: () => [claude, claude2], runTool, workspace: () => '/tmp/x' }, new AbortController().signal);
  assertEquals(updates.at(-1)?.status, 'error');
  assertEquals(updates.at(-1)?.error, LIMIT_ERROR);
  assertEquals(updates.some((u) => u.profile_id === 'claude-1' && u.notice === null), true);
});

Deno.test('pas de bascule : autre erreur, arrêt demandé, crédit supplémentaire refusé, ou compte Gemini', async () => {
  const profiles = () => [claude, claude2, gemini];
  // Erreur sans rapport avec les limites.
  let t = limitedChat();
  let calls: ToolRequest[] = [];
  await processJob(t.job, { store: t.store, profiles, runTool: fakeRunner([() => [{ kind: 'final', text: '', error: explainClaudeError('Not logged in') }]], calls), workspace: () => '/tmp/x' }, new AbortController().signal);
  assertEquals(calls.length, 1);
  assertEquals(t.updates.at(-1)?.status, 'error');

  // Seul le crédit supplémentaire est refusé : l'abonnement n'est pas bloqué.
  t = limitedChat();
  calls = [];
  await processJob(t.job, { store: t.store, profiles, runTool: fakeRunner([() => [limitEvent('overage', 'rejected'), { kind: 'final', text: '', error: 'Claude Code a échoué sans message.' }]], calls), workspace: () => '/tmp/x' }, new AbortController().signal);
  assertEquals(calls.length, 1);

  // Arrêt demandé pendant la réponse.
  t = limitedChat();
  calls = [];
  const ctrl = new AbortController();
  await processJob(t.job, { store: t.store, profiles, runTool: fakeRunner([() => (ctrl.abort(), [{ kind: 'final', text: '', error: LIMIT_ERROR }])], calls), workspace: () => '/tmp/x' }, ctrl.signal);
  assertEquals(calls.length, 1);
  assertEquals(t.updates.at(-1)?.status, 'cancelled');

  // Réponse faite sur Gemini : jamais de bascule, même avec une erreur de limite et des comptes Claude prêts.
  const history = [msg('1', 'user', 'Bonjour', 1), msg('2', 'assistant', '', 2, { status: 'running', profile_id: 'antigravity' })];
  t = setup(history);
  calls = [];
  await processJob(t.job, { store: t.store, profiles, runTool: fakeRunner([() => [{ kind: 'final', text: '', error: LIMIT_ERROR }]], calls), workspace: () => '/tmp/x' }, new AbortController().signal);
  assertEquals(calls.length, 1);
  assertEquals(t.updates.at(-1)?.error, LIMIT_ERROR);
});

Deno.test('limites mesurées : chaque évènement « limit » est enregistré pour le compte qui répond', async () => {
  const { job, quotas, store } = limitedChat();
  const runTool = fakeRunner([() => [
    limitEvent('five_hour', 'allowed_warning', 82.5, '2026-12-09T11:00:00.000Z'),
    limitEvent('seven_day', 'allowed'),
    limitEvent('unknown', 'allowed', 10),
    { kind: 'final', text: 'Ok' },
  ]], []);
  await processJob(job, { store, profiles: () => [claude, claude2], runTool, workspace: () => '/tmp/x' }, new AbortController().signal);
  assertEquals(quotas, [
    { profile_id: 'claude-1', tool: 'claude', window: 'five_hour', label: '5 heures', status: 'allowed_warning', used_pct: 82.5, resets_at: '2026-12-09T11:00:00.000Z' },
    { profile_id: 'claude-1', tool: 'claude', window: 'seven_day', label: '7 jours', status: 'allowed', used_pct: null, resets_at: null },
  ]);
});

Deno.test('limites mesurées : une erreur d’enregistrement ne fait pas échouer la réponse', async () => {
  const { job, updates, store } = limitedChat();
  store.saveQuota = () => Promise.reject(new Error('base indisponible'));
  const runTool = fakeRunner([() => [limitEvent('five_hour', 'allowed', 5), { kind: 'final', text: 'Ok' }]], []);
  await processJob(job, { store, profiles: () => [claude], runTool, workspace: () => '/tmp/x' }, new AbortController().signal);
  assertEquals(updates.at(-1)?.status, 'done');
});

const NOTE = '[Note automatique d’IA Master sur GitHub, ce n’est pas un message d’Antoine] Dépôt : a/b. Le code est dans depot/.';

Deno.test('pilotage : la note sur le code du dépôt est jointe au message, même quand la session reprend', async () => {
  const history = [
    msg('1', 'user', 'Bonjour', 1),
    msg('2', 'assistant', 'Salut', 2),
    msg('3', 'user', 'Relis la PR', 3),
    msg('4', 'assistant', '', 4, { status: 'running', profile_id: 'claude-1', model: 'opus' }),
  ];
  const { job, store } = setup(history, { 'claude-1': 's1' }, 'high', 'pilot');
  const calls: ToolRequest[] = [];
  const asked: unknown[][] = [];
  const runTool = fakeRunner([() => [{ kind: 'final', text: 'Verdict : OK' }]], calls);
  await processJob(
    job,
    {
      store,
      profiles: () => [claude],
      runTool,
      workspace: () => '/tmp/espace-p',
      pilotCode: (chat, profile, cwd) => (asked.push([chat.kind, profile.id, cwd]), Promise.resolve(NOTE)),
    },
    new AbortController().signal,
  );
  assertEquals(asked, [['pilot', 'claude-1', '/tmp/espace-p']]);
  assertEquals(calls[0].resume, 's1');
  assertEquals(calls[0].prompt, `Relis la PR\n\n${NOTE}`);
  assertEquals(calls[0].cwd, '/tmp/espace-p');
});

Deno.test('pilotage : sans note, le message part tel quel ; une discussion libre ne demande jamais le code', async () => {
  const history = [msg('1', 'user', 'Bonjour', 1), msg('2', 'assistant', '', 2, { status: 'running', profile_id: 'claude-1' })];
  for (const [kind, note] of [['pilot', null], ['free', NOTE], [undefined, NOTE]] as const) {
    const { job, store } = setup(history, {}, null, kind);
    const calls: ToolRequest[] = [];
    let asked = 0;
    await processJob(
      job,
      {
        store,
        profiles: () => [claude],
        runTool: fakeRunner([() => [{ kind: 'final', text: 'Salut' }]], calls),
        workspace: () => '/tmp/x',
        pilotCode: () => (asked++, Promise.resolve(note)),
      },
      new AbortController().signal,
    );
    assertEquals(calls[0].prompt, 'Bonjour', String(kind));
    assertEquals(asked, kind === 'pilot' ? 1 : 0);
  }
});

Deno.test('pilotage : une panne du code du dépôt ne bloque jamais la réponse', async () => {
  const history = [msg('1', 'user', 'Bonjour', 1), msg('2', 'assistant', '', 2, { status: 'running', profile_id: 'claude-1' })];
  const { job, updates, store } = setup(history, {}, 'high', 'pilot');
  const calls: ToolRequest[] = [];
  await processJob(
    job,
    {
      store,
      profiles: () => [claude],
      runTool: fakeRunner([() => [{ kind: 'final', text: 'Salut' }]], calls),
      workspace: () => '/tmp/x',
      pilotCode: () => Promise.reject(new Error('GitHub est en panne')),
    },
    new AbortController().signal,
  );
  assertEquals(calls[0].prompt, 'Bonjour');
  assertEquals(updates.at(-1)?.status, 'done');
});

Deno.test('Master : l’état des chantiers est joint à chaque message, les blocs sont exécutés une fois la réponse enregistrée', async () => {
  const history = [msg('1', 'user', 'Lance la connexion', 1), msg('2', 'assistant', '', 2, { status: 'running', profile_id: 'claude-1' })];
  const { job, updates, store } = setup(history, {}, 'high', 'master');
  const calls: ToolRequest[] = [];
  const order: string[] = [];
  const answer = 'Je lance.\n```chantier\n{"titre": "Connexion", "prompt": "Objectif : écran de connexion."}\n```';
  const watched = { ...store, updateMessage: (id: string, patch: MessagePatch) => (order.push(`maj ${patch.status ?? 'texte'}`), store.updateMessage(id, patch)) };
  const after: string[] = [];
  await processJob(
    job,
    {
      store: watched,
      profiles: () => [claude],
      runTool: fakeRunner([() => [{ kind: 'final', text: answer }]], calls),
      workspace: () => '/tmp/x',
      pilotCode: () => Promise.resolve('[Note] code'),
      masterNote: () => Promise.resolve('[État] aucun chantier'),
      afterReply: (_chat, replied, text) => {
        order.push('actions');
        after.push(replied.id, text);
        return Promise.resolve();
      },
    },
    new AbortController().signal,
  );
  assertEquals(calls[0].prompt, 'Lance la connexion\n\n[Note] code\n\n[État] aucun chantier');
  assertEquals(calls[0].mode, 'chat');
  assertEquals(updates.at(-1)?.status, 'done');
  assertEquals(order.at(-2), 'maj done');
  assertEquals(order.at(-1), 'actions', 'les blocs sont exécutés APRÈS l’enregistrement de la réponse');
  assertEquals(after, [job.id, answer]);
});

Deno.test('Master : une erreur dans l’exécution des blocs ou dans l’état ne gâche pas la réponse ; pas d’exécution si la réponse a échoué', async () => {
  const history = [msg('1', 'user', 'Bonjour', 1), msg('2', 'assistant', '', 2, { status: 'running', profile_id: 'claude-1' })];
  const { job, updates, store } = setup(history, {}, 'high', 'master');
  const calls: ToolRequest[] = [];
  await processJob(
    job,
    {
      store,
      profiles: () => [claude],
      runTool: fakeRunner([() => [{ kind: 'final', text: 'Voilà' }]], calls),
      workspace: () => '/tmp/x',
      masterNote: () => Promise.reject(new Error('base indisponible')),
      afterReply: () => Promise.reject(new Error('boum')),
    },
    new AbortController().signal,
  );
  assertEquals(calls[0].prompt, 'Bonjour');
  assertEquals(updates.at(-1)?.status, 'done');

  let ran = 0;
  const failing = setup(history, {}, 'high', 'master');
  await processJob(
    failing.job,
    {
      store: failing.store,
      profiles: () => [claude],
      runTool: fakeRunner([() => [{ kind: 'final', text: '', error: 'boum' }]], []),
      workspace: () => '/tmp/x',
      afterReply: () => ((ran += 1), Promise.resolve()),
    },
    new AbortController().signal,
  );
  assertEquals(failing.updates.at(-1)?.status, 'error');
  assertEquals(ran, 0, 'aucune action exécutée pour une réponse en erreur');
});

Deno.test('session de travail d’un chantier : mode « worker », pas d’état du Master, pas d’exécution de blocs', async () => {
  const history = [msg('1', 'user', 'Objectif : …', 1), msg('2', 'assistant', '', 2, { status: 'running', profile_id: 'claude-1' })];
  const { job, store } = setup(history, {}, 'medium', 'worker');
  const calls: ToolRequest[] = [];
  let acted = 0;
  await processJob(
    job,
    {
      store,
      profiles: () => [claude],
      runTool: fakeRunner([() => [{ kind: 'final', text: '```chantier\n{}\n```' }]], calls),
      workspace: () => '/tmp/x/code',
      masterNote: () => Promise.resolve('[État]'),
      afterReply: () => ((acted += 1), Promise.resolve()),
    },
    new AbortController().signal,
  );
  assertEquals(calls[0].mode, 'worker');
  assertEquals(calls[0].prompt, 'Objectif : …');
  assertEquals(acted, 0);
});

Deno.test('réponse en plusieurs blocs (texte, outil, texte) : rien n’est coupé à la fin', async () => {
  const history = [msg('1', 'user', 'Où en est le projet ?', 1), msg('2', 'assistant', '', 2, { status: 'running', profile_id: 'claude-1', model: 'opus' })];
  const { job, updates, store } = setup(history);
  const runTool = fakeRunner([() => [
    { kind: 'break' },
    { kind: 'delta', text: 'Je lis le dépôt.' },
    { kind: 'break' },
    { kind: 'delta', text: 'Voici le point complet.' },
    // Claude Code ne renvoie que le dernier bloc dans « result ».
    { kind: 'final', text: 'Voici le point complet.' },
  ]], []);
  await processJob(job, { store, profiles: () => [claude], runTool, workspace: () => '/tmp/x', flushEveryMs: 0 }, new AbortController().signal);
  assertEquals(updates.at(-1)?.content, 'Je lis le dépôt.\n\nVoici le point complet.');
});

Deno.test('finalReply : texte diffusé gardé s’il contient la réponse finale, sinon la réponse finale', () => {
  assertEquals(finalReply('A\n\nB', 'B'), 'A\n\nB');
  assertEquals(finalReply('', 'B'), 'B');
  assertEquals(finalReply('A', null), 'A');
  assertEquals(finalReply('Déb', 'Réponse complète'), 'Réponse complète');
});

Deno.test('Master : effort moyen (même avec l’ancien « high » automatique), un niveau choisi à la main gagne', async () => {
  for (const [model, stored, effort] of [['opus', 'high', 'medium'], ['sonnet', 'high', 'medium'], ['opus', null, 'medium'], ['opus', 'xhigh', 'xhigh']] as const) {
    const history = [msg('1', 'user', 'Rapport', 1), msg('2', 'assistant', '', 2, { status: 'running', profile_id: 'claude-1', model })];
    const { job, store } = setup(history, {}, stored, 'master');
    const calls: ToolRequest[] = [];
    await processJob(job, { store, profiles: () => [claude], runTool: fakeRunner([() => [{ kind: 'final', text: 'ok' }]], calls), workspace: () => '/tmp/x' }, new AbortController().signal);
    assertEquals([calls[0].model, calls[0].effort], [model, effort]);
  }
});

Deno.test('Master : la session repart propre quand la dernière réponse a relu trop de jetons', async () => {
  const big = (n: number) => [
    msg('1', 'user', 'Bonjour', 1),
    msg('2', 'assistant', 'Salut', 2, { profile_id: 'claude-1', model: 'opus', usage: { input_tokens: n } }),
    msg('3', 'user', 'Et maintenant ?', 3),
    msg('4', 'assistant', '', 4, { status: 'running', profile_id: 'claude-1', model: 'opus' }),
  ];
  assertEquals(sessionTooCostly({ kind: 'master' }, big(400_000)), true);
  assertEquals(sessionTooCostly({ kind: 'master' }, big(20_000)), false);
  assertEquals(sessionTooCostly({ kind: 'free' }, big(400_000)), false);

  const { job, store } = setup(big(400_000), { 'claude-1': 's1' }, 'high', 'master');
  const calls: ToolRequest[] = [];
  await processJob(job, { store, profiles: () => [claude], runTool: fakeRunner([() => [{ kind: 'final', text: 'ok' }]], calls), workspace: () => '/tmp/x' }, new AbortController().signal);
  assertEquals(calls[0].resume, null);
  assertEquals(calls[0].systemContext, 'Projet : Site vitrine');
  assertStringIncludes(calls[0].prompt, 'Voici le début de notre discussion');
});

// --- Économie de jetons du Master ---------------------------------------------------------------------------------

const T0 = 1_700_000_000_000;
const masterReply = (id: string, at: number, usage: ChatMessage['usage'], model = 'opus') =>
  msg(id, 'assistant', 'Réponse', at, { profile_id: 'claude-1', model, usage, updated_at: new Date(T0 + at * 1000).toISOString() });

Deno.test('Master : session reprise selon la taille réelle du contexte et la fraîcheur du cache', () => {
  const chat = { kind: 'master' };
  const h = (usage: ChatMessage['usage']) => [msg('1', 'user', 'Bonjour', 1), masterReply('2', 2, usage), msg('3', 'user', 'Et ?', 3)];
  const key = 'claude-1';
  const soon = T0 + 10 * 60 * 1000;
  const later = T0 + 3 * 60 * 60 * 1000;
  // Beaucoup de tours d'outils (500 k lus en tout) mais un contexte de 40 k : on garde la session.
  assertEquals(sessionTooCostly(chat, h({ input_tokens: 500_000, context_tokens: 40_000 }), key, soon), false);
  // Contexte trop gros : on repart.
  assertEquals(sessionTooCostly(chat, h({ input_tokens: 500_000, context_tokens: 160_000 }), key, soon), true);
  // Contexte moyen : gardé si le cache est encore chaud, abandonné s'il a expiré.
  assertEquals(sessionTooCostly(chat, h({ context_tokens: 90_000 }), key, soon), false);
  assertEquals(sessionTooCostly(chat, h({ context_tokens: 90_000 }), key, later), true);
  // Petit contexte, cache froid : reprendre coûte peu.
  assertEquals(sessionTooCostly(chat, h({ context_tokens: 30_000 }), key, later), false);
  // La réponse d'un autre modèle ne compte pas pour cette session.
  assertEquals(sessionTooCostly(chat, h({ context_tokens: 160_000 }), 'claude-1:sonnet', soon), false);
});

Deno.test('Master : une session par modèle (Opus garde la clé du compte)', () => {
  assertEquals(sessionKey({ kind: 'master' }, 'claude-1', 'opus'), 'claude-1');
  assertEquals(sessionKey({ kind: 'master' }, 'claude-1', 'sonnet'), 'claude-1:sonnet');
  assertEquals(sessionKey({ kind: 'free' }, 'claude-1', 'sonnet'), 'claude-1');
  assertEquals(sessionKey({ kind: 'worker' }, 'claude-1', 'sonnet'), 'claude-1');
});

Deno.test('Master : la réaction auto en Sonnet ne reprend pas la session Opus, et Opus reçoit ce qu’il a manqué', async () => {
  // 1. Réaction automatique (Sonnet) à un rapport : pas de session Sonnet, on part de l'historique.
  const h1 = [
    msg('1', 'user', 'Lance le chantier', 1),
    masterReply('2', 2, { context_tokens: 30_000 }),
    msg('3', 'user', 'Rapport du chantier : tout est vert', 3, { kind: 'report' }),
    msg('4', 'assistant', '', 4, { status: 'running', profile_id: 'claude-1', model: 'sonnet' }),
  ];
  const a = setup(h1, { 'claude-1': 's-opus' }, 'high', 'master');
  const calls: ToolRequest[] = [];
  await processJob(a.job, { store: a.store, profiles: () => [claude], runTool: fakeRunner([() => [{ kind: 'session', id: 's-son' }, { kind: 'final', text: 'Verdict : OK' }]], calls), workspace: () => '/tmp/x' }, new AbortController().signal);
  assertEquals(calls[0].resume, null);
  assertEquals(a.saved, { 'claude-1:sonnet': 's-son' });

  // 2. Antoine écrit : Opus reprend SA session et reçoit le rapport et la réponse Sonnet qu'il n'a pas vus.
  const h2 = [
    ...h1.slice(0, 3),
    masterReply('4', 4, { context_tokens: 20_000 }, 'sonnet'),
    msg('5', 'user', 'Super, on fusionne ?', 5),
    msg('6', 'assistant', '', 6, { status: 'running', profile_id: 'claude-1', model: 'opus' }),
  ];
  const b = setup(h2, { 'claude-1': 's-opus', 'claude-1:sonnet': 's-son' }, 'high', 'master');
  const calls2: ToolRequest[] = [];
  await processJob(b.job, { store: b.store, profiles: () => [claude], runTool: fakeRunner([() => [{ kind: 'final', text: 'Oui' }]], calls2), workspace: () => '/tmp/x' }, new AbortController().signal);
  assertEquals(calls2[0].resume, 's-opus');
  assertStringIncludes(calls2[0].prompt, 'Rapport du chantier : tout est vert');
  assertStringIncludes(calls2[0].prompt, 'IA : Réponse');
  assertStringIncludes(calls2[0].prompt, 'Nouveau message :\nSuper, on fusionne ?');
  assertEquals(calls2[0].prompt.includes('Lance le chantier'), false);
});

Deno.test('Master : la taille du contexte du dernier appel est enregistrée avec la réponse', async () => {
  const history = [msg('1', 'user', 'Bonjour', 1), msg('2', 'assistant', '', 2, { status: 'running', profile_id: 'claude-1', model: 'opus' })];
  const { job, updates, store } = setup(history, {}, 'high', 'master');
  const calls: ToolRequest[] = [];
  const events: ToolEvent[] = [
    { kind: 'context', tokens: 20_000 },
    { kind: 'context', tokens: 26_000 },
    { kind: 'final', text: 'ok', usage: { input_tokens: 46_000, turns: 2 } },
  ];
  await processJob(job, { store, profiles: () => [claude], runTool: fakeRunner([() => events], calls), workspace: () => '/tmp/x' }, new AbortController().signal);
  assertEquals(updates.at(-1)?.usage, { input_tokens: 46_000, turns: 2, context_tokens: 26_000 });
});

Deno.test('Master : une note automatique inchangée n’est pas renvoyée dans la même session', async () => {
  const noteMemory = new Map<string, { session: string; note: string }>();
  const run = async (id: number, note: string) => {
    const history = [msg('1', 'user', 'Bonjour', 1), msg(String(id), 'assistant', '', id, { status: 'running', profile_id: 'claude-1', model: 'opus' })];
    const { job, store } = setup(history, id > 2 ? { 'claude-1': 's1' } : {}, 'high', 'master');
    const calls: ToolRequest[] = [];
    await processJob(
      job,
      {
        store,
        profiles: () => [claude],
        runTool: fakeRunner([() => [{ kind: 'session', id: 's1' }, { kind: 'final', text: 'ok' }]], calls),
        workspace: () => '/tmp/x',
        masterNote: () => Promise.resolve(note),
        noteMemory,
      },
      new AbortController().signal,
    );
    return calls[0].prompt;
  };
  assertStringIncludes(await run(2, 'Chantiers : aucun (dernier push il y a 3 min)'), 'Chantiers : aucun');
  // Même note, seule la durée a bougé : remplacée par une ligne courte.
  const second = await run(3, 'Chantiers : aucun (dernier push il y a 9 min)');
  assertStringIncludes(second, NOTE_UNCHANGED);
  assertEquals(second.includes('Chantiers : aucun'), false);
  // La note change : elle repart en entier.
  assertStringIncludes(await run(4, 'Chantiers : 1 en cours'), 'Chantiers : 1 en cours');
  assertEquals(normalizeNote('push il y a 2 h, à l’instant'), 'push …, …');
});

Deno.test('buildPrompt : session reprise sans message manqué = message seul', () => {
  const h = [msg('1', 'user', 'A', 1), masterReply('2', 2, null), msg('3', 'user', 'B', 3)];
  assertEquals(buildPrompt(h, true, 1), 'B');
});

Deno.test('texte qui s’arrête pendant que l’IA travaille : la fin de la phrase s’affiche sans attendre la suite', async () => {
  const history = [msg('1', 'user', 'Ajoute un bouton', 1), msg('2', 'assistant', '', 2, { status: 'running', profile_id: 'claude-1', model: 'opus' })];
  const { job, updates, store } = setup(history);
  let seenWhileWorking = '';
  const runTool = async (req: ToolRequest) => {
    req.onEvent({ kind: 'delta', text: 'Je vérifie qu' });
    req.onEvent({ kind: 'delta', text: 'e le code.' });
    // L'IA lit des fichiers : plus aucun texte pendant un moment.
    await new Promise((r) => setTimeout(r, 200));
    seenWhileWorking = updates.filter((u) => u.content !== undefined).at(-1)?.content ?? '';
    req.onEvent({ kind: 'break' });
    req.onEvent({ kind: 'delta', text: 'C’est fait.' });
    req.onEvent({ kind: 'final', text: 'C’est fait.' });
    return {};
  };
  await processJob(job, { store, profiles: () => [claude], runTool, workspace: () => '/tmp/x', flushEveryMs: 50 }, new AbortController().signal);
  assertEquals(seenWhileWorking, 'Je vérifie que le code.');
  assertEquals(updates.at(-1)?.status, 'done');
  assertEquals(updates.at(-1)?.content, 'Je vérifie que le code.\n\nC’est fait.');
});

// --- Chantier repris à froid, anciens rapports allégés, résumés automatiques ----------------------------------------

const workerHistory = (context: number, extra: ChatMessage[] = []) => [
  msg('1', 'user', 'MISSION : ajoute l’écran. Critères de fin : tests verts.', 1),
  masterReply('2', 2, { context_tokens: context }, 'sonnet'),
  ...extra,
  msg('9', 'user', 'CORRECTION : le test X échoue.', 9),
  msg('10', 'assistant', '', 10, { status: 'running', profile_id: 'claude-1', model: 'sonnet' }),
];

Deno.test('chantier : reparti sans session seulement si le cache est froid et le contexte gros', () => {
  const chat = { kind: 'worker' };
  const soon = T0 + 10 * 60 * 1000;
  const later = T0 + 3 * 60 * 60 * 1000;
  const cases: [number, number, boolean][] = [[40_000, soon, false], [200_000, soon, false], [40_000, later, false], [90_000, later, true]];
  for (const [context, when, expected] of cases) {
    assertEquals(sessionTooCostly(chat, workerHistory(context), 'claude-1', when), expected, `${context} ${when}`);
  }
  assertEquals(sessionTooCostly({ kind: 'free' }, workerHistory(200_000), 'claude-1', later), false);
  // Pause programmée (sans mesure) : la dernière mesure connue compte, la fraîcheur est celle de la pause.
  const paused = workerHistory(90_000, [masterReply('3', 3, null, 'sonnet')]);
  assertEquals(sessionTooCostly(chat, paused, 'claude-1', later), true);
  assertEquals(sessionTooCostly(chat, paused, 'claude-1', soon), false);
});

Deno.test('chantier repris à froid ou à chaud : session, mission, dernier rapport et correction', async () => {
  const run = async (context: number, when: number) => {
    const { job, store } = setup(workerHistory(context), { 'claude-1': 's1' }, 'medium', 'worker');
    const calls: ToolRequest[] = [];
    const runTool = fakeRunner([() => [{ kind: 'final', text: 'ok' }]], calls);
    await processJob(job, { store, profiles: () => [claude], runTool, workspace: () => '/tmp/x', now: () => when }, new AbortController().signal);
    return calls[0];
  };
  const cold = await run(90_000, T0 + 3 * 60 * 60 * 1000);
  assertEquals(cold.resume, null);
  assertEquals(cold.systemContext, 'Projet : Site vitrine');
  for (const part of ['MISSION', 'IA : Réponse', 'CORRECTION']) assertStringIncludes(cold.prompt, part);
  const warm = await run(90_000, T0 + 10 * 60 * 1000);
  assertEquals(warm.resume, 's1');
  assertEquals(warm.prompt, 'CORRECTION : le test X échoue.');
});

Deno.test('buildPrompt chantier : mission, consigne et rapport gardés malgré la limite de l’historique', () => {
  const history = [
    msg('1', 'user', `MISSION ${'m'.repeat(20_000)} FIN-MISSION`, 1),
    msg('2', 'assistant', 'x'.repeat(30_000), 2),
    msg('3', 'user', 'CONSIGNE précédente', 3),
    msg('4', 'assistant', `${'t'.repeat(70_000)} DERNIER-RAPPORT`, 4),
    msg('5', 'assistant', 'Reprise programmée', 5, { notice: 'Reprise programmée' }),
    msg('6', 'user', 'CORRECTION demandée', 6),
  ];
  const p = buildPrompt(history, false, undefined, true);
  for (const part of ['MISSION', 'FIN-MISSION', 'CONSIGNE précédente', 'DERNIER-RAPPORT', 'CORRECTION demandée']) {
    assertStringIncludes(p, part);
  }
  assertEquals(p.length < 65_000, true);
  assertEquals(p.indexOf('MISSION') < p.indexOf('CONSIGNE') && p.indexOf('CONSIGNE') < p.indexOf('DERNIER-RAPPORT'), true);
});

Deno.test('buildPrompt : un rapport déjà traité part sans son diff, un rapport non traité reste entier', () => {
  const report = '[Rapport automatique] Rapport A\nPR : #3\nDiff (tronqué si trop long) :\n````diff\n+LIGNE-DU-DIFF\n````';
  const pending = report.replace('Rapport A', 'Rapport B');
  const history = [
    msg('1', 'user', report, 1, { kind: 'report' }),
    msg('2', 'assistant', 'Verdict : OK', 2),
    msg('3', 'user', pending, 3, { kind: 'report' }),
    msg('4', 'user', 'Alors ?', 4),
  ];
  // Historique complet, puis messages manqués par une session reprise.
  for (const p of [buildPrompt(history, false), buildPrompt([msg('0', 'assistant', 'Avant', 0), ...history], true, 0)]) {
    assertStringIncludes(p, '(diff retiré : déjà relu)');
    assertStringIncludes(p, pending);
    assertEquals(p.split('LIGNE-DU-DIFF').length - 1, 1);
  }
  // Une réponse en échec ne compte pas comme un traitement ; les messages d'Antoine restent tels quels.
  const failed = [history[0], msg('2', 'assistant', 'Aïe', 2, { status: 'error' }), history[3]];
  assertStringIncludes(buildPrompt(failed, false), 'LIGNE-DU-DIFF');
  // Ni une reprise programmée : le rapport n'a pas encore été relu.
  const paused = [history[0], msg('2', 'assistant', 'Début\n\nReprise à 14 h', 2, { notice: 'Reprise à 14 h' }), history[3]];
  assertStringIncludes(buildPrompt(paused, false), 'LIGNE-DU-DIFF');
  assertStringIncludes(buildPrompt([msg('1', 'user', report, 1),history[1], history[3]], false), 'LIGNE-DU-DIFF');
  assertEquals(history[0].content, report);
});

Deno.test('résumés automatiques : comptés dans usage, sans rien ajouter au texte', async () => {
  const history = [msg('1', 'user', 'Bonjour', 1), msg('2', 'assistant', '', 2, { status: 'running', profile_id: 'claude-1', model: 'sonnet' })];
  const { job, updates, store } = setup(history);
  const events: ToolEvent[] = [
    { kind: 'delta', text: 'Sa' },
    { kind: 'compaction' },
    { kind: 'delta', text: 'lut' },
    { kind: 'compaction' },
    { kind: 'final', text: 'Salut', usage: { output_tokens: 2 } },
  ];
  await processJob(job, { store, profiles: () => [claude], runTool: fakeRunner([() => events], []), workspace: () => '/tmp/x' }, new AbortController().signal);
  assertEquals(updates.at(-1)?.content, 'Salut');
  assertEquals(updates.at(-1)?.usage, { output_tokens: 2, compactions: 2 });
});

Deno.test('pas d’envoi différé après la fin de la réponse', async () => {
  const history = [msg('1', 'user', 'Bonjour', 1), msg('2', 'assistant', '', 2, { status: 'running', profile_id: 'claude-1', model: 'sonnet' })];
  const { job, updates, store } = setup(history);
  const runTool = fakeRunner([() => [
    { kind: 'delta', text: 'Sal' },
    { kind: 'delta', text: 'ut' },
    { kind: 'final', text: 'Salut' },
  ]], []);
  await processJob(job, { store, profiles: () => [claude], runTool, workspace: () => '/tmp/x', flushEveryMs: 10_000 }, new AbortController().signal);
  const count = updates.length;
  await new Promise((r) => setTimeout(r, 50));
  assertEquals(updates.length, count);
  assertEquals(updates.at(-1)?.status, 'done');
});
