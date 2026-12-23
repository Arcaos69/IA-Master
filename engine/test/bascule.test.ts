// Bascule entre comptes Claude AVANT la limite, reprise programmée, chantier mis en pause (sans réseau, base en mémoire).
import { chantierBranch, CLAUDE_SWITCH_SETTINGS, type ChatMessage, type ClaudeFocus, type EngineProfile, type QuotaReading, type ScheduledResume } from '@ia-master/core';
import { assert, assertEquals, assertRejects, assertStringIncludes } from 'jsr:@std/assert@1';

import { createChantierManager } from '../src/chantiers.ts';
import { createClaudeUsage } from '../src/claude-usage.ts';
import type { GithubCall } from '../src/depot.ts';
import { createGit } from '../src/git.ts';
import { type ChatInfo, type JobStore, type MessagePatch, type NewResume, processJob, type ToolRequest, type ToolRunner } from '../src/job.ts';
import type { ToolEvent } from '../src/events.ts';
import { createRelaunch, RESUME_MESSAGE, type ResumeStore, resumeTick, supabaseResumeStore } from '../src/resumes.ts';
import { memoryStore } from './fake-store.ts';
import { makeRemote, waitFor } from './helpers.ts';

const claude1: EngineProfile = { id: 'claude-1', tool: 'claude', label: 'Claude (compte 1)', ready: true, models: [] };
const claude2: EngineProfile = { id: 'claude-2', tool: 'claude', label: 'Claude (compte 2)', ready: true, models: [] };
const gemini: EngineProfile = { id: 'antigravity', tool: 'antigravity', label: 'Gemini', ready: true, models: [] };

const NOW = Date.parse('2026-12-09T10:00:00Z');
const reading = (profile_id: string, used_pct: number | null, resetsInMin: number, base = NOW, window = 'five_hour'): QuotaReading => ({
  id: 'q',
  owner_id: 'u',
  engine_id: 'e',
  profile_id,
  tool: 'claude',
  window,
  label: '5 heures',
  status: null,
  used_pct,
  resets_at: new Date(base + resetsInMin * 60_000).toISOString(),
  source: 'officiel',
  measured_at: new Date(base).toISOString(),
});

function msg(id: string, role: 'user' | 'assistant', content: string, at: number, extra: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id, owner_id: 'u', chat_id: 'c', role, content, status: 'done', engine_id: null, profile_id: null, model: null, error: null, usage: null,
    attachments: [], notice: null, kind: 'text', chantier_id: null, actions: [],
    created_at: new Date(1_700_000_000_000 + at * 1000).toISOString(), updated_at: '', ...extra,
  };
}

/** Une discussion avec un échange passé et une demande en cours sur Claude 1. */
function chatSetup(readings: QuotaReading[]) {
  const history = [
    msg('1', 'user', 'Bonjour', 1),
    msg('2', 'assistant', 'Salut', 2, { profile_id: 'claude-1' }),
    msg('3', 'user', 'Résume le projet', 3),
    msg('4', 'assistant', '', 4, { status: 'running', profile_id: 'claude-1', model: 'opus' }),
  ];
  const updates: MessagePatch[] = [];
  const saved: Record<string, string> = {};
  const chat: ChatInfo = { id: 'c', project_id: 'p', system_context: 'Projet : Site', sessions: { 'claude-1': 's1' }, effort: 'high', kind: 'free' };
  const store: JobStore = {
    loadChat: () => Promise.resolve(chat),
    loadHistory: () => Promise.resolve(history),
    updateMessage: (_id, patch) => (updates.push(patch), Promise.resolve()),
    saveSession: (_c, p, s) => ((saved[p] = s), Promise.resolve()),
    saveQuota: () => Promise.resolve(),
    downloadAttachment: () => Promise.reject(new Error('aucune pièce jointe')),
  };
  const refreshed: string[] = [];
  const scheduled: NewResume[] = [];
  const deps = {
    store,
    profiles: () => [claude1, claude2, gemini],
    workspace: () => '/tmp/x',
    now: () => NOW,
    flushEveryMs: 0,
    quotas: () => Promise.resolve(readings),
    refreshQuotas: (id: string) => (refreshed.push(id), Promise.resolve()),
    scheduleResume: (r: NewResume) => (scheduled.push(r), Promise.resolve(true)),
  };
  return { job: history[3], updates, saved, deps, refreshed, scheduled };
}

const limitEvent = (usedPct: number, resetsInMin: number): ToolEvent => ({
  kind: 'limit',
  window: 'five_hour',
  status: 'allowed_warning',
  usedPct,
  resetsAt: new Date(NOW + resetsInMin * 60_000).toISOString(),
});

Deno.test('avant le lancement : compte presque au bout, un autre est libre → on bascule, avec le message visible', async () => {
  const t = chatSetup([reading('claude-1', 92, 180), reading('claude-2', 20, 180)]);
  const calls: ToolRequest[] = [];
  const runTool: ToolRunner = (req) => (calls.push(req), req.onEvent({ kind: 'final', text: 'Voilà' }), Promise.resolve({}));
  const outcome = await processJob(t.job, { ...t.deps, runTool }, new AbortController().signal);
  assertEquals(outcome, 'done');
  assertEquals(t.refreshed, ['claude-1'], 'pourcentage relevé juste avant le lancement');
  assertEquals(calls.length, 1);
  assertEquals(calls[0].profile.id, 'claude-2');
  assertEquals(calls[0].resume, null, 'pas de session de l’autre compte : historique reconstruit');
  assertStringIncludes(calls[0].prompt, 'IA : Salut');
  assertEquals(calls[0].model, 'opus');
  const notice = 'Claude 1 presque au bout (92 % sur 5 h) : je continue sur Claude 2';
  assertEquals(t.updates[0], { profile_id: 'claude-2', notice });
  assertEquals(t.updates.at(-1), { status: 'done', content: 'Voilà', error: null, usage: null, profile_id: 'claude-2', notice });
});

Deno.test('avant le lancement : assez de quota, mesure périmée ou sans mesure → rien ne change', async () => {
  for (const readings of [[reading('claude-1', 60, 180), reading('claude-2', 10, 180)], [reading('claude-1', 99, -5)], []]) {
    const t = chatSetup(readings);
    const calls: ToolRequest[] = [];
    const runTool: ToolRunner = (req) => (calls.push(req), req.onEvent({ kind: 'final', text: 'Ok' }), Promise.resolve({}));
    assertEquals(await processJob(t.job, { ...t.deps, runTool }, new AbortController().signal), 'done');
    assertEquals(calls[0].profile.id, 'claude-1');
    assertEquals(calls[0].resume, 's1');
    assertEquals(t.updates.some((u) => 'notice' in u), false);
    assertEquals(t.scheduled, []);
  }
});

Deno.test('avant le lancement : remise à zéro proche mais un autre compte libre → on bascule tout de suite, sans attendre', async () => {
  const t = chatSetup([reading('claude-1', 92, 12), reading('claude-2', 17, 180)]);
  const calls: ToolRequest[] = [];
  const runTool: ToolRunner = (req) => (calls.push(req), req.onEvent({ kind: 'final', text: 'Voilà' }), Promise.resolve({}));
  assertEquals(await processJob(t.job, { ...t.deps, runTool }, new AbortController().signal), 'done');
  assertEquals(calls.map((c) => c.profile.id), ['claude-2']);
  assertEquals(t.scheduled, []);
});

Deno.test('avant le lancement : tous les comptes bloqués, remise à zéro proche → reprise programmée sur le premier libéré, rien n’est lancé', async () => {
  const t = chatSetup([reading('claude-1', 95, 20), reading('claude-2', 96, 180)]);
  const calls: ToolRequest[] = [];
  const runTool: ToolRunner = (req) => (calls.push(req), Promise.resolve({}));
  const outcome = await processJob(t.job, { ...t.deps, runTool }, new AbortController().signal);
  assertEquals(outcome, 'scheduled');
  assertEquals(calls.length, 0);
  assertEquals(t.scheduled.length, 1);
  assertEquals(t.scheduled[0].chat_id, 'c');
  assertEquals(t.scheduled[0].profile_id, 'claude-1');
  assertEquals(t.scheduled[0].prevue_a, new Date(NOW + 21 * 60_000).toISOString());
  assertStringIncludes(t.scheduled[0].raison, 'Claude 1 presque au bout (95 %)');
  // 10:21 UTC = 11 h 21 à Paris (hiver).
  const notice = 'Reprise programmée à 11 h 21 sur Claude 1';
  assertEquals(t.updates.at(-1), { status: 'done', content: notice, notice, error: null, usage: null });
});

Deno.test('reprise impossible à programmer (refus, panne) : la demande continue comme avant', async () => {
  for (const failing of [() => Promise.resolve(false), () => Promise.reject(new Error('base en panne'))]) {
    // Les deux comptes sont bloqués (un compte sans mesure compterait comme libre) ; Claude 1 se libère le premier.
    const t = chatSetup([reading('claude-1', 95, 20), reading('claude-2', 96, 180)]);
    const calls: ToolRequest[] = [];
    const runTool: ToolRunner = (req) => (calls.push(req), req.onEvent({ kind: 'final', text: 'Ok' }), Promise.resolve({}));
    const outcome = await processJob(t.job, { ...t.deps, scheduleResume: failing, runTool }, new AbortController().signal);
    assertEquals(outcome, 'done');
    assertEquals(calls[0].profile.id, 'claude-1');
  }
});

Deno.test('Gemini : jamais de bascule ni de reprise, même avec des mesures Claude très basses', async () => {
  const t = chatSetup([reading('claude-1', 99, 20), reading('claude-2', 99, 20)]);
  t.job.profile_id = 'antigravity';
  const calls: ToolRequest[] = [];
  const runTool: ToolRunner = (req) => (calls.push(req), req.onEvent({ kind: 'final', text: 'Ok' }), Promise.resolve({}));
  assertEquals(await processJob(t.job, { ...t.deps, runTool }, new AbortController().signal), 'done');
  assertEquals(calls[0].profile.id, 'antigravity');
  assertEquals(t.refreshed, []);
  assertEquals(t.scheduled, []);
});

/** Un faux Claude Code qui travaille longtemps : il émet ses évènements puis attend d'être arrêté. */
function longRun(events: ToolEvent[], calls: ToolRequest[]): ToolRunner {
  return async (req) => {
    calls.push(req);
    if (calls.length > 1) {
      req.onEvent({ kind: 'delta', text: 'Suite' });
      req.onEvent({ kind: 'final', text: 'Suite du travail' });
      return {};
    }
    for (const e of events) req.onEvent(e);
    await new Promise<void>((resolve) => {
      if (req.signal.aborted) resolve();
      req.signal.addEventListener('abort', () => resolve(), { once: true });
    });
    return { error: 'Claude Code a été arrêté.' };
  };
}

Deno.test('pendant la réponse : une mesure à 93 % → la session s’arrête, l’autre compte continue avec l’historique et une consigne', async () => {
  const t = chatSetup([reading('claude-1', 60, 180), reading('claude-2', 20, 180)]);
  const calls: ToolRequest[] = [];
  const runTool = longRun([{ kind: 'session', id: 's9' }, { kind: 'delta', text: 'Début du travail' }, limitEvent(93, 180)], calls);
  const outcome = await processJob(t.job, { ...t.deps, runTool }, new AbortController().signal);
  assertEquals(outcome, 'done');
  assertEquals(calls.map((c) => c.profile.id), ['claude-1', 'claude-2']);
  assertEquals(calls[1].resume, null);
  assertEquals(calls[1].model, 'opus');
  assertEquals(calls[1].effort, 'high');
  assertStringIncludes(calls[1].prompt, 'IA : Salut');
  assertStringIncludes(calls[1].prompt, 'Continue là où l’autre compte s’est arrêté');
  assertStringIncludes(calls[1].prompt, 'Début du travail');
  assertStringIncludes(calls[1].prompt, 'modifications non enregistrées');
  const notice = 'Claude 1 presque au bout (93 % sur 5 h) : je continue sur Claude 2';
  assertEquals(t.updates.find((u) => u.profile_id === 'claude-2'), { profile_id: 'claude-2', notice, content: '', error: null });
  assertEquals(t.updates.at(-1), { status: 'done', content: 'Suite du travail', error: null, usage: null, profile_id: 'claude-2', notice });
  assertEquals(t.updates.some((u) => u.status === 'cancelled' || u.status === 'error'), false, 'l’arrêt interne n’est pas une annulation');
});

const weekEvent = (usedPct: number, resetsInMin: number): ToolEvent => ({
  kind: 'limit',
  window: 'seven_day',
  status: 'allowed_warning',
  usedPct,
  resetsAt: new Date(NOW + resetsInMin * 60_000).toISOString(),
});

Deno.test('pendant la réponse : semaine à 95 % → l’autre compte continue ; dernières 24 h → on va jusqu’au seuil mesuré', async () => {
  const days = 3 * 24 * 60;
  const t = chatSetup([reading('claude-1', 20, 180), reading('claude-1', 90, days, NOW, 'seven_day'), reading('claude-2', 20, 180)]);
  const calls: ToolRequest[] = [];
  const runTool = longRun([{ kind: 'delta', text: 'Début du travail' }, weekEvent(95, days)], calls);
  assertEquals(await processJob(t.job, { ...t.deps, runTool }, new AbortController().signal), 'done');
  assertEquals(calls.map((c) => c.profile.id), ['claude-1', 'claude-2']);
  assertStringIncludes(calls[1].prompt, 'Début du travail');
  assertEquals(t.updates.at(-1)?.notice, 'Claude 1 presque au bout (95 % sur 7 j) : je continue sur Claude 2');

  // Semaine qui se remet à zéro dans 10 h : 98 % ne suffit pas à changer de compte (seuil 99 %)…
  const late = chatSetup([reading('claude-1', 20, 180), reading('claude-1', 90, 600, NOW, 'seven_day'), reading('claude-2', 20, 180)]);
  const lateCalls: ToolRequest[] = [];
  const lateRun: ToolRunner = (req) => (lateCalls.push(req), req.onEvent(weekEvent(98, 600)), req.onEvent({ kind: 'final', text: 'Fini' }), Promise.resolve({}));
  assertEquals(await processJob(late.job, { ...late.deps, runTool: lateRun }, new AbortController().signal), 'done');
  assertEquals(lateCalls.length, 1);
  // …sauf si le moteur a mesuré qu’il faut garder 3 points pour passer la main (seuil 97 %).
  const paced = chatSetup([reading('claude-1', 20, 180), reading('claude-1', 90, 600, NOW, 'seven_day'), reading('claude-2', 20, 180)]);
  const pacedCalls: ToolRequest[] = [];
  const pacedRun = longRun([weekEvent(98, 600)], pacedCalls);
  const switchSettings = () => ({ ...CLAUDE_SWITCH_SETTINGS, weekEndSwitchAtUsedPct: 97 });
  assertEquals(await processJob(paced.job, { ...paced.deps, runTool: pacedRun, switchSettings }, new AbortController().signal), 'done');
  assertEquals(pacedCalls.map((c) => c.profile.id), ['claude-1', 'claude-2']);
});

Deno.test('pendant la réponse : mesure à 93 % remise à zéro dans 15 min, autre compte libre → on bascule quand même', async () => {
  const t = chatSetup([reading('claude-1', 60, 180), reading('claude-2', 20, 180)]);
  const calls: ToolRequest[] = [];
  const runTool = longRun([{ kind: 'delta', text: 'Début du travail' }, limitEvent(93, 15)], calls);
  assertEquals(await processJob(t.job, { ...t.deps, runTool }, new AbortController().signal), 'done');
  assertEquals(calls.map((c) => c.profile.id), ['claude-1', 'claude-2']);
  assertEquals(t.scheduled, []);
});

Deno.test('pendant la réponse : mesure à 93 % remise à zéro dans 15 min, tous les comptes bloqués → reprise programmée, texte déjà reçu gardé', async () => {
  const t = chatSetup([reading('claude-1', 60, 180), reading('claude-2', 96, 180)]);
  const calls: ToolRequest[] = [];
  const runTool = longRun([{ kind: 'delta', text: 'Début du travail' }, limitEvent(93, 15)], calls);
  const outcome = await processJob(t.job, { ...t.deps, runTool }, new AbortController().signal);
  assertEquals(outcome, 'scheduled');
  assertEquals(calls.length, 1);
  assertEquals(t.scheduled.map((s) => [s.profile_id, s.prevue_a]), [['claude-1', new Date(NOW + 16 * 60_000).toISOString()]]);
  const last = t.updates.at(-1)!;
  assertEquals(last.status, 'done');
  assertStringIncludes(String(last.content), 'Début du travail');
  assertStringIncludes(String(last.content), 'Reprise programmée à 11 h 16 sur Claude 1');
});

Deno.test('pendant la réponse : évènement SANS pourcentage, mais le relevé de la base dit 93 % → on bascule quand même', async () => {
  const readings = [reading('claude-1', 30, 180), reading('claude-2', 20, 180)];
  const t = chatSetup(readings);
  const calls: ToolRequest[] = [];
  const noPct: ToolEvent = { kind: 'limit', window: 'five_hour', status: 'allowed', usedPct: null, resetsAt: new Date(NOW + 180 * 60_000).toISOString() };
  const runTool: ToolRunner = async (req) => {
    calls.push(req);
    if (calls.length > 1) {
      req.onEvent({ kind: 'final', text: 'Suite' });
      return {};
    }
    req.onEvent({ kind: 'delta', text: 'Début' });
    // Pendant la réponse, le relevé de 5 minutes met à jour la base : Claude 1 est maintenant à 93 %.
    readings[0] = reading('claude-1', 93, 180);
    req.onEvent(noPct);
    await new Promise<void>((resolve) => (req.signal.aborted ? resolve() : req.signal.addEventListener('abort', () => resolve(), { once: true })));
    return { error: 'arrêté' };
  };
  assertEquals(await processJob(t.job, { ...t.deps, runTool }, new AbortController().signal), 'done');
  assertEquals(calls.map((c) => c.profile.id), ['claude-1', 'claude-2']);
  assertEquals(t.updates.at(-1)?.notice, 'Claude 1 presque au bout (93 % sur 5 h) : je continue sur Claude 2');
  assertEquals(t.refreshed, ['claude-1', 'claude-1'], 'relevé avant le lancement, puis avant la relecture pendant la réponse');
});

Deno.test('pendant la réponse : mesure en dessous du seuil, ou aucune mesure branchée → la session n’est pas touchée', async () => {
  const t = chatSetup([reading('claude-1', 60, 180), reading('claude-2', 20, 180)]);
  const calls: ToolRequest[] = [];
  const runTool: ToolRunner = (req) => (calls.push(req), req.onEvent(limitEvent(89, 180)), req.onEvent({ kind: 'final', text: 'Fini' }), Promise.resolve({}));
  assertEquals(await processJob(t.job, { ...t.deps, runTool }, new AbortController().signal), 'done');
  assertEquals(calls.length, 1);
  const noQuotas = chatSetup([]);
  const calls2: ToolRequest[] = [];
  const runTool2: ToolRunner = (req) => (calls2.push(req), req.onEvent(limitEvent(99, 180)), req.onEvent({ kind: 'final', text: 'Fini' }), Promise.resolve({}));
  assertEquals(await processJob(noQuotas.job, { ...noQuotas.deps, quotas: undefined, runTool: runTool2 }, new AbortController().signal), 'done');
  assertEquals(calls2.length, 1);
});

Deno.test('pendant la réponse : Antoine arrête la réponse → elle reste « arrêtée » (pas de bascule)', async () => {
  const t = chatSetup([reading('claude-1', 60, 180), reading('claude-2', 20, 180)]);
  const ctrl = new AbortController();
  const calls: ToolRequest[] = [];
  const runTool: ToolRunner = async (req) => {
    calls.push(req);
    req.onEvent({ kind: 'delta', text: 'Début' });
    ctrl.abort();
    await new Promise<void>((resolve) => (req.signal.aborted ? resolve() : req.signal.addEventListener('abort', () => resolve(), { once: true })));
    return { error: 'arrêté' };
  };
  assertEquals(await processJob(t.job, { ...t.deps, runTool }, ctrl.signal), 'cancelled');
  assertEquals(calls.length, 1);
  assertEquals(t.updates.at(-1), { status: 'cancelled', content: 'Début' });
});

Deno.test('limite refusée sans autre compte libre mais remise à zéro proche → reprise programmée au lieu d’une erreur', async () => {
  const t = chatSetup([reading('claude-1', 100, 10)]);
  const calls: ToolRequest[] = [];
  const rejected: ToolEvent = { kind: 'limit', window: 'five_hour', status: 'rejected', usedPct: null, resetsAt: new Date(NOW + 10 * 60_000).toISOString() };
  // Pas d'autre compte prêt : seul Claude 1 existe.
  const runTool: ToolRunner = (req) => (
    calls.push(req),
    req.onEvent(rejected),
    req.onEvent({ kind: 'final', text: '', error: 'Limite d’utilisation de ton abonnement Claude atteinte pour l’instant.' }),
    Promise.resolve({})
  );
  // Avant le lancement, la mesure (100 %, remise à zéro dans 10 min) programme déjà la reprise : rien n'est lancé.
  const outcome = await processJob(t.job, { ...t.deps, profiles: () => [claude1], runTool }, new AbortController().signal);
  assertEquals(outcome, 'scheduled');
  assertEquals(calls.length, 0);
  assertEquals(t.scheduled[0].prevue_a, new Date(NOW + 11 * 60_000).toISOString());

  // Mesures absentes de la base (jeton illisible) : le refus arrive pendant la réponse, la reprise est quand même programmée.
  const blind = chatSetup([]);
  const calls2: ToolRequest[] = [];
  const runTool2: ToolRunner = (req) => (
    calls2.push(req),
    req.onEvent(rejected),
    req.onEvent({ kind: 'final', text: '', error: 'Limite d’utilisation de ton abonnement Claude atteinte pour l’instant.' }),
    Promise.resolve({})
  );
  assertEquals(await processJob(blind.job, { ...blind.deps, profiles: () => [claude1], runTool: runTool2 }, new AbortController().signal), 'scheduled');
  assertEquals(calls2.length, 1);
  assertEquals(blind.scheduled.length, 1);
});

// ---------------------------------------------------------------------------
// Moteur de reprises : chaque minute, une seule fois, retrouvées après un redémarrage
// ---------------------------------------------------------------------------

function memoryResumes(rows: Partial<ScheduledResume>[]) {
  const all: ScheduledResume[] = rows.map((r, i) => ({
    id: `r${i + 1}`, owner_id: 'u', engine_id: 'engine-1', chat_id: `c${i + 1}`, task_id: null, profile_id: 'claude-1',
    prevue_a: new Date(NOW).toISOString(), etat: 'a_faire', raison: '', created_at: '', updated_at: '', ...r,
  }));
  const store: ResumeStore = {
    schedule: (r) => {
      if (all.some((x) => x.chat_id === r.chat_id && x.etat === 'a_faire')) return Promise.resolve(false);
      all.push({ id: `r${all.length + 1}`, owner_id: 'u', engine_id: 'engine-1', etat: 'a_faire', created_at: '', updated_at: '', ...r });
      return Promise.resolve(true);
    },
    due: (nowIso) => Promise.resolve(all.filter((r) => r.etat === 'a_faire' && r.prevue_a <= nowIso).sort((a, b) => a.prevue_a.localeCompare(b.prevue_a))),
    upcoming: (nowIso) => Promise.resolve(all.filter((r) => r.etat === 'a_faire' && r.prevue_a > nowIso)),
    relaunchedEarly: (resume) =>
      Promise.resolve(all.some((r) => r.chat_id === resume.chat_id && r.etat === 'faite' && r.prevue_a > resume.created_at)),
    claim: (id) => {
      const r = all.find((x) => x.id === id);
      if (!r || r.etat !== 'a_faire') return Promise.resolve(false);
      r.etat = 'faite';
      return Promise.resolve(true);
    },
    release: (id) => {
      const r = all.find((x) => x.id === id);
      if (r) r.etat = 'a_faire';
      return Promise.resolve();
    },
  };
  return { all, store };
}

Deno.test('reprises : seules les reprises dues sont relancées, une seule fois, sur le compte prévu', async () => {
  const { all, store } = memoryResumes([
    { prevue_a: new Date(NOW - 60_000).toISOString(), profile_id: 'claude-2' },
    { prevue_a: new Date(NOW + 60_000).toISOString() },
  ]);
  const launched: [string, string][] = [];
  const logs: string[] = [];
  const deps = {
    store,
    profiles: () => [claude1, claude2, gemini],
    relaunch: (r: ScheduledResume, profileId: string) => (launched.push([r.id, profileId]), Promise.resolve()),
    log: (m: string) => logs.push(m),
    now: () => NOW,
  };
  assertEquals(await resumeTick(deps), 1);
  assertEquals(launched, [['r1', 'claude-2']]);
  assertEquals(all.map((r) => r.etat), ['faite', 'a_faire']);
  // Deux moteurs (ou deux vérifications) en même temps : la deuxième ne relance rien (prise atomique).
  assertEquals(await resumeTick(deps), 0);
  const [a, b] = await Promise.all([resumeTick({ ...deps, now: () => NOW + 120_000 }), resumeTick({ ...deps, now: () => NOW + 120_000 })]);
  assertEquals(a + b, 1);
  assertEquals(launched.length, 2);
  assertEquals(all.map((r) => r.etat), ['faite', 'faite']);
});

Deno.test('reprises : retrouvées après un redémarrage (tout est dans la base), jamais de doublon pour une discussion', async () => {
  const { store } = memoryResumes([]);
  assertEquals(await store.schedule({ chat_id: 'c1', task_id: null, profile_id: 'claude-1', prevue_a: new Date(NOW + 60_000).toISOString(), raison: 'a' }), true);
  assertEquals(await store.schedule({ chat_id: 'c1', task_id: null, profile_id: 'claude-2', prevue_a: new Date(NOW + 90_000).toISOString(), raison: 'b' }), false);
  // « Redémarrage » : nouvelle instance du moteur de reprises, même base.
  const launched: string[] = [];
  const deps = { store, profiles: () => [claude1], relaunch: (r: ScheduledResume) => (launched.push(r.chat_id), Promise.resolve()), log: () => {} };
  assertEquals(await resumeTick({ ...deps, now: () => NOW }), 0);
  assertEquals(await resumeTick({ ...deps, now: () => NOW + 2 * 60_000 }), 1);
  assertEquals(launched, ['c1']);
});

Deno.test('reprises : compte prévu absent → un autre compte Claude ; aucun compte prêt ou relance en échec → nouvel essai', async () => {
  const { all, store } = memoryResumes([{ profile_id: 'claude-2' }]);
  const launched: string[] = [];
  const logs: string[] = [];
  let fail = true;
  const base = {
    store,
    relaunch: (_r: ScheduledResume, profileId: string) => (fail ? Promise.reject(new Error('base en panne')) : (launched.push(profileId), Promise.resolve())),
    log: (m: string) => logs.push(m),
    now: () => NOW,
  };
  // Aucun compte Claude prêt (Gemini jamais choisi) : la reprise reste à faire.
  assertEquals(await resumeTick({ ...base, profiles: () => [gemini, { ...claude1, ready: false }] }), 0);
  assertEquals(all[0].etat, 'a_faire');
  // Compte prévu indisponible : Claude 1 le remplace, mais la relance échoue → remise à faire, signalée.
  assertEquals(await resumeTick({ ...base, profiles: () => [claude1, gemini] }), 0);
  assertEquals(all[0].etat, 'a_faire');
  assertStringIncludes(logs.join('\n'), 'nouvel essai');
  fail = false;
  assertEquals(await resumeTick({ ...base, profiles: () => [claude1, gemini] }), 1);
  assertEquals(launched, ['claude-1']);
  assertEquals(all[0].etat, 'faite');
});

Deno.test('reprises Master : la demande de réponse échoue puis réussit → « Continue la tâche » une seule fois', async () => {
  const mem = memoryStore();
  // Base factice : la discussion est celle du Master, sans réponse en cours.
  const query = (data: unknown) => {
    const q = { select: () => q, eq: () => q, in: () => q, single: () => Promise.resolve({ data, error: null }), limit: () => Promise.resolve({ data: [], error: null }) };
    return q;
  };
  const db = { from: (table: string) => query(table === 'chats' ? { kind: 'master', model: null } : null) };
  const request = mem.store.requestMasterReply.bind(mem.store);
  let fail = true;
  mem.store.requestMasterReply = (...args) => fail ? Promise.reject(new Error('base en panne')) : request(...args);
  const relaunch = createRelaunch({ db: db as unknown as Parameters<typeof createRelaunch>[0]['db'], store: mem.store, manager: { kick: () => {} }, engineId: 'engine-1' });
  const resume = { chat_id: 'm1' } as ScheduledResume;
  const sent = () => mem.messagesOf('m1').filter((m) => m.content === RESUME_MESSAGE).length;

  await assertRejects(() => relaunch(resume, 'claude-1'));
  fail = false;
  await relaunch(resume, 'claude-1');
  assertEquals(sent(), 1);
  const reply = mem.messagesOf('m1').find((m) => m.role === 'assistant')!;
  assertEquals(reply.status, 'pending');

  // Une fois la réponse donnée, une reprise suivante renvoie bien le message.
  reply.status = 'done';
  await relaunch(resume, 'claude-1');
  assertEquals(sent(), 2);
});

// ---------------------------------------------------------------------------
// Relance AVANT l'heure prévue, dès qu'un compte autorisé est réellement libre
// ---------------------------------------------------------------------------

const MIN = 60_000;
/** Une reprise créée il y a 30 min, prévue dans 3 h. */
const later = (extra: Partial<ScheduledResume> = {}) => ({
  created_at: new Date(NOW - 30 * MIN).toISOString(),
  prevue_a: new Date(NOW + 180 * MIN).toISOString(),
  ...extra,
});
/** Les deux fenêtres d'un compte, mesurées `ageMin` minutes avant NOW. */
const gauges = (id: string, five: number, week = 0, ageMin = 1): QuotaReading[] => {
  const measured_at = new Date(NOW - ageMin * MIN).toISOString();
  return [
    { ...reading(id, five, 180), measured_at },
    { ...reading(id, week, 3 * 24 * 60, NOW, 'seven_day'), measured_at },
  ];
};

function earlySetup(rows: Partial<ScheduledResume>[], readings: QuotaReading[], focus: ClaudeFocus | null = null) {
  const mem = memoryResumes(rows);
  const launched: [string, string][] = [];
  const deps = {
    store: mem.store,
    profiles: () => [claude1, claude2, gemini],
    relaunch: (r: ScheduledResume, profileId: string) => (launched.push([r.id, profileId]), Promise.resolve()),
    log: () => {},
    now: () => NOW,
    quotas: () => Promise.resolve(readings),
    focus: () => Promise.resolve(focus),
  };
  return { ...mem, deps, launched };
}

Deno.test('relance avancée : compte libéré avant l’heure prévue → relancé tout de suite, une seule fois', async () => {
  const t = earlySetup([later()], [...gauges('claude-1', 0), ...gauges('claude-2', 91)]);
  const [a, b] = await Promise.all([resumeTick(t.deps), resumeTick(t.deps)]);
  assertEquals(a + b, 1);
  assertEquals(t.launched, [['r1', 'claude-1']]);
  assertEquals(await resumeTick(t.deps), 0);
  // Le compte prévu est encore plein : on prend l'autre, réellement libre.
  const other = earlySetup([later()], [...gauges('claude-1', 95), ...gauges('claude-2', 10)]);
  assertEquals(await resumeTick(other.deps), 1);
  assertEquals(other.launched, [['r1', 'claude-2']]);
});

Deno.test('relance avancée : mesure absente, périmée, incomplète ou antérieure à la reprise → on garde l’heure', async () => {
  for (const readings of [
    [],
    [reading('claude-1', 0, 180)].map((r) => ({ ...r, measured_at: new Date(NOW - MIN).toISOString() })), // pas de semaine
    gauges('claude-1', 0, 0, 20), // plus de 15 min
    gauges('claude-1', 0, 0, 45), // avant la création de la reprise
    [...gauges('claude-1', 92), ...gauges('claude-2', 96)],
    [...gauges('claude-1', 0, 96), ...gauges('claude-2', 96)],
  ]) {
    const t = earlySetup([later()], readings);
    assertEquals(await resumeTick(t.deps), 0);
    assertEquals(t.all[0].etat, 'a_faire');
  }
  const broken = earlySetup([later()], []);
  assertEquals(await resumeTick({ ...broken.deps, quotas: () => Promise.reject(new Error('base en panne')) }), 0);
  assertEquals(broken.all[0].etat, 'a_faire');
});

Deno.test('relance avancée : mode focus → jamais sur l’autre compte ; focus terminé → règle normale', async () => {
  const focus = { profileId: 'claude-2', until: null };
  const t = earlySetup([later()], [...gauges('claude-1', 0), ...gauges('claude-2', 91)], focus);
  assertEquals(await resumeTick(t.deps), 0);
  // Le compte du focus se libère (sa semaine à 97 % ne le bloque pas en focus).
  const free = earlySetup([later()], [...gauges('claude-1', 0), ...gauges('claude-2', 10, 97)], focus);
  assertEquals(await resumeTick(free.deps), 1);
  assertEquals(free.launched, [['r1', 'claude-2']]);
  // Focus expiré, ou semaine pleine : Claude 1 libre suffit.
  const expired = earlySetup([later()], [...gauges('claude-1', 0), ...gauges('claude-2', 91)], { profileId: 'claude-2', until: NOW - MIN });
  assertEquals(await resumeTick(expired.deps), 1);
  const full = earlySetup([later()], [...gauges('claude-1', 0), ...gauges('claude-2', 10, 100)], focus);
  assertEquals(await resumeTick(full.deps), 1);
  assertEquals(full.launched, [['r1', 'claude-1']]);
});

Deno.test('relance avancée : rebloqué après une relance anticipée → pas de nouvel essai avant 1 h ; annulée reste annulée', async () => {
  // r1 a été prise en avance (son heure est après la création de r2).
  const first = later({ chat_id: 'c', etat: 'faite' });
  const t = earlySetup([first, later({ chat_id: 'c' })], gauges('claude-1', 0));
  assertEquals(await resumeTick(t.deps), 0);
  assertEquals(await resumeTick({ ...t.deps, now: () => NOW + 2 * MIN }), 0);
  // Plus d'une heure après : nouvel essai possible avec des mesures fraîches.
  const old = { created_at: new Date(NOW - 61 * MIN).toISOString() };
  const u = earlySetup([first, later({ chat_id: 'c', ...old })], gauges('claude-1', 0));
  assertEquals(await resumeTick(u.deps), 1);
  const cancelled = earlySetup([later({ etat: 'annulee' })], gauges('claude-1', 0));
  assertEquals(await resumeTick(cancelled.deps), 0);
  assertEquals(cancelled.all[0].etat, 'annulee');
});

Deno.test('reprises : moteur réenregistré (engine_id vidé par la base) → la reprise est quand même relancée', async () => {
  const filters: string[] = [];
  const q = {
    select: () => q,
    or: (f: string) => (filters.push(f), q),
    eq: () => q,
    lte: () => q,
    order: () => q,
    limit: () => Promise.resolve({ data: [], error: null }),
  };
  const db = { from: () => q } as unknown as Parameters<typeof supabaseResumeStore>[0];
  await supabaseResumeStore(db, 'engine-2').due(new Date(NOW).toISOString());
  assertEquals(filters, ['engine_id.eq.engine-2,engine_id.is.null']);
});

// ---------------------------------------------------------------------------
// Chantier : mis en pause, retenu dans la file jusqu'à la reprise, puis relancé
// ---------------------------------------------------------------------------

Deno.test('chantier : compte presque au bout → pause (rien n’est poussé), retenu dans la file, relancé après la reprise', async () => {
  const root = Deno.makeTempDirSync({ prefix: 'ia-bascule-' });
  const id = '3f9a1c2b-0000-4000-8000-000000000001';
  try {
    const remote = await makeRemote(root);
    const mem = memoryStore();
    mem.addProject({ id: 'p1' });
    mem.addMaster('p1');
    mem.addTask({ id, project_id: 'p1', title: 'Écran de connexion', branch: chantierBranch(id, 'Écran de connexion'), run_state: 'queued' });
    const base = Date.now();
    let readings: QuotaReading[] = [reading('claude-1', 96, 20, base)];
    const scheduled: NewResume[] = [];
    let held = new Set<string>();
    const requests: ToolRequest[] = [];
    const github: GithubCall = (body) =>
      Promise.resolve(
        body.action === 'push_token'
          ? { ok: true, data: { token: `gho_${'a1B2c3D4e5'.repeat(4)}`, default_branch: 'main' } }
          : body.action === 'pr'
            ? { ok: true, data: { pr_number: 7, pr_url: 'https://github.com/antoine/recettes/pull/7' } }
            : { ok: false, code: 'unknown', message: 'action inconnue' },
      );
    const manager = createChantierManager({
      store: { ...mem.store, heldTaskIds: () => Promise.resolve(held) },
      jobStore: mem.store,
      engineId: 'engine-1',
      engineKind: 'server',
      profiles: () => [claude1],
      runTool: (req) => {
        requests.push(req);
        Deno.writeTextFileSync(`${req.cwd}/connexion.ts`, 'export const connexion = true;\n');
        req.onEvent({ kind: 'final', text: 'Fait.' });
        return Promise.resolve({});
      },
      github,
      git: createGit(root),
      remoteUrl: () => remote,
      chantierDir: (taskId) => `${root}/chantiers/${taskId}`,
      log: () => {},
      mergeRetryMs: 0,
      flushEveryMs: 0,
      quotas: () => Promise.resolve(readings),
      scheduleResume: (r) => {
        scheduled.push(r);
        held = new Set(r.task_id ? [r.task_id] : []);
        return Promise.resolve(true);
      },
    });

    await manager.tick();
    await manager.idle();
    assertEquals(requests.length, 0, 'Claude Code n’est pas lancé');
    assertEquals(mem.stateOf(id), 'queued', 'le chantier attend dans la file');
    assertEquals(scheduled.length, 1);
    assertEquals(scheduled[0].task_id, id);
    assertEquals(scheduled[0].profile_id, 'claude-1');
    assertEquals(scheduled[0].chat_id, mem.tasks.get(id)!.worker_chat_id);
    const worker = mem.messagesOf(scheduled[0].chat_id);
    assertStringIncludes(worker.at(-1)!.notice ?? '', 'Reprise programmée à');

    // Tant que la reprise attend, la file ne le relance pas.
    await manager.tick();
    await manager.idle();
    assertEquals(requests.length, 0);
    assertEquals(mem.stateOf(id), 'queued');

    // Heure de la reprise : la reprise est « faite » (plus retenue), la fenêtre est remise à zéro.
    held = new Set();
    readings = [];
    await manager.tick();
    // (Le chantier peut aussi être lancé par le passage automatique de la file : on attend le résultat, pas le passage.)
    await waitFor(() => mem.stateOf(id) !== 'queued' && mem.stateOf(id) !== 'running', 'le chantier relancé');
    assertEquals(requests.length, 1);
    assert(requests[0].prompt.length > 0);
    assertEquals(mem.stateOf(id), 'reported');
    await manager.stop();
  } finally {
    Deno.removeSync(root, { recursive: true });
  }
});

Deno.test('chantier : démarre sur un compte bloqué (remise à zéro proche) mais l’autre compte est libre → part sur l’autre compte, aucune attente', async () => {
  const root = Deno.makeTempDirSync({ prefix: 'ia-bascule-' });
  const id = '3f9a1c2b-0000-4000-8000-000000000002';
  try {
    const remote = await makeRemote(root);
    const mem = memoryStore();
    mem.addProject({ id: 'p1' });
    mem.addMaster('p1');
    mem.addTask({ id, project_id: 'p1', title: 'Écran de connexion', branch: chantierBranch(id, 'Écran de connexion'), run_state: 'queued' });
    const base = Date.now();
    const readings: QuotaReading[] = [reading('claude-1', 92, 12, base), reading('claude-2', 17, 180, base)];
    const scheduled: NewResume[] = [];
    const requests: ToolRequest[] = [];
    const github: GithubCall = (body) =>
      Promise.resolve(
        body.action === 'push_token'
          ? { ok: true, data: { token: `gho_${'a1B2c3D4e5'.repeat(4)}`, default_branch: 'main' } }
          : body.action === 'pr'
            ? { ok: true, data: { pr_number: 7, pr_url: 'https://github.com/antoine/recettes/pull/7' } }
            : { ok: false, code: 'unknown', message: 'action inconnue' },
      );
    const manager = createChantierManager({
      store: { ...mem.store, heldTaskIds: () => Promise.resolve(new Set<string>()) },
      jobStore: mem.store,
      engineId: 'engine-1',
      engineKind: 'server',
      profiles: () => [claude1, claude2],
      runTool: (req) => {
        requests.push(req);
        Deno.writeTextFileSync(`${req.cwd}/connexion.ts`, 'export const connexion = true;\n');
        req.onEvent({ kind: 'final', text: 'Fait.' });
        return Promise.resolve({});
      },
      github,
      git: createGit(root),
      remoteUrl: () => remote,
      chantierDir: (taskId) => `${root}/chantiers/${taskId}`,
      log: () => {},
      mergeRetryMs: 0,
      flushEveryMs: 0,
      quotas: () => Promise.resolve(readings),
      scheduleResume: (r) => (scheduled.push(r), Promise.resolve(true)),
    });
    await manager.tick();
    await waitFor(() => mem.stateOf(id) !== 'queued' && mem.stateOf(id) !== 'running', 'le chantier terminé');
    assertEquals(scheduled, []);
    assert(requests.length >= 1);
    assertEquals(requests[0].profile.id, 'claude-2');
    await manager.stop();
  } finally {
    Deno.removeSync(root, { recursive: true });
  }
});

Deno.test('chantier : session sur le compte plein → il démarre bien sur le compte libre ; une pause pour quota ne use pas de passage', async () => {
  const root = Deno.makeTempDirSync({ prefix: 'ia-bascule-' });
  const id = '3f9a1c2b-0000-4000-8000-000000000003';
  try {
    const remote = await makeRemote(root);
    const mem = memoryStore();
    mem.addProject({ id: 'p1' });
    mem.addMaster('p1');
    mem.addTask({ id, project_id: 'p1', title: 'Écran', branch: chantierBranch(id, 'Écran'), run_state: 'queued', attempt: 49 });
    const base = Date.now();
    let readings: QuotaReading[] = [reading('claude-1', 96, 20, base), reading('claude-2', 96, 60, base)];
    let held = new Set<string>();
    const requests: ToolRequest[] = [];
    const github: GithubCall = (body) =>
      Promise.resolve(
        body.action === 'push_token'
          ? { ok: true, data: { token: `gho_${'a1B2c3D4e5'.repeat(4)}`, default_branch: 'main' } }
          : body.action === 'pr'
            ? { ok: true, data: { pr_number: 7, pr_url: 'https://github.com/antoine/recettes/pull/7' } }
            : { ok: false, code: 'unknown', message: 'action inconnue' },
      );
    const manager = createChantierManager({
      store: { ...mem.store, heldTaskIds: () => Promise.resolve(held) },
      jobStore: mem.store,
      engineId: 'engine-1',
      engineKind: 'server',
      profiles: () => [claude1, claude2],
      runTool: (req) => {
        requests.push(req);
        Deno.writeTextFileSync(`${req.cwd}/connexion.ts`, 'export const connexion = true;\n');
        req.onEvent({ kind: 'final', text: 'Fait.' });
        return Promise.resolve({});
      },
      github,
      git: createGit(root),
      remoteUrl: () => remote,
      chantierDir: (taskId) => `${root}/chantiers/${taskId}`,
      log: () => {},
      mergeRetryMs: 0,
      flushEveryMs: 0,
      quotas: () => Promise.resolve(readings),
      scheduleResume: (r) => ((held = new Set([r.task_id!])), Promise.resolve(true)),
    });

    await manager.tick();
    await manager.idle();
    assertEquals(mem.stateOf(id), 'queued');
    assertEquals(mem.tasks.get(id)!.attempt, 49, 'la pause pour quota ne compte pas comme un passage');

    // La session du chantier est sur Claude 1, resté plein ; Claude 2 s'est libéré.
    const chatId = mem.tasks.get(id)!.worker_chat_id!;
    await mem.store.saveSession(chatId, 'claude-1', 's1');
    readings = [reading('claude-1', 96, 20, base), reading('claude-2', 5, 180, base)];
    held = new Set();
    await manager.tick();
    await waitFor(() => mem.stateOf(id) !== 'queued' && mem.stateOf(id) !== 'running', 'le chantier relancé');
    assertEquals(requests.map((r) => r.profile.id), ['claude-2']);
    assertEquals(mem.stateOf(id), 'reported');
    await manager.stop();
  } finally {
    Deno.removeSync(root, { recursive: true });
  }
});

// --- Hausse des jauges enregistrée dans usage.quota (prévision des limites, écran Agents) --------------------------------

/** Un faux Claude Code qui voit passer des évènements « limit » puis répond. */
const talkingRun = (events: ToolEvent[]): ToolRunner => (req) => {
  for (const e of events) req.onEvent(e);
  req.onEvent({ kind: 'final', text: 'Fait', usage: { output_tokens: 5 } });
  return Promise.resolve({});
};

Deno.test('usage.quota : première et dernière mesure du compte utilisé, 5 h et 7 j, sans lecture de plus', async () => {
  const week = 3 * 24 * 60;
  const t = chatSetup([reading('claude-1', 12, 180), reading('claude-1', 42, week, NOW, 'seven_day'), reading('claude-2', 5, 180)]);
  let reads = 0;
  const deps = { ...t.deps, quotas: () => (reads++, t.deps.quotas()) };
  const events = [limitEvent(20, 180), limitEvent(31, 180), weekEvent(44, week)];
  assertEquals(await processJob(t.job, { ...deps, runTool: talkingRun(events) }, new AbortController().signal), 'done');
  const usage = t.updates.at(-1)?.usage;
  assertEquals(usage?.output_tokens, 5, 'les chiffres de l’outil sont gardés');
  assertEquals(usage?.quota, {
    profile_id: 'claude-1',
    five_hour: { from: 12, to: 31, resets_at: new Date(NOW + 180 * 60_000).toISOString() },
    seven_day: { from: 42, to: 44, resets_at: new Date(NOW + week * 60_000).toISOString() },
  });
  assertEquals(reads, 1, 'une seule lecture de la base avant le départ, aucune de plus');
});

Deno.test('usage.quota : remise à zéro pendant la réponse → pas de « from » ; sans mesure → aucun champ', async () => {
  const t = chatSetup([reading('claude-1', 80, 10), reading('claude-2', 5, 180)]);
  // La fenêtre repart : autre date de remise à zéro, jauge plus basse.
  assertEquals(await processJob(t.job, { ...t.deps, runTool: talkingRun([limitEvent(85, 10), limitEvent(3, 300)]) }, new AbortController().signal), 'done');
  assertEquals(t.updates.at(-1)?.usage?.quota?.five_hour, { to: 3, resets_at: new Date(NOW + 300 * 60_000).toISOString() });

  const none = chatSetup([reading('claude-1', 12, 180)]);
  assertEquals(await processJob(none.job, { ...none.deps, runTool: talkingRun([]) }, new AbortController().signal), 'done');
  assertEquals(none.updates.at(-1)?.usage, { output_tokens: 5 });
  const bare = chatSetup([]);
  const noUsage: ToolRunner = (req) => (req.onEvent({ kind: 'final', text: 'Fait' }), Promise.resolve({}));
  assertEquals(await processJob(bare.job, { ...bare.deps, runTool: noUsage }, new AbortController().signal), 'done');
  assertEquals(bare.updates.at(-1)?.usage, null);
});

// ---------------------------------------------------------------------------
// Surveillance de TOUTES les tentatives, pendant toute la réponse
// ---------------------------------------------------------------------------

type Step = (req: ToolRequest) => Promise<{ error?: string }>;

/** Un faux Claude Code : un comportement par lancement (le dernier sert pour les suivants). */
const scripted = (calls: ToolRequest[], ...steps: Step[]): ToolRunner => (req) => {
  calls.push(req);
  return steps[Math.min(calls.length, steps.length) - 1](req);
};

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Écrit `text`, envoie ses évènements puis travaille jusqu'à être arrêté. Jamais arrêté : il finit seul au bout de
 * `limitMs` (le test échoue au lieu de rester bloqué).
 */
const work = (text: string, events: ToolEvent[] = [], during?: () => void, limitMs = 200): Step => async (req) => {
  if (text) req.onEvent({ kind: 'delta', text });
  for (const e of events) req.onEvent(e);
  during?.();
  const stopped = await new Promise<boolean>((resolve) => {
    if (req.signal.aborted) return resolve(true);
    const timer = setTimeout(() => resolve(false), limitMs);
    req.signal.addEventListener('abort', () => (clearTimeout(timer), resolve(true)), { once: true });
  });
  if (stopped) return { error: 'Claude Code a été arrêté.' };
  req.onEvent({ kind: 'final', text: 'Jamais arrêté' });
  return {};
};

const answer = (text: string): Step => (req) => (req.onEvent({ kind: 'delta', text }), req.onEvent({ kind: 'final', text }), Promise.resolve({}));

/** Change la mesure sur 5 h d'un compte (ce que fait le relevé dans la base). */
const measure = (readings: QuotaReading[], id: string, pct: number) => {
  readings[readings.findIndex((r) => r.profile_id === id && r.window === 'five_hour')] = reading(id, pct, 180);
};

const two = (a = 60, b = 20) => [reading('claude-1', a, 180), reading('claude-2', b, 180)];
const run = (t: ReturnType<typeof chatSetup>, runTool: ToolRunner, more: Record<string, unknown> = {}, signal = new AbortController().signal) =>
  processJob(t.job, { ...t.deps, runTool, ...more }, signal);
const ids = (calls: ToolRequest[]) => calls.map((c) => c.profile.id);

Deno.test('après une bascule de A vers B : B atteint 90 %, A est plein → pause, une seule reprise, texte conservé', async () => {
  const readings = two();
  const t = chatSetup(readings);
  const calls: ToolRequest[] = [];
  const outcome = await run(t, scripted(
    calls,
    work('Début', [limitEvent(93, 180)], () => measure(readings, 'claude-1', 93)),
    work('Milieu', [limitEvent(91, 200)]),
  ));
  assertEquals(outcome, 'scheduled');
  assertEquals(ids(calls), ['claude-1', 'claude-2']);
  assertEquals(t.scheduled.length, 1);
  assertEquals(t.scheduled[0].profile_id, 'claude-1', 'le premier compte libéré');
  const last = t.updates.at(-1)!;
  assertEquals(last.status, 'done');
  assertStringIncludes(last.content!, 'Début\n\nMilieu\n\nReprise programmée à');
});

Deno.test('après une bascule de A vers B : B atteint 90 % alors que A est de nouveau libre → retour sur A', async () => {
  const readings = two();
  const t = chatSetup(readings);
  const calls: ToolRequest[] = [];
  const outcome = await run(t, scripted(
    calls,
    work('Début', [limitEvent(93, 180)]),
    work('Milieu', [limitEvent(92, 180)], () => measure(readings, 'claude-1', 5)),
    answer('Fin'),
  ));
  assertEquals(outcome, 'done');
  assertEquals(ids(calls), ['claude-1', 'claude-2', 'claude-1']);
  assertStringIncludes(calls[2].prompt, 'Début');
  assertStringIncludes(calls[2].prompt, 'Milieu');
  assertEquals(t.updates.at(-1)?.profile_id, 'claude-1');
  assertEquals(t.updates.at(-1)?.notice, 'Claude 2 presque au bout (92 % sur 5 h) : je continue sur Claude 1');
  assertEquals(t.updates.at(-1)?.usage?.quota?.profile_id, 'claude-1', 'hausse du compte qui a fini');
  assertEquals(t.scheduled, []);
});

Deno.test('mesures en retard : pas d’aller-retour sans fin entre A et B, au plus 2 bascules puis pause', async () => {
  const t = chatSetup(two());
  const calls: ToolRequest[] = [];
  // La base ne voit jamais les comptes pleins : sans borne, A → B → A → B… sans fin.
  const outcome = await run(t, scripted(calls, work('x', [limitEvent(93, 180)])));
  assertEquals(outcome, 'scheduled');
  assertEquals(ids(calls), ['claude-1', 'claude-2', 'claude-1']);
  assertEquals(t.scheduled.length, 1);
  assertEquals(t.scheduled[0].profile_id, 'claude-1', 'le compte qui travaillait');
  assertEquals(t.scheduled[0].prevue_a, new Date(NOW + 181 * 60_000).toISOString());
});

Deno.test('seuil atteint sans aucun évènement de l’outil : la mesure de la base suffit', async () => {
  const readings = two();
  const t = chatSetup(readings);
  const calls: ToolRequest[] = [];
  const outcome = await run(t, scripted(calls, work('Début', [], () => measure(readings, 'claude-1', 92)), answer('Suite')), { watchEveryMs: 5 });
  assertEquals(outcome, 'done');
  assertEquals(ids(calls), ['claude-1', 'claude-2']);

  // Les deux comptes au seuil : pause.
  const full = two();
  const t2 = chatSetup(full);
  const both = () => (measure(full, 'claude-1', 92), measure(full, 'claude-2', 94));
  assertEquals(await run(t2, scripted([], work('Début', [], both)), { watchEveryMs: 5 }), 'scheduled');
  assertEquals(t2.scheduled.length, 1);
  assertStringIncludes(t2.updates.at(-1)!.content!, 'Début');
});

Deno.test('relevé demandé plus souvent seulement à partir de 75 % sur 5 h', async () => {
  for (const [pct, more] of [[74, false], [75, true]] as const) {
    const t = chatSetup(two(pct));
    assertEquals(await run(t, scripted([], work('x', [], undefined, 40)), { watchEveryMs: 5 }), 'done');
    assertEquals(t.refreshed.length > 1, more, `${pct} %`);
  }
});

Deno.test('plusieurs travaux en parallèle : le cache de 60 s du relevé reste la seule porte vers le service', async () => {
  let requests = 0;
  const usage = createClaudeUsage({
    profiles: () => [claude1, claude2],
    save: () => Promise.resolve(),
    log: () => {},
    now: () => NOW,
    readCredentials: () => Promise.resolve({ accessToken: 'jeton-de-test', expiresAt: NOW + 3_600_000 }),
    fetch: (() => (requests++, Promise.resolve(new Response('{}', { status: 500 })))) as typeof fetch,
  });
  const refreshQuotas = async (id: string) => void (await usage.refresh(id));
  await Promise.all([1, 2, 3].map(() =>
    run(chatSetup(two(80)), scripted([], work('x', [], undefined, 40)), { watchEveryMs: 5, refreshQuotas })
  ));
  assertEquals(requests, 1, 'une erreur du service ne fait pas réessayer avant 60 s');
});

Deno.test('mesure absente ou erreur de lecture pendant la réponse : le travail continue', async () => {
  for (const quotas of [() => Promise.resolve([]), () => Promise.reject(new Error('base en panne'))]) {
    const t = chatSetup([]);
    assertEquals(await run(t, scripted([], work('x', [limitEvent(50, 180)], undefined, 30)), { watchEveryMs: 5, quotas }), 'done');
    assertEquals(t.scheduled, []);
    assertEquals(t.updates.at(-1)?.status, 'done');
  }
});

/** La base ne répond à une vérification qu'au moment voulu par le test. */
function gatedQuotas(readings: QuotaReading[]) {
  let reads = 0;
  let open = () => {};
  const gate = new Promise<void>((resolve) => (open = resolve));
  const quotas = () => (++reads === 1 ? Promise.resolve([]) : gate.then(() => readings));
  return { quotas, open: () => open(), reads: () => reads };
}

Deno.test('annulation ou fin de réponse pendant une vérification : ni bascule ni pause', async () => {
  for (const end of ['annulation', 'fin'] as const) {
    for (const readings of [two(95), two(95, 95)]) {
      const t = chatSetup([]);
      const g = gatedQuotas(readings);
      const controller = new AbortController();
      const calls: ToolRequest[] = [];
      const step: Step = async (req) => {
        await waitFor(() => g.reads() > 1, 'une vérification en cours');
        if (end === 'annulation') controller.abort();
        else req.onEvent({ kind: 'final', text: 'Fini' });
        return {};
      };
      const outcome = await run(t, scripted(calls, step), { watchEveryMs: 5, quotas: g.quotas }, controller.signal);
      g.open();
      await pause(20);
      assertEquals(outcome, end === 'fin' ? 'done' : 'cancelled');
      assertEquals(calls.length, 1);
      assertEquals(t.scheduled, []);
      assertEquals(t.updates.some((u) => 'notice' in u), false);
    }
  }
});

Deno.test('la minuterie s’arrête toujours : réponse finie, erreur de l’outil, annulation', async () => {
  const controller = new AbortController();
  const steps: [Step, AbortSignal][] = [
    [work('x', [], undefined, 20), new AbortController().signal],
    [async () => (await pause(20), Promise.reject(new Error('outil planté'))), new AbortController().signal],
    [work('x', [], () => setTimeout(() => controller.abort(), 20)), controller.signal],
  ];
  for (const [step, signal] of steps) {
    const t = chatSetup(two());
    let reads = 0;
    await run(t, scripted([], step), { watchEveryMs: 5, quotas: () => (reads++, t.deps.quotas()) }, signal);
    const after = reads;
    await pause(30);
    assertEquals(reads, after);
  }
});

Deno.test('usage.quota : le relevé de la base lu pendant la réponse compte, même sans évènement', async () => {
  const readings = two(40);
  const t = chatSetup(readings);
  const later = () => (readings[0] = { ...reading('claude-1', 70, 180), measured_at: new Date(NOW + 1000).toISOString() });
  assertEquals(await run(t, scripted([], work('x', [], later, 40)), { watchEveryMs: 5 }), 'done');
  const quota = t.updates.at(-1)?.usage?.quota;
  assertEquals([quota?.five_hour?.from, quota?.five_hour?.to], [40, 70]);
});

const refused: Step = (req) => {
  req.onEvent({ kind: 'limit', window: 'five_hour', status: 'rejected', usedPct: null, resetsAt: null });
  return Promise.resolve({ error: 'Claude usage limit reached' });
};

Deno.test('surveillance après le compte de secours (failover)', async () => {
  const readings = two();
  const t = chatSetup(readings);
  const calls: ToolRequest[] = [];
  const outcome = await run(t, scripted(calls, refused, work('Secours', [limitEvent(93, 180)], () => measure(readings, 'claude-1', 100))));
  assertEquals(ids(calls), ['claude-1', 'claude-2']);
  assertEquals(outcome, 'scheduled');
  assertEquals(t.scheduled.length, 1);
  assertStringIncludes(t.updates.at(-1)!.content!, 'Secours');
});

Deno.test('surveillance après une session introuvable', async () => {
  const t = chatSetup(two());
  const calls: ToolRequest[] = [];
  const lost: Step = () => Promise.resolve({ error: 'SESSION_INTROUVABLE' });
  assertEquals(await run(t, scripted(calls, lost, work('x', [limitEvent(93, 180)]), answer('Fin'))), 'done');
  assertEquals(ids(calls), ['claude-1', 'claude-1', 'claude-2']);
});

Deno.test('mode focus pendant la réponse : jamais l’autre compte, pause sur le compte du focus', async () => {
  const focus = () => Promise.resolve({ profileId: 'claude-1', until: null });
  const readings = two();
  const t = chatSetup(readings);
  const calls: ToolRequest[] = [];
  assertEquals(await run(t, scripted(calls, work('x', [], () => measure(readings, 'claude-1', 92))), { watchEveryMs: 5, focus }), 'scheduled');
  assertEquals(ids(calls), ['claude-1']);
  assertEquals(t.scheduled.map((r) => r.profile_id), ['claude-1']);

  // Refus sans pourcentage ni heure : pas de compte de secours non plus.
  const t2 = chatSetup(two());
  const calls2: ToolRequest[] = [];
  assertEquals(await run(t2, scripted(calls2, refused), { focus }), 'error');
  assertEquals(ids(calls2), ['claude-1']);
});

Deno.test('chantier : pause pendant la réponse → le dossier est gardé tel quel et la reprise continue', async () => {
  const root = Deno.makeTempDirSync({ prefix: 'ia-bascule-' });
  const id = '3f9a1c2b-0000-4000-8000-000000000004';
  try {
    const remote = await makeRemote(root);
    const mem = memoryStore();
    mem.addProject({ id: 'p1' });
    mem.addMaster('p1');
    mem.addTask({ id, project_id: 'p1', title: 'Écran', branch: chantierBranch(id, 'Écran'), run_state: 'queued' });
    const base = Date.now();
    let readings: QuotaReading[] = [reading('claude-1', 60, 180, base)];
    let held = new Set<string>();
    const requests: ToolRequest[] = [];
    let kept = '';
    const manager = createChantierManager({
      store: { ...mem.store, heldTaskIds: () => Promise.resolve(held) },
      jobStore: mem.store,
      engineId: 'engine-1',
      engineKind: 'server',
      profiles: () => [claude1],
      runTool: scripted(
        requests,
        (req) => {
          Deno.writeTextFileSync(`${req.cwd}/travail.ts`, 'export const fait = 1;\n');
          return work('Début', [], () => (readings = [reading('claude-1', 93, 180, base)]), 2000)(req);
        },
        (req) => {
          kept = Deno.readTextFileSync(`${req.cwd}/travail.ts`);
          return answer('Fini')(req);
        },
      ),
      github: (body) =>
        Promise.resolve(
          body.action === 'push_token'
            ? { ok: true, data: { token: `gho_${'a1B2c3D4e5'.repeat(4)}`, default_branch: 'main' } }
            : body.action === 'pr'
              ? { ok: true, data: { pr_number: 7, pr_url: 'https://github.com/antoine/recettes/pull/7' } }
              : { ok: false, code: 'unknown', message: 'action inconnue' },
        ),
      git: createGit(root),
      remoteUrl: () => remote,
      chantierDir: (taskId) => `${root}/chantiers/${taskId}`,
      log: () => {},
      mergeRetryMs: 0,
      flushEveryMs: 0,
      watchEveryMs: 5,
      quotas: () => Promise.resolve(readings),
      scheduleResume: (r) => ((held = new Set([r.task_id!])), Promise.resolve(true)),
    });
    await manager.tick();
    await manager.idle();
    assertEquals(mem.stateOf(id), 'queued');
    assertEquals(requests.length, 1);
    assertStringIncludes(mem.messagesOf(mem.tasks.get(id)!.worker_chat_id!).at(-1)!.content, 'Début\n\nReprise programmée à');

    readings = [];
    held = new Set();
    await manager.tick();
    await waitFor(() => mem.stateOf(id) !== 'queued' && mem.stateOf(id) !== 'running', 'le chantier relancé');
    assertEquals(kept, 'export const fait = 1;\n');
    assertEquals(mem.stateOf(id), 'reported');
    await manager.stop();
  } finally {
    Deno.removeSync(root, { recursive: true });
  }
});
