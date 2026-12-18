// Le Master suit le choix de l'utilisateur : n'importe quelle IA prête, blocs d'action lus dans le texte, plus de silence.
import {
  type AiChoice,
  type ChatMessage,
  type EngineProfile,
  NO_MASTER_AI_MESSAGE,
  parseMasterBlocks,
} from '@ia-master/core';
import { assert, assertEquals, assertStringIncludes } from 'jsr:@std/assert@1';

import { createChantierManager } from '../src/chantiers.ts';
import { MASTER_NO_CODE_ACCESS_NOTE, preparePilotCode } from '../src/depot.ts';
import { createGit } from '../src/git.ts';
import { apiHistory, type ChatInfo, type JobStore, type MessagePatch, processJob, type ToolRequest } from '../src/job.ts';
import { memoryStore } from './fake-store.ts';

const claude: EngineProfile = {
  id: 'claude-1',
  tool: 'claude',
  label: 'Claude 1',
  ready: true,
  models: [{ id: 'opus', label: 'Claude Opus' }, { id: 'sonnet', label: 'Claude Sonnet' }],
};
const groq: EngineProfile = { id: 'groq', tool: 'groq', label: 'Groq', ready: true, models: [{ id: 'openai/gpt-oss-120b', label: 'GPT-OSS 120B' }] };
const gemini: EngineProfile = { id: 'antigravity', tool: 'antigravity', label: 'Gemini', ready: true, models: [{ id: '', label: 'Modèle par défaut' }] };

function msg(id: string, role: 'user' | 'assistant', content: string, at: number, extra: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id, owner_id: 'u', chat_id: 'c', role, content, status: 'done', engine_id: null, profile_id: null, model: null, error: null, usage: null,
    attachments: [], notice: null, kind: 'text', chantier_id: null, actions: [],
    created_at: new Date(1_700_000_000_000 + at * 1000).toISOString(), updated_at: '', ...extra,
  };
}

const CONTEXT = 'Tu es le Master du projet « Recettes ».';
const REPLY =
  'Je lance le travail.\n\n```note\n{"texte": "Brancher les notifications."}\n```\n\n```chantier\n' +
  '{"titre": "Écran de connexion", "prompt": "Objectif : une page de connexion. Contexte : projet Recettes. Critères de fin : la page s’affiche. Vérifications : npm test."}\n```\n';

function masterJob(profile: EngineProfile, model: string, kind = 'master') {
  const history = [
    msg('1', 'user', 'Je veux une page de connexion.', 1),
    msg('2', 'assistant', 'D’accord, quel style ?', 2, { profile_id: profile.id, model }),
    msg('3', 'user', 'Simple, en bleu.', 3),
    msg('4', 'assistant', '', 4, { status: 'running', profile_id: profile.id, model }),
  ];
  const updates: MessagePatch[] = [];
  const chat: ChatInfo = { id: 'c', project_id: 'p', system_context: CONTEXT, sessions: {}, effort: 'high', kind };
  const store: JobStore = {
    loadChat: () => Promise.resolve(chat),
    loadHistory: () => Promise.resolve(history),
    updateMessage: (_id, patch) => (updates.push(patch), Promise.resolve()),
    saveSession: () => Promise.resolve(),
    saveQuota: () => Promise.resolve(),
    downloadAttachment: () => Promise.resolve(new Uint8Array()),
  };
  return { job: history[3], updates, store };
}

Deno.test('Master sur Groq : accepté, historique et contexte transmis, aucun niveau de réflexion, blocs d’action lus dans le texte', async () => {
  const { job, updates, store } = masterJob(groq, 'openai/gpt-oss-120b');
  const calls: ToolRequest[] = [];
  const acted: string[] = [];
  const outcome = await processJob(
    job,
    {
      store,
      profiles: () => [groq],
      runTool: (req) => {
        calls.push(req);
        req.onEvent({ kind: 'delta', text: REPLY });
        req.onEvent({ kind: 'final', text: REPLY });
        return Promise.resolve({});
      },
      workspace: () => '/tmp/x',
      flushEveryMs: 0,
      masterNote: () => Promise.resolve('[État automatique] Chantiers ouverts (0)'),
      pilotCode: (_chat, profile) => Promise.resolve(profile.tool === 'claude' || profile.tool === 'antigravity' ? null : MASTER_NO_CODE_ACCESS_NOTE),
      // Comme le moteur : les blocs sont lus dans le texte de la réponse, quelle que soit l'IA.
      afterReply: (_chat, _job, text) => {
        for (const b of parseMasterBlocks(text)) if (b.ok) acted.push(b.block.kind);
        return Promise.resolve();
      },
    },
    new AbortController().signal,
  );
  assertEquals(outcome, 'done');
  assertEquals(updates.at(-1)?.status, 'done');
  assertEquals(acted, ['note', 'chantier']);
  const req = calls[0];
  assertEquals(req.effort, null, 'le niveau de réflexion ne part qu’à Claude');
  assertEquals(req.systemContext, CONTEXT, 'le contexte du Master arrive à chaque message (API sans session)');
  assertEquals(req.resume, null);
  assertEquals(req.history?.map((m) => m.content), ['Je veux une page de connexion.', 'D’accord, quel style ?']);
  assertStringIncludes(req.prompt, 'Simple, en bleu.');
  assertStringIncludes(req.prompt, '[État automatique] Chantiers ouverts (0)');
  assertStringIncludes(req.prompt, 'Tu ne peux PAS lire le code du projet');
});

Deno.test('Master sur Claude : le niveau de réflexion suit le modèle (Opus élevé, Sonnet moyen), comme avant', async () => {
  for (const [model, effort] of [['opus', 'high'], ['sonnet', 'medium']] as const) {
    const { job, store } = masterJob(claude, model);
    const calls: ToolRequest[] = [];
    await processJob(
      job,
      { store, profiles: () => [claude], runTool: (req) => (calls.push(req), req.onEvent({ kind: 'final', text: 'ok' }), Promise.resolve({})), workspace: () => '/tmp/x' },
      new AbortController().signal,
    );
    assertEquals(calls[0].effort, effort);
  }
});

Deno.test('Master sur Gemini : accepté aussi, sans niveau de réflexion', async () => {
  const { job, store } = masterJob(gemini, '');
  const calls: ToolRequest[] = [];
  const outcome = await processJob(
    job,
    { store, profiles: () => [gemini], runTool: (req) => (calls.push(req), req.onEvent({ kind: 'final', text: 'ok' }), Promise.resolve({})), workspace: () => '/tmp/x' },
    new AbortController().signal,
  );
  assertEquals(outcome, 'done');
  assertEquals(calls[0].effort, null);
});

Deno.test('Master sur Gemini : la note du dossier depot/ en lecture seule est jointe au message (options du serveur définies)', async () => {
  Deno.env.set('IA_MASTER_AGY_READONLY_ARGS', '--option-de-test');
  try {
    await masterGeminiReadsCode();
  } finally {
    Deno.env.delete('IA_MASTER_AGY_READONLY_ARGS');
  }
});

async function masterGeminiReadsCode() {
  const { job, store } = masterJob(gemini, '');
  const calls: ToolRequest[] = [];
  const outcome = await processJob(
    job,
    {
      store,
      profiles: () => [gemini],
      runTool: (req) => (calls.push(req), req.onEvent({ kind: 'final', text: 'ok' }), Promise.resolve({})),
      workspace: () => '/tmp/x',
      pilotCode: (chat, profile, cwd) =>
        preparePilotCode({
          chat,
          profile,
          cwd,
          github: (body) => Promise.resolve(body.action === 'activity' ? { ok: true, data: {} } : { ok: true, data: { url: 'https://x/a.tgz', branch: 'main' } }),
          loadRepoUrl: () => Promise.resolve('https://github.com/a/b'),
          log: () => {},
          sync: () => Promise.resolve({ ok: true, syncedAt: Date.now(), reused: true }),
        }),
    },
    new AbortController().signal,
  );
  assertEquals(outcome, 'done');
  const sent = `${calls[0].systemContext ?? ''}\n${calls[0].prompt}`;
  assertStringIncludes(sent, 'dossier depot/');
  assertStringIncludes(sent, 'n’invente jamais son contenu');
  assertEquals(sent.includes('Tu ne peux PAS lire'), false);
}

Deno.test('chantiers et ancien pilotage : toujours refusés aux IA gratuites', async () => {
  for (const kind of ['worker', 'pilot']) {
    const { job, updates, store } = masterJob(groq, 'openai/gpt-oss-120b', kind);
    let started = false;
    const outcome = await processJob(
      job,
      { store, profiles: () => [groq], runTool: () => ((started = true), Promise.resolve({})), workspace: () => '/tmp/x' },
      new AbortController().signal,
    );
    assertEquals(outcome, 'error');
    assertEquals(started, false);
    assertEquals(updates.at(-1)?.status, 'error');
  }
});

Deno.test('historique des API gratuites : un vieux rapport traité est allégé, la discussion reste', () => {
  const history = [
    msg('1', 'user', 'Je veux une page de connexion.', 1),
    msg('2', 'assistant', 'D’accord.', 2),
    msg('3', 'user', `Rapport du chantier\n${'diff '.repeat(20_000)}`, 3, { kind: 'report' }),
    msg('4', 'assistant', 'Verdict : OK.', 4),
    msg('5', 'user', 'Merci', 5),
  ];
  const sent = apiHistory(history);
  assertEquals(sent.length, 4);
  assert(sent.reduce((n, m) => n + m.content.length, 0) < 20_000, 'le rapport traité ne pèse plus sur la discussion');
});

// --- Réactions automatiques et silence ---------------------------------------------------------------------------

function manager(profiles: EngineProfile[], choice: Partial<AiChoice> | null) {
  const mem = memoryStore();
  mem.addProject({ id: 'p1' });
  const masterId = mem.addMaster('p1');
  const notices: [string, string][] = [];
  const store = {
    ...mem.store,
    aiChoice: () => Promise.resolve(choice as AiChoice | null),
    setNotice: (id: string, notice: string) => (notices.push([id, notice]), Promise.resolve()),
  };
  const root = Deno.makeTempDirSync({ prefix: 'ia-master-choix-' });
  const logs: string[] = [];
  const m = createChantierManager({
    store,
    jobStore: mem.store,
    engineId: 'engine-1',
    engineKind: 'server',
    profiles: () => profiles,
    runTool: () => Promise.resolve({}),
    github: () => Promise.resolve({ ok: false, code: 'x', message: 'x' }),
    git: createGit(root),
    remoteUrl: () => root,
    chantierDir: (id) => `${root}/${id}`,
    log: (l) => logs.push(l),
  });
  const report = () => mem.store.addMessage(masterId, { role: 'user', kind: 'report', content: 'Rapport du chantier' });
  return { mem, masterId, m, report, notices, logs, clean: () => Deno.removeSync(root, { recursive: true }) };
}

const row = (o: Partial<AiChoice>): Partial<AiChoice> => ({ master_tool: null, master_profile_id: null, master_model: null, ...o });

Deno.test('réaction automatique sans choix : Claude Sonnet, comme avant', async () => {
  const t = manager([claude, groq], null);
  try {
    await t.report();
    assert(await t.m.requestReply('p1'));
    const reply = t.mem.messagesOf(t.masterId).at(-1)!;
    assertEquals([reply.status, reply.profile_id, reply.model], ['pending', 'claude-1', 'sonnet']);
  } finally {
    t.clean();
  }
});

Deno.test('réaction automatique : choix Claude Opus → Sonnet ; Claude Sonnet → Sonnet ; Groq → la même IA', async () => {
  const cases: [Partial<AiChoice>, string, string][] = [
    [row({ master_tool: 'claude', master_profile_id: 'claude-1', master_model: 'opus' }), 'claude-1', 'sonnet'],
    [row({ master_tool: 'claude', master_profile_id: 'claude-1', master_model: 'sonnet' }), 'claude-1', 'sonnet'],
    [row({ master_tool: 'groq', master_profile_id: 'groq', master_model: 'openai/gpt-oss-120b' }), 'groq', 'openai/gpt-oss-120b'],
  ];
  for (const [choice, profileId, model] of cases) {
    const t = manager([claude, groq], choice);
    try {
      await t.report();
      assert(await t.m.requestReply('p1'));
      const reply = t.mem.messagesOf(t.masterId).at(-1)!;
      assertEquals([reply.profile_id, reply.model], [profileId, model]);
      assertEquals(t.notices, []);
    } finally {
      t.clean();
    }
  }
});

Deno.test('IA choisie pas prête : le Master répond avec la meilleure IA prête et le dit', async () => {
  const t = manager([claude], row({ master_tool: 'groq', master_profile_id: 'groq', master_model: 'openai/gpt-oss-120b' }));
  try {
    await t.report();
    const id = await t.m.requestReply('p1');
    assert(id);
    assertEquals(t.mem.messagesOf(t.masterId).at(-1)!.profile_id, 'claude-1');
    assertEquals(t.notices, [[id, 'Ton IA choisie n’est pas prête : réponse faite avec Claude 1 · Opus.']]);
  } finally {
    t.clean();
  }
});

Deno.test('ami sans Claude : le Master répond avec Groq, même sans choix enregistré', async () => {
  const t = manager([groq], null);
  try {
    await t.report();
    assert(await t.m.requestReply('p1'));
    const reply = t.mem.messagesOf(t.masterId).at(-1)!;
    assertEquals([reply.status, reply.profile_id, reply.model], ['pending', 'groq', 'openai/gpt-oss-120b']);
  } finally {
    t.clean();
  }
});

Deno.test('aucune IA prête : message d’erreur clair dans la conversation, une seule fois', async () => {
  const t = manager([{ ...claude, ready: false }], null);
  try {
    await t.report();
    assertEquals(await t.m.requestReply('p1'), null);
    await t.report();
    assertEquals(await t.m.requestReply('p1'), null);
    const errors = t.mem.messagesOf(t.masterId).filter((m) => m.role === 'assistant');
    assertEquals(errors.length, 1, 'pas de boucle de messages');
    assertEquals([errors[0].status, errors[0].error], ['error', NO_MASTER_AI_MESSAGE]);
    assertStringIncludes(errors[0].error!, 'Réglages');
  } finally {
    t.clean();
  }
});

// --- Dossier du code ----------------------------------------------------------------------------------------------

Deno.test('Groq et OpenRouter en Master : pas de dossier du code, une phrase le leur dit', async () => {
  for (const profile of [groq, { ...groq, id: 'openrouter', tool: 'openrouter' as const }]) {
    const chat: ChatInfo = { id: 'c', project_id: 'p', system_context: '', sessions: {}, kind: 'master' };
    const note = await preparePilotCode({
      chat,
      profile,
      cwd: '/tmp/x',
      github: () => Promise.reject(new Error('GitHub ne doit pas être appelé')),
      loadRepoUrl: () => Promise.resolve('https://github.com/a/b'),
      log: () => {},
    });
    assertEquals(note, MASTER_NO_CODE_ACCESS_NOTE);
    assertStringIncludes(note!, 'prompts de chantier complets');
  }
});
