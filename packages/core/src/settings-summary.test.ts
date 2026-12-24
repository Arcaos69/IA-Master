import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Engine, EngineProfile } from './database.ts';
import {
  githubSummary,
  isSettingsSection,
  modelsSummary,
  notificationsSummary,
  serverState,
  serverSummary,
  settingsTodos,
} from './settings-summary.ts';

const now = Date.parse('2026-07-01T12:00:00Z');
const claude = (id: string, ready = true): EngineProfile => ({ id, tool: 'claude', label: id, ready, models: [] });
const engine = (id: string, online: boolean, profiles: EngineProfile[] = [], kind: Engine['kind'] = 'server'): Engine => ({
  id,
  owner_id: 'u',
  name: id,
  kind,
  platform: 'linux',
  version: '1',
  profiles,
  last_seen_at: new Date(online ? now : now - 3_600_000).toISOString(),
  created_at: new Date(now).toISOString(),
});

test('serveur en ligne : comptes Claude comptés, rien à régler', () => {
  const gemini: EngineProfile = { id: 'g', tool: 'antigravity', label: 'Gemini', ready: false, models: [] };
  const state = serverState([engine('s', true, [claude('Claude 1'), claude('Claude 2'), gemini])], now);
  assert.equal(serverSummary(state), 'En ligne · 2 comptes Claude connectés');
  assert.deepEqual(settingsTodos(state, null), []);
});

test('serveur hors ligne', () => {
  const state = serverState([engine('s', false, [claude('Claude 1')])], now);
  assert.equal(serverSummary(state), 'Hors ligne');
  assert.deepEqual(settingsTodos(state, null).map((t) => t.section), ['serveur']);
});

test('inconnu : aucun résumé, aucun problème annoncé', () => {
  const state = serverState(null, now);
  assert.equal(serverSummary(state), null);
  assert.equal(modelsSummary(undefined, null), null);
  assert.equal(modelsSummary([], undefined), null);
  assert.equal(githubSummary(null), null);
  assert.equal(notificationsSummary(null), null);
  assert.deepEqual(settingsTodos(state, null), []);
});

test('ancien serveur remplacé : ignoré', () => {
  const state = serverState([engine('vieux', false, [claude('x', false)]), engine('neuf', true, [claude('Claude 1')])], now);
  assert.equal(serverSummary(state), 'En ligne · 1 compte Claude connecté');
  assert.deepEqual(settingsTodos(state, null), []);
});

test('sans serveur : un PC seul n’est pas un problème', () => {
  const state = serverState([engine('pc', false, [], 'pc')], now);
  assert.equal(serverSummary(state), 'Aucun serveur installé');
  assert.deepEqual(settingsTodos(state, null), []);
});

test('compte déconnecté', () => {
  const state = serverState([engine('s', true, [claude('Claude 1'), claude('Claude 2', false)])], now);
  assert.deepEqual(settingsTodos(state, null), [
    { key: 's:Claude 2', section: 'serveur', label: 'Claude 2 : compte non connecté' },
  ]);
});

test('GitHub expiré', () => {
  const expired = { connected: true, expired: true, login: 'moi' };
  assert.equal(githubSummary(expired), 'Connexion expirée');
  assert.deepEqual(settingsTodos({ kind: 'unknown' }, expired).map((t) => t.section), ['github']);
  assert.equal(githubSummary({ connected: true, expired: false, login: 'moi' }), 'Connecté · moi');
  assert.equal(githubSummary({ connected: false }), 'Non connecté');
});

test('modèles : réglage par défaut et aucune IA', () => {
  assert.equal(modelsSummary([claude('Claude 1')], null), 'Master : Claude Opus · Chantiers : Claude Sonnet');
  assert.equal(modelsSummary([], null), 'Master : aucune IA prête · Chantiers : aucune IA prête');
});

test('rubriques connues seulement', () => {
  assert.equal(isSettingsSection('serveur'), true);
  assert.equal(isSettingsSection('inconnue'), false);
  assert.equal(isSettingsSection(undefined), false);
});
