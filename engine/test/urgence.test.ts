// Mode Urgence : tous les comptes Claude jusqu'à 100 %, pour une durée limitée (sans réseau, base en mémoire).
import {
  type ChatMessage,
  CLAUDE_SWITCH_SETTINGS,
  type ClaudeUrgence,
  effectiveSwitchSettings,
  type EngineProfile,
  type QuotaReading,
  type ScheduledResume,
} from '@ia-master/core';
import { assertEquals, assertStringIncludes } from 'jsr:@std/assert@1';

import type { ToolEvent } from '../src/events.ts';
import { createFocusSource } from '../src/focus.ts';
import { type ChatInfo, type JobStore, type MessagePatch, type NewResume, processJob, type ToolRequest, type ToolRunner } from '../src/job.ts';
import { type ResumeStore, resumeTick } from '../src/resumes.ts';

const claude1: EngineProfile = { id: 'claude-1', tool: 'claude', label: 'Claude (compte 1)', ready: true, models: [] };
const claude2: EngineProfile = { id: 'claude-2', tool: 'claude', label: 'Claude (compte 2)', ready: true, models: [] };

const NOW = Date.parse('2026-12-09T10:00:00Z');
const MIN = 60_000;
const WEEK_MIN = 3 * 24 * 60;

const reading = (profile_id: string, used_pct: number | null, resetsInMin = 180, window = 'five_hour'): QuotaReading => ({
  id: 'q',
  owner_id: 'u',
  engine_id: 'e',
  profile_id,
  tool: 'claude',
  window,
  label: window,
  status: null,
  used_pct,
  resets_at: new Date(NOW + resetsInMin * MIN).toISOString(),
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

/** Une demande en cours sur Claude 1. `urgence` : son heure de fin (null = jusqu'à l'arrêt), ou absente = mode normal. */
function setup(readings: QuotaReading[], urgence: ClaudeUrgence | null = { until: null }) {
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
  const clock = { now: NOW };
  const deps = {
    store,
    profiles: () => [claude1, claude2],
    workspace: () => '/tmp/x',
    now: () => clock.now,
    flushEveryMs: 0,
    quotas: () => Promise.resolve(readings),
    refreshQuotas: () => Promise.resolve(),
    scheduleResume: (r: NewResume) => (scheduled.push(r), Promise.resolve(true)),
    switchSettings: () => effectiveSwitchSettings(urgence, clock.now),
  };
  return { job: history[3], updates, scheduled, deps, clock };
}

/** Chaque lancement reçoit ses évènements ; sans « final », la session attend d'être arrêtée par le moteur. */
function runner(calls: ToolRequest[], ...runs: ((req: ToolRequest) => ToolEvent[])[]): ToolRunner {
  return async (req) => {
    calls.push(req);
    const events = runs[Math.min(calls.length, runs.length) - 1](req);
    for (const e of events) req.onEvent(e);
    if (events.some((e) => e.kind === 'final')) return {};
    await new Promise<void>((resolve) => (req.signal.aborted ? resolve() : req.signal.addEventListener('abort', () => resolve(), { once: true })));
    return { error: 'arrêté' };
  };
}

const done = (text = 'Voilà'): ToolEvent => ({ kind: 'final', text });
const limit = (usedPct: number | null, status: 'allowed_warning' | 'rejected' = 'allowed_warning', window: 'five_hour' | 'seven_day' = 'five_hour'): ToolEvent => ({
  kind: 'limit',
  window,
  status,
  usedPct,
  resetsAt: new Date(NOW + (window === 'five_hour' ? 180 : WEEK_MIN) * MIN).toISOString(),
});
const refusal: ToolEvent = { kind: 'final', text: '', error: 'Claude AI usage limit reached' };

const run = (t: ReturnType<typeof setup>, runTool: ToolRunner) => processJob(t.job, { ...t.deps, runTool }, new AbortController().signal);

Deno.test('urgence : à 90, 95 ou 99 % on ne change pas de compte, ni au départ ni pendant la réponse', async () => {
  for (const pct of [90, 95, 99]) {
    for (const window of ['five_hour', 'seven_day'] as const) {
      const t = setup([reading('claude-1', pct, window === 'five_hour' ? 180 : WEEK_MIN, window), reading('claude-2', 10)]);
      const calls: ToolRequest[] = [];
      assertEquals(await run(t, runner(calls, () => [limit(pct, 'allowed_warning', window), done()])), 'done');
      assertEquals(calls.map((c) => c.profile.id), ['claude-1'], `${pct} % ${window}`);
      assertEquals(t.updates.some((u) => !!u.notice), false);
      assertEquals(t.scheduled, []);
    }
  }
});

Deno.test('urgence : un compte à 100 % (5 h ou semaine) est quitté dès le départ', async () => {
  for (const window of ['five_hour', 'seven_day'] as const) {
    const t = setup([reading('claude-1', 100, window === 'five_hour' ? 180 : WEEK_MIN, window), reading('claude-2', 99)]);
    const calls: ToolRequest[] = [];
    assertEquals(await run(t, runner(calls, () => [done()])), 'done');
    assertEquals(calls.map((c) => c.profile.id), ['claude-2']);
  }
});

Deno.test('urgence : refus en pleine réponse → l’autre compte continue, le texte déjà reçu est gardé', async () => {
  const t = setup([reading('claude-1', 99), reading('claude-2', 99)]);
  const calls: ToolRequest[] = [];
  const runTool = runner(calls, () => [{ kind: 'delta', text: 'Début du travail' }, limit(null, 'rejected'), refusal], () => [done('Fin du travail')]);
  assertEquals(await run(t, runTool), 'done');
  assertEquals(calls.map((c) => c.profile.id), ['claude-1', 'claude-2']);
  assertStringIncludes(calls[1].prompt, 'Début du travail');
  const last = t.updates.at(-1)!;
  assertEquals(last.status, 'done');
  assertStringIncludes(String(last.content), 'Début du travail');
  assertStringIncludes(String(last.content), 'Fin du travail');
});

Deno.test('urgence : tous les comptes pleins → une seule reprise, rien n’est lancé', async () => {
  const t = setup([reading('claude-1', 100, 20), reading('claude-2', 100, 180)]);
  const calls: ToolRequest[] = [];
  assertEquals(await run(t, runner(calls, () => [done()])), 'scheduled');
  assertEquals(calls.length, 0);
  assertEquals(t.scheduled.map((s) => [s.profile_id, s.prevue_a]), [['claude-1', new Date(NOW + 21 * MIN).toISOString()]]);
});

Deno.test('urgence : les deux comptes refusent → pas d’allers-retours, une reprise et aucun échec', async () => {
  const t = setup([reading('claude-1', 99, 20), reading('claude-2', 99, 180)]);
  const calls: ToolRequest[] = [];
  const runTool = runner(calls, () => [{ kind: 'delta', text: 'Travail' }, limit(null, 'rejected'), refusal]);
  assertEquals(await run(t, runTool), 'scheduled');
  assertEquals(calls.map((c) => c.profile.id), ['claude-1', 'claude-2']);
  assertEquals(t.scheduled.length, 1);
  assertEquals(t.updates.some((u) => u.status === 'error'), false);
  assertStringIncludes(String(t.updates.at(-1)?.content), 'Travail');
});

Deno.test('urgence terminée pendant une réponse : les seuils normaux s’appliquent tout de suite', async () => {
  const t = setup([reading('claude-1', 60), reading('claude-2', 20)], { until: NOW + 60 * MIN });
  const calls: ToolRequest[] = [];
  const runTool = runner(
    calls,
    () => {
      t.clock.now = NOW + 61 * MIN;
      return [{ kind: 'delta', text: 'Début du travail' }, limit(92)];
    },
    () => [done('Suite')],
  );
  assertEquals(await run(t, runTool), 'done');
  assertEquals(calls.map((c) => c.profile.id), ['claude-1', 'claude-2']);
});

Deno.test('urgence : sans elle, le mode normal bascule toujours à 90 %', async () => {
  for (const urgence of [null, { until: NOW - MIN }]) {
    const t = setup([reading('claude-1', 90), reading('claude-2', 20)], urgence);
    const calls: ToolRequest[] = [];
    assertEquals(await run(t, runner(calls, () => [done()])), 'done');
    assertEquals(calls.map((c) => c.profile.id), ['claude-2']);
  }
});

Deno.test('urgence activée avec une reprise en attente : relancée à la vérification suivante si un compte est sous 100 %', async () => {
  const resume: ScheduledResume = {
    id: 'r1', owner_id: 'u', engine_id: 'engine-1', chat_id: 'c', task_id: null, profile_id: 'claude-1', etat: 'a_faire', raison: '',
    prevue_a: new Date(NOW + 180 * MIN).toISOString(), created_at: new Date(NOW - 10 * MIN).toISOString(), updated_at: '',
  };
  const launched: string[] = [];
  let claimed = false;
  const store: ResumeStore = {
    schedule: () => Promise.resolve(false),
    due: () => Promise.resolve([]),
    upcoming: () => Promise.resolve(claimed ? [] : [resume]),
    relaunchedEarly: () => Promise.resolve(false),
    claim: () => Promise.resolve(claimed ? false : (claimed = true)),
    release: () => Promise.resolve(),
  };
  const deps = {
    store,
    profiles: () => [claude1, claude2],
    relaunch: (_r: ScheduledResume, profileId: string) => (launched.push(profileId), Promise.resolve()),
    log: () => {},
    now: () => NOW,
    // Une reprise avancée exige des mesures récentes des deux fenêtres (garde-fou existant).
    quotas: () =>
      Promise.resolve([
        reading('claude-1', 96),
        reading('claude-1', 40, WEEK_MIN, 'seven_day'),
        reading('claude-2', 100),
        reading('claude-2', 40, WEEK_MIN, 'seven_day'),
      ]),
  };
  assertEquals(await resumeTick({ ...deps, settings: () => CLAUDE_SWITCH_SETTINGS }), 0);
  assertEquals(await resumeTick({ ...deps, settings: () => effectiveSwitchSettings({ until: null }, NOW) }), 1);
  assertEquals(await resumeTick({ ...deps, settings: () => effectiveSwitchSettings({ until: null }, NOW) }), 0);
  assertEquals(launched, ['claude-1']);
});

Deno.test('lecture du choix : urgence active, expirée à la lecture suivante, colonnes absentes, erreur de lecture', async () => {
  let clock = NOW;
  let row: Record<string, unknown> | 'panne' = {
    owner_id: 'u', focus_profile_id: null, focus_until: null, urgence_active: true, urgence_until: new Date(NOW + 60 * MIN).toISOString(),
  };
  const source = createFocusSource({
    read: () => (row === 'panne' ? Promise.reject(new Error('base en panne')) : Promise.resolve(row as { owner_id: string; focus_profile_id: string | null; focus_until: string | null })),
    clear: () => Promise.resolve(),
    now: () => clock,
    ttlMs: 0,
  });
  await source.get();
  assertEquals(source.urgence(), { until: NOW + 60 * MIN });
  // La fin est vérifiée à chaque décision, même sans nouvelle lecture.
  clock = NOW + 61 * MIN;
  assertEquals(source.urgence(), null);
  clock = NOW;
  // Migration pas encore appliquée : le focus marche toujours, pas d'urgence.
  row = { owner_id: 'u', focus_profile_id: 'claude-2', focus_until: null };
  assertEquals(await source.get(), { profileId: 'claude-2', until: null });
  assertEquals(source.urgence(), null);
  row = 'panne';
  assertEquals(await source.get(), null);
  assertEquals(source.urgence(), null);
});
