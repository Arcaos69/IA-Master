// Choix initial du Master : le choix enregistré fixe l'outil et le modèle, le compte Claude suit les quotas.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { claudeAccountNote, masterInitialChoice } from './ai-roles.ts';
import { listTargets } from './chat.ts';
import type { Engine, QuotaReading } from './database.ts';

const T0 = Date.parse('2026-12-08T10:00:00Z');
const models = [
  { id: 'opus', label: 'Claude Opus' },
  { id: 'sonnet', label: 'Claude Sonnet' },
];
const claude = (id: string) => ({ id, tool: 'claude' as const, label: id, ready: true, models });
const groq = { id: 'groq', tool: 'groq' as const, label: 'Groq', ready: true, models: [{ id: 'gpt-oss', label: 'GPT-OSS' }] };
const engine = (id: string, seenSecondsAgo: number, profiles: Engine['profiles']): Engine => ({
  id,
  owner_id: 'u',
  name: id,
  kind: 'pc',
  platform: 'linux',
  version: '1',
  profiles,
  last_seen_at: new Date(T0 - seenSecondsAgo * 1000).toISOString(),
  created_at: new Date(T0).toISOString(),
});
const both = listTargets([engine('pc', 10, [claude('claude-1'), claude('claude-2'), groq])], T0);
const q = (profile_id: string, window: string, used_pct: number, resetInH: number): QuotaReading => ({
  id: 'q',
  owner_id: 'u',
  engine_id: 'pc',
  profile_id,
  tool: 'claude',
  window,
  label: window,
  status: null,
  used_pct,
  resets_at: new Date(T0 + resetInH * 3_600_000).toISOString(),
  source: 'officiel',
  measured_at: new Date(T0).toISOString(),
});
const savedC1 = { tool: 'claude' as const, profileId: 'claude-1', model: 'opus' };
const onC1 = { profile_id: 'claude-1', engine_id: 'pc' };
const pick = (c: ReturnType<typeof masterInitialChoice>) => [c?.target.profile.id, c?.model];
const accounts = [
  { id: 'claude-1', label: 'Claude 1' },
  { id: 'claude-2', label: 'Claude 2' },
];

test('Master : choix enregistré Claude 1 · Opus, Claude 1 à 99 % sur la semaine (3 jours) → Claude 2, Opus gardé', () => {
  const r = [q('claude-1', 'seven_day', 99, 72), q('claude-2', 'seven_day', 17, 100)];
  assert.deepEqual(pick(masterInitialChoice(both, onC1, savedC1, r, T0)), ['claude-2', 'opus']);
  assert.deepEqual(pick(masterInitialChoice(both, {}, savedC1, r, T0)), ['claude-2', 'opus']);
  // Même cas sans choix enregistré.
  assert.equal(masterInitialChoice(both, onC1, null, r, T0)?.target.profile.id, 'claude-2');
});

test('Master : petite différence → on reste sur le compte de la conversation', () => {
  const r = [q('claude-1', 'seven_day', 40, 100), q('claude-2', 'seven_day', 30, 90)];
  assert.equal(masterInitialChoice(both, onC1, savedC1, r, T0)?.target.profile.id, 'claude-1');
});

test('Master : sans mesure → compte enregistré ; un seul compte en ligne → celui-là', () => {
  assert.equal(masterInitialChoice(both, {}, { ...savedC1, profileId: 'claude-2' }, [], T0)?.target.profile.id, 'claude-2');
  const one = listTargets([engine('pc', 10, [claude('claude-1')]), engine('vieux', 900, [claude('claude-2')])], T0);
  const r = [q('claude-1', 'seven_day', 99, 72), q('claude-2', 'seven_day', 10, 100)];
  assert.equal(masterInitialChoice(one, {}, savedC1, r, T0)?.target.profile.id, 'claude-1');
});

test('Master : mode focus sur Claude 2 → Claude 2, même sans mesure ; Groq n’est pas touché', () => {
  const focus2 = { profileId: 'claude-2', until: null };
  assert.equal(masterInitialChoice(both, onC1, savedC1, [], T0, focus2)?.target.profile.id, 'claude-2');
  const r = [q('claude-1', 'seven_day', 10, 100), q('claude-2', 'seven_day', 60, 100)];
  assert.equal(masterInitialChoice(both, onC1, savedC1, r, T0, focus2)?.target.profile.id, 'claude-2');
  const saved = { tool: 'groq' as const, profileId: 'groq', model: 'gpt-oss' };
  assert.deepEqual(pick(masterInitialChoice(both, onC1, saved, r, T0, focus2)), ['groq', 'gpt-oss']);
});

test('Master : choix enregistré Groq → Groq, sans changement de compte', () => {
  const r = [q('claude-1', 'seven_day', 99, 72), q('claude-2', 'seven_day', 17, 100)];
  const saved = { tool: 'groq' as const, profileId: 'groq', model: 'gpt-oss' };
  assert.deepEqual(pick(masterInitialChoice(both, onC1, saved, r, T0)), ['groq', 'gpt-oss']);
});

test('Master : Claude 1 à 98 % sur la semaine, remise à zéro dans 10 h (sous le seuil de 99 %) → reste sur Claude 1 (voulu)', () => {
  // Ce qui reste serait perdu : on use le compte jusqu'à 99 %. Pas de changement ; la liste des comptes l'explique.
  const r = [q('claude-1', 'seven_day', 98, 10), q('claude-2', 'seven_day', 17, 100)];
  assert.equal(masterInitialChoice(both, onC1, savedC1, r, T0)?.target.profile.id, 'claude-1');
  assert.match(claudeAccountNote(r, accounts, 'claude-1', T0) ?? '', /^Claude 1 gardé : sa semaine se remet à zéro dans 10 h/);
});

test('note de la liste des comptes : un autre compte est presque au bout', () => {
  const r = [q('claude-1', 'seven_day', 99, 72), q('claude-2', 'seven_day', 17, 100)];
  assert.equal(claudeAccountNote(r, accounts, 'claude-2', T0), 'Claude 1 est presque au bout : Claude 2 a le plus de marge.');
  assert.equal(claudeAccountNote([], accounts, 'claude-2', T0), null);
});
