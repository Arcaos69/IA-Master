import assert from 'node:assert/strict';
import { test } from 'node:test';

import { API_TOOLS, ENGINE_TOOLS, isApiTool } from './domain.ts';
import { FREE_AI_CATALOG } from './free-ai.ts';

test('catalogue : Groq et OpenRouter disponibles, Mistral et Copilot bientôt', () => {
  assert.deepEqual(
    FREE_AI_CATALOG.map((a) => [a.id, a.status]),
    [
      ['groq', 'disponible'],
      ['openrouter', 'disponible'],
      ['mistral', 'bientôt'],
      ['copilot', 'bientôt'],
    ],
  );
});

test('catalogue : chaque IA a un nom, une spécialité, un accès gratuit et un lien https', () => {
  for (const a of FREE_AI_CATALOG) {
    assert.ok(a.name && a.specialty && a.freeAccess, a.id);
    assert.match(a.url, /^https:\/\//);
  }
});

test('les IA disponibles sont exactement les outils à clé que le moteur sait lancer', () => {
  assert.deepEqual(
    FREE_AI_CATALOG.filter((a) => a.status === 'disponible').map((a) => a.id),
    [...API_TOOLS],
  );
  for (const tool of API_TOOLS) assert.ok((ENGINE_TOOLS as readonly string[]).includes(tool));
  assert.equal(isApiTool('claude'), false);
  assert.equal(isApiTool('antigravity'), false);
  assert.equal(isApiTool(undefined), false);
});
