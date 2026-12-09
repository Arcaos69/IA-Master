import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { CLAUDE_KIT_FILES, kitInstallPrompt } from './kit.ts';

const repo = new URL('../../../', import.meta.url);

test('le kit reprend exactement les fichiers du dépôt IA-Master', () => {
  for (const path of ['.claude/settings.json', '.claude/agents/deep-worker.md']) {
    const kit = CLAUDE_KIT_FILES.find((f) => f.path === path);
    assert.equal(kit?.content, readFileSync(new URL(path, repo), 'utf8'), path);
  }
  const settings = JSON.parse(CLAUDE_KIT_FILES[0].content);
  assert.equal(settings.model, 'sonnet');
  assert.equal(settings.advisorModel, 'opus');
  assert.match(CLAUDE_KIT_FILES.find((f) => f.path.endsWith('explorateur.md'))!.content, /model: haiku/);
});

test('le prompt d’installation contient chaque fichier', () => {
  const prompt = kitInstallPrompt();
  for (const f of CLAUDE_KIT_FILES) assert.ok(prompt.includes(`### ${f.path}`));
  assert.match(prompt, /un seul commit/);
});
