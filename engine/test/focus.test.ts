// Mode focus : un seul compte Claude jusqu'à 100 % de sa semaine (sans réseau, base en mémoire).
import type { ChatMessage, ClaudeFocus, EngineProfile, QuotaReading } from '@ia-master/core';
import { assertEquals } from 'jsr:@std/assert@1';

import { createFocusSource } from '../src/focus.ts';
import { type ChatInfo, type JobStore, type MessagePatch, type NewResume, processJob, type ToolRequest, type ToolRunner } from '../src/job.ts';

const claude1: EngineProfile = { id: 'claude-1', tool: 'claude', label: 'Claude (compte 1)', ready: true, models: [] };
const claude2: EngineProfile = { id: 'claude-2', tool: 'claude', label: 'Claude (compte 2)', ready: true, models: [] };

const NOW = Date.parse('2026-12-09T10:00:00Z');
const reading = (profile_id: string, used_pct: number | null, resetsInMin: number, window = 'five_hour'): QuotaReading => ({
  id: 'q',
  owner_id: 'u',
  engine_id: 'e',
  profile_id,
  tool: 'claude',
  window,
  label: window,
  status: null,
  used_pct,
  resets_at: new Date(NOW + resetsInMin * 60_000).toISOString(),
  source: 'officiel',
  measured_at: new Date(NOW).toISOString(),
});

function msg(id: string, role: 'user' | 'assistant', content: string, at: number, extra: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id, owner_id: 'u', chat_id: 'c', role, content, status: 'done', engine_id: null, profile_id: null, model: null, error: null, usage: null,
    attachments: [], notice: null, kind: 'text', chantier_id: null, actions: [],
    created_at: new Date(1_700_000_000_000 + at * 1000).toISOString(), updated_at: '', ...extra,
  };
}

/** Une demande en cours sur Claude 1, avec le focus donné. */
function setup(readings: QuotaReading[], focus: ClaudeFocus | null) {
  const history = [
    msg('1', 'user', 'Bonjour', 1),
    msg('2', 'assistant', 'Salut', 2, { profile_id: 'claude-1' }),
    msg('3', 'user', 'Résume le projet', 3),
    msg('4', 'assistant', '', 4, { status: 'running', profile_id: 'claude-1', model: 'opus' }),
  ];
  const updates: MessagePatch[] = [];
  const chat: ChatInfo = { id: 'c', project_id: 'p', system_context: '', sessions: { 'claude-1': 's1' }, effort: 'high', kind: 'free' };
  const store: JobStore = {
    loadChat: () => Promise.resolve(chat),
    loadHistory: () => Promise.resolve(history),
    updateMessage: (_id, patch) => (updates.push(patch), Promise.resolve()),
    saveSession: () => Promise.resolve(),
    saveQuota: () => Promise.resolve(),
    downloadAttachment: () => Promise.reject(new Error('aucune pièce jointe')),
  };
  const scheduled: NewResume[] = [];
  const ended: number[] = [];
  const deps = {
    store,
    profiles: () => [claude1, claude2],
    workspace: () => '/tmp/x',
    now: () => NOW,
    flushEveryMs: 0,
    quotas: () => Promise.resolve(readings),
    refreshQuotas: () => Promise.resolve(),
    scheduleResume: (r: NewResume) => (scheduled.push(r), Promise.resolve(true)),
    focus: () => Promise.resolve(focus),
    endFocus: () => (ended.push(1), Promise.resolve()),
  };
  const calls: ToolRequest[] = [];
  const runTool: ToolRunner = (req) => (calls.push(req), req.onEvent({ kind: 'final', text: 'Voilà' }), Promise.resolve({}));
  return { job: history[3], updates, scheduled, ended, calls, deps: { ...deps, runTool } };
}

const run = (t: ReturnType<typeof setup>) => processJob(t.job, t.deps, new AbortController().signal);

Deno.test('focus : le travail demandé sur un autre compte part sur le compte du focus', async () => {
  const t = setup([reading('claude-1', 40, 180), reading('claude-2', 30, 180)], { profileId: 'claude-2', until: null });
  assertEquals(await run(t), 'done');
  assertEquals(t.calls.map((c) => c.profile.id), ['claude-2']);
  assertEquals(t.updates[0], { profile_id: 'claude-2', notice: 'Mode focus : je continue sur Claude 2' });
});

Deno.test('focus : fenêtre de 5 h pleine sur le compte du focus → reprise programmée sur lui, pas de bascule', async () => {
  const t = setup([reading('claude-1', 95, 20), reading('claude-2', 20, 180)], { profileId: 'claude-1', until: null });
  assertEquals(await run(t), 'scheduled');
  assertEquals(t.calls.length, 0);
  assertEquals(t.scheduled.length, 1);
  assertEquals(t.scheduled[0].profile_id, 'claude-1');
  assertEquals(t.scheduled[0].prevue_a, new Date(NOW + 21 * 60_000).toISOString());
  const notice = 'Mode focus : Claude 1 a rempli sa fenêtre de 5 h, reprise programmée à 11 h 21 sur Claude 1';
  assertEquals(t.updates.at(-1), { status: 'done', content: notice, notice, error: null, usage: null });
});

Deno.test('focus : semaine pleine → le focus est terminé, le comportement normal reprend et la base est remise à zéro', async () => {
  const t = setup([reading('claude-1', 100, 3 * 24 * 60, 'seven_day'), reading('claude-1', 10, 180), reading('claude-2', 20, 180)], {
    profileId: 'claude-1',
    until: null,
  });
  assertEquals(await run(t), 'done');
  assertEquals(t.calls.map((c) => c.profile.id), ['claude-2']);
  assertEquals(t.updates[0], {
    profile_id: 'claude-2',
    notice: 'Mode focus terminé : Claude 1 a utilisé 100 % de sa semaine, je continue sur Claude 2',
  });
  assertEquals(t.ended.length >= 1, true);
});

Deno.test('focus : sans focus, le comportement ne change pas', async () => {
  const t = setup([reading('claude-1', 92, 180), reading('claude-2', 20, 180)], null);
  assertEquals(await run(t), 'done');
  assertEquals(t.calls.map((c) => c.profile.id), ['claude-2']);
  assertEquals(t.updates[0], { profile_id: 'claude-2', notice: 'Claude 1 presque au bout (92 % sur 5 h) : je continue sur Claude 2' });
  assertEquals(t.ended, []);
});

Deno.test('focus : lecture gardée 30 s, erreur de lecture = pas de focus, fin = colonnes remises à null', async () => {
  let at = 0;
  let reads = 0;
  let fail = false;
  const cleared: string[] = [];
  const source = createFocusSource({
    read: () => {
      reads++;
      if (fail) return Promise.reject(new Error('base en panne'));
      return Promise.resolve({ owner_id: 'u', focus_profile_id: 'claude-1', focus_until: null });
    },
    clear: (id) => (cleared.push(id), Promise.resolve()),
    now: () => at,
  });
  assertEquals(await source.get(), { profileId: 'claude-1', until: null });
  at = 29_000;
  await source.get();
  assertEquals(reads, 1);
  at = 31_000;
  fail = true;
  assertEquals(await source.get(), null);
  assertEquals(reads, 2);
  fail = false;
  assertEquals(await source.get(), { profileId: 'claude-1', until: null });
  await source.end();
  assertEquals(cleared, ['u']);
  assertEquals(await source.get(), null);
});
