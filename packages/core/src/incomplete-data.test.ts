// L'écran Agents ne doit jamais planter à cause d'un chantier aux données incomplètes (champs absents, nuls ou dates
// illisibles), ni d'un chantier sans compte.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { buildCards, buildStage, buildTimeline, originalPrompt, queueReasons, reportSummary, type AgentInput } from './agents.ts';
import { estimateFinish, explainShift, historySamples, type EstimateSnapshot } from './estimate.ts';

const NOW = new Date(2026, 11, 15, 14, 0, 0).getTime();
const DATE = new Date(NOW - 60_000).toISOString();

const complete = {
  id: 't1', project_id: 'p1', title: 'Un chantier', run_state: 'running', attempt: 1, attention: '', last_report: '',
  prompt: 'fais', pr_number: null, pr_url: '', depends_on: null, queued_at: DATE, finished_at: null, paused_at: null,
  created_at: DATE, updated_at: DATE,
};

const without = (...keys: string[]) => Object.fromEntries(Object.entries(complete).filter(([k]) => !keys.includes(k)));
const each = (value: unknown, ...keys: string[]) => Object.fromEntries(keys.map((k) => [k, value]));
const DATES = ['created_at', 'updated_at', 'queued_at', 'finished_at'];
const TEXTS = ['title', 'attention', 'last_report', 'prompt', 'pr_url'];

const VARIANTS: Record<string, object> = {
  'dates absentes': without(...DATES),
  'dates nulles': { ...complete, ...each(null, ...DATES) },
  'dates illisibles': { ...complete, ...each('pas une date', ...DATES) },
  'textes nuls': { ...complete, ...each(null, ...TEXTS) },
  'textes absents': without(...TEXTS),
  'tentative absente': without('attempt'),
  'tentative nulle': { ...complete, attempt: null },
};

const snapshot = (e: NonNullable<ReturnType<typeof estimateFinish>>): EstimateSnapshot => ({
  finishAt: e.finishAt, remaining: e.remaining, resumeAt: e.resumeAt, corrections: e.corrections,
});

for (const [name, task] of Object.entries(VARIANTS)) {
  for (const run_state of ['queued', 'running', 'reported', 'merging', 'failed', 'merged']) {
    test(`chantier incomplet (${name}, ${run_state}) : rien ne plante, l’heure de fin reste un nombre`, () => {
      // Deux chantiers : les tris comparent leurs champs. Aucun message : aucun compte.
      const tasks = [{ ...task, run_state }, { ...task, id: 't2', depends_on: 't1', run_state }];
      const input = { tasks, projects: [], chats: [], messages: [] } as unknown as AgentInput;
      const cards = buildCards(input, { now: NOW });
      buildStage(cards);
      for (const t of input.tasks) {
        buildTimeline(t, input);
        originalPrompt(t, input);
        reportSummary(t.last_report);
      }
      queueReasons(cards, input.tasks, { engines: [], resumes: [], now: NOW, maxParallel: 1, running: 0, focusProfileId: null });
      historySamples(input, NOW);
      const e = estimateFinish({ cards, history: [], readings: [], now: NOW });
      if (!e) return;
      for (const value of [e.finishAt, e.low, e.high]) assert.ok(Number.isFinite(value), `heure illisible : ${value}`);
      assert.equal(explainShift(snapshot(e), snapshot(e)), null);
    });
  }
}

test('message de travail sans date ni compte : les cartes se construisent', () => {
  const chats = [{ id: 'c1', kind: 'worker', task_id: 't1', project_id: 'p1' }];
  const message = { chat_id: 'c1', role: 'assistant', status: 'running', content: null, usage: null };
  const input = { tasks: [complete], projects: [], chats, messages: [{ ...message, id: 'm1' }, { ...message, id: 'm2' }] } as unknown as AgentInput;
  const [card] = buildCards(input, { now: NOW });
  assert.equal(card.account, null);
  assert.ok(Number.isFinite(card.elapsedMs));
  buildTimeline(input.tasks[0], input);
});

// L'écran compare deux estimations PENDANT son rendu : une explication sans fin donne une boucle (erreur React 301).
test('explainShift : une heure illisible n’explique rien', () => {
  const snap = (finishAt: number): EstimateSnapshot => ({ finishAt, remaining: 1, resumeAt: null, corrections: [] });
  for (const bad of [NaN, Infinity]) {
    assert.equal(explainShift(snap(bad), snap(bad)), null);
    assert.equal(explainShift(snap(NOW), snap(bad)), null);
    assert.equal(explainShift(snap(bad), snap(NOW)), null);
  }
});
