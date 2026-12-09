import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  chatTitleFrom,
  defaultChoice,
  isEngineOnline,
  listTargets,
  profileDetail,
  shortModelLabel,
  shortProfileLabel,
} from './chat.ts';
import type { Engine } from './database.ts';
import { MODEL_CATALOG } from './models.ts';

const now = Date.parse('2026-12-08T10:00:00Z');
const ago = (s: number) => new Date(now - s * 1000).toISOString();

const claude = (id: string, ready = true) => ({
  id,
  tool: 'claude' as const,
  label: id,
  ready,
  models: [
    { id: 'opus', label: 'Opus' },
    { id: 'sonnet', label: 'Sonnet' },
  ],
});
const gemini = { id: 'antigravity', tool: 'antigravity' as const, label: 'Gemini', ready: true, models: [{ id: '', label: 'Par défaut' }] };

const engine = (id: string, seenSecondsAgo: number, profiles: Engine['profiles']): Engine => ({
  id,
  owner_id: 'u',
  name: id,
  kind: 'pc',
  platform: 'windows',
  version: '1',
  profiles,
  last_seen_at: ago(seenSecondsAgo),
  created_at: ago(1000),
});

test('moteur en ligne pendant 90 s après sa dernière présence', () => {
  assert.equal(isEngineOnline({ last_seen_at: ago(30) }, now), true);
  assert.equal(isEngineOnline({ last_seen_at: ago(120) }, now), false);
  assert.equal(isEngineOnline({ last_seen_at: 'n’importe quoi' }, now), false);
});

test('IA disponibles : profils prêts, moteurs en ligne d’abord, chaque compte une seule fois', () => {
  const targets = listTargets(
    [
      engine('vieux-pc', 600, [claude('claude-1'), claude('claude-3')]),
      engine('pc', 10, [claude('claude-1'), claude('claude-2', false), gemini]),
      engine('pc-bis', 20, [claude('claude-1'), gemini]),
    ],
    now,
  );
  assert.deepEqual(
    targets.map((t) => `${t.engineName}/${t.profile.id}/${t.online}`),
    ['pc/claude-1/true', 'pc/antigravity/true', 'vieux-pc/claude-3/false'],
  );
});

test('IA disponibles : un serveur en ligne passe avant un PC plus récent, hors ligne il passe après', () => {
  const server = { ...engine('serveur', 60, [claude('claude-1'), gemini]), kind: 'server' as const };
  const pc = engine('pc', 5, [claude('claude-1')]);
  assert.deepEqual(
    listTargets([pc, server], now).map((t) => `${t.engineName}/${t.profile.id}`),
    ['serveur/claude-1', 'serveur/antigravity'],
  );
  const offline = { ...server, last_seen_at: ago(900) };
  assert.deepEqual(
    listTargets([pc, offline], now).map((t) => `${t.engineName}/${t.profile.id}/${t.online}`),
    ['pc/claude-1/true', 'serveur/antigravity/false'],
  );
});

test('noms courts des comptes et des modèles', () => {
  assert.equal(shortProfileLabel('Claude (compte 1) · antoine@example.com'), 'Claude 1');
  assert.equal(shortProfileLabel('Claude (compte 2)'), 'Claude 2');
  assert.equal(shortProfileLabel('Gemini (Google AI Plus, via Antigravity)'), 'Gemini');
  assert.equal(shortProfileLabel('Autre outil'), 'Autre outil');
  assert.equal(profileDetail('Claude (compte 1) · antoine@example.com'), 'antoine@example.com');
  assert.equal(profileDetail('Gemini'), null);
  assert.equal(shortModelLabel('Claude Opus'), 'Opus');
  assert.equal(shortModelLabel('Modèle par défaut'), 'Par défaut');
});

test('choix par défaut : dernier utilisé, sinon conseillé, sinon premier en ligne', () => {
  const targets = listTargets([engine('pc', 10, [claude('claude-1'), claude('claude-2'), gemini])], now);
  const prev = defaultChoice(targets, { engineId: 'pc', profileId: 'claude-2', model: 'opus' });
  assert.equal(prev?.target.profile.id, 'claude-2');
  assert.equal(prev?.model, 'opus');

  const geminiRoute = MODEL_CATALOG.find((m) => m.id === 'gemini-4-hydrogen')!.routes.find((r) => r.channel === 'local_engine');
  const reco = defaultChoice(targets, undefined, geminiRoute);
  assert.equal(reco?.target.profile.id, 'antigravity');
  assert.equal(reco?.model, '');

  const sonnetRoute = MODEL_CATALOG.find((m) => m.id === 'claude-sonnet-5-5')!.routes.find((r) => r.channel === 'local_engine');
  assert.equal(defaultChoice(targets, undefined, sonnetRoute)?.model, 'sonnet');

  const first = defaultChoice(targets, { profileId: 'disparu' });
  assert.equal(first?.target.profile.id, 'claude-1');
  assert.equal(first?.model, 'opus');
  assert.equal(defaultChoice([]), null);
});

test('titre tiré du premier message', () => {
  assert.equal(chatTitleFrom('  Salut   toi \n ça va ? '), 'Salut toi ça va ?');
  assert.equal(chatTitleFrom(''), 'Nouvelle discussion');
  assert.equal(chatTitleFrom('a'.repeat(100)).length, 60);
});
