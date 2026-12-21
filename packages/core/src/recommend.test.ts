import assert from 'node:assert/strict';
import { test } from 'node:test';

import { recommend, type UserAccess } from './recommend.ts';

const antoine: UserAccess = { subscriptions: ['anthropic', 'google'], apiKeys: [], monthlyBudgetUsd: 0 };

test('code : Claude Opus par le connecteur', () => {
  const [first] = recommend({ kind: 'code' }, antoine);
  assert.equal(first.model.id, 'claude-opus-5-6');
  assert.equal(first.route.channel, 'subscription_mcp');
  assert.equal(first.reason, 'Excellent en code, par ton abonnement, via le connecteur.');
});

test('recherche : Gemini (recherche Google intégrée) devant Claude', () => {
  const [first] = recommend({ kind: 'research' }, antoine);
  assert.equal(first.model.id, 'gemini-4-hydrogen');
  assert.equal(first.route.channel, 'manual');
});

test('image : jamais un modèle sans génération d’images', () => {
  const list = recommend({ kind: 'image' }, antoine);
  assert.ok(list.length > 0);
  assert.ok(list.every((r) => r.model.strengths.image > 0));
  assert.equal(list[0].model.id, 'gemini-4-hydrogen');
});

test('budget à 0 € : aucun accès payant, Fable écarté', () => {
  const list = recommend({ kind: 'code' }, { ...antoine, apiKeys: ['anthropic'] });
  assert.ok(list.every((r) => r.route.cost !== 'paid'));
  assert.ok(!list.some((r) => r.model.id === 'claude-fable-5-2'));
});

test('avec un budget et une clé, Fable devient possible', () => {
  const list = recommend({ kind: 'code' }, { ...antoine, apiKeys: ['anthropic'], monthlyBudgetUsd: 20 });
  assert.ok(list.some((r) => r.model.id === 'claude-fable-5-2' && r.route.cost === 'paid'));
});

test('données sensibles : pas d’accès gratuit qui entraîne sur les données', () => {
  const list = recommend({ kind: 'translation', sensitive: true }, { ...antoine, apiKeys: ['google'] });
  assert.ok(list.every((r) => !r.route.trainsOnData));
  assert.ok(!list.some((r) => r.model.id === 'mistral-le-chat'));
});

test('gros contexte : l’API Gemini gratuite passe devant l’app limitée à 128k', () => {
  const list = recommend({ kind: 'document_analysis', contextK: 500 }, { ...antoine, apiKeys: ['google'] });
  assert.ok(list.length > 0);
  assert.ok(list.every((r) => r.route.contextK >= 500));
  assert.equal(list[0].model.provider, 'google');
});

test('les avis 👎 répétés font descendre un modèle', () => {
  const before = recommend({ kind: 'writing' }, antoine);
  assert.equal(before[0].model.id, 'claude-opus-5-6');
  const after = recommend(
    { kind: 'writing', feedback: { 'claude-opus-5-6': { up: 0, down: 6 } } },
    antoine,
  );
  assert.notEqual(after[0].model.id, 'claude-opus-5-6');
  assert.match(after.find((r) => r.model.id === 'claude-opus-5-6')!.reason, /mitigés/);
});

test('les avis enregistrés sous l’ancien identifiant 5.5 comptent pour le 5.6', () => {
  const after = recommend(
    { kind: 'writing', feedback: { 'claude-opus-5-5': { up: 0, down: 6 } } },
    antoine,
  );
  assert.notEqual(after[0].model.id, 'claude-opus-5-6');
  assert.match(after.find((r) => r.model.id === 'claude-opus-5-6')!.reason, /mitigés/);
  // Les avis ancien + nouvel identifiant s'additionnent.
  const mixed = recommend(
    { kind: 'writing', feedback: { 'claude-opus-5-5': { up: 0, down: 3 }, 'claude-opus-5-6': { up: 0, down: 3 } } },
    antoine,
  );
  assert.notEqual(mixed[0].model.id, 'claude-opus-5-6');
});

test('anciens identifiants : findModel retrouve le 5.6, le catalogue n’a pas de doublon', async () => {
  const { findModel, MODEL_CATALOG } = await import('./models.ts');
  assert.equal(findModel('claude-opus-5-5')?.id, 'claude-opus-5-6');
  assert.equal(findModel('claude-sonnet-5-5')?.id, 'claude-sonnet-5-6');
  assert.equal(findModel('claude-opus-5-6')?.label, 'Claude Opus 5.6');
  assert.equal(findModel('claude-haiku-5-5')?.id, 'claude-haiku-5-5');
  assert.equal(findModel('constructor'), undefined);
  assert.ok(!MODEL_CATALOG.some((m) => /-5-5$/.test(m.id) && /opus|sonnet/.test(m.id)));
});

test('sans aucun abonnement ni clé : seule l’app gratuite reste', () => {
  const list = recommend({ kind: 'writing' }, { subscriptions: [], apiKeys: [], monthlyBudgetUsd: 0 });
  assert.deepEqual(
    list.map((r) => r.model.id),
    ['mistral-le-chat'],
  );
});

test('filtre par canal : options de lancement direct par API', () => {
  const list = recommend({ kind: 'code', channels: ['api'] }, { ...antoine, apiKeys: ['google'] });
  assert.ok(list.length > 0);
  assert.ok(list.every((r) => r.route.channel === 'api' && r.route.apiModel));
});

test('coût estimé : payant facturé, gratuit à 0', async () => {
  const { estimateCostUsd, findModel } = await import('./models.ts');
  const opusApi = findModel('claude-opus-5-6')!.routes.find((r) => r.channel === 'api')!;
  assert.equal(estimateCostUsd(opusApi, 1_000_000, 100_000), 6);
  const flash = findModel('gemini-3.8-flash')!.routes[0];
  assert.equal(estimateCostUsd(flash, 1_000_000, 1_000_000), 0);
});

test('moteur local en ligne : Claude Opus directement dans IA Master', () => {
  const [first] = recommend({ kind: 'code' }, { ...antoine, engineTools: ['claude', 'antigravity'] });
  assert.equal(first.model.id, 'claude-opus-5-6');
  assert.equal(first.route.channel, 'local_engine');
  assert.equal(first.route.engineModel, 'opus');
  assert.equal(first.reason, 'Excellent en code, par ton abonnement, directement dans IA Master.');
});

test('moteur local : Gemini par Antigravity seulement si l’outil est prêt', () => {
  const sans = recommend({ kind: 'research', channels: ['local_engine'] }, { ...antoine, engineTools: ['claude'] });
  assert.ok(sans.every((r) => r.model.provider === 'anthropic'));
  const avec = recommend({ kind: 'research', channels: ['local_engine'] }, { ...antoine, engineTools: ['antigravity'] });
  assert.equal(avec[0].model.id, 'gemini-4-hydrogen');
  assert.equal(avec[0].route.engineTool, 'antigravity');
});

test('moteur hors ligne : aucun accès par le moteur', () => {
  const list = recommend({ kind: 'code' }, antoine);
  assert.ok(list.every((r) => r.route.channel !== 'local_engine'));
});
