import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Project, Task } from './database.ts';
import { fixtureProject, fixtureTask } from './fixtures.ts';
import { buildPilotContext, PROMPT_FENCE, splitCodeBlocks } from './pilot.ts';

const project: Project = fixtureProject();
const task: Task = fixtureTask({ status: 'in_progress' });

test('le contexte de pilotage donne le rôle, le format des prompts, le dépôt et la partie', () => {
  const text = buildPilotContext({ project, tasks: [task], task });
  assert.match(text, /chef de chantier/);
  assert.match(text, new RegExp(`langage « ${PROMPT_FENCE} »`));
  assert.match(text, /Verdict : OK/);
  assert.match(text, /github\.com\/antoine\/recettes/);
  assert.match(text, /# Partie pilotée : Écran de connexion/);
  assert.match(text, /Colonne : En cours/);
  assert.match(text, /\.claude\/agents\/explorateur\.md/);
  assert.doesNotMatch(buildPilotContext({ project: { ...project, claude_kit: false }, tasks: [task], task }), /<kit>/);
});

test('le contexte de pilotage dit où est le code, en lecture seule, sans commit ni push', () => {
  const text = buildPilotContext({ project, tasks: [task], task });
  assert.match(text, /dossier « depot\/ »/);
  assert.match(text, /Read, Grep et Glob/);
  assert.match(text, /lecture seule/);
  assert.match(text, /ni commit ni push/);
  assert.match(text, /connecter GitHub dans Réglages/);
  // Sans dépôt renseigné, le pilote n'est pas envoyé chercher un dossier qui n'existera pas.
  const without = buildPilotContext({ project: { ...project, repo_url: '' }, tasks: [task], task });
  assert.doesNotMatch(without, /depot\//);
  assert.match(without, /Pas de dépôt GitHub renseigné/);
});

test('découpage des blocs de code', () => {
  const parts = splitCodeBlocks('Voici le prompt :\n\n```prompt\nFais ceci.\nPuis cela.\n```\n\nBon courage.');
  assert.deepEqual(parts, [
    { kind: 'text', text: 'Voici le prompt :' },
    { kind: 'code', lang: 'prompt', text: 'Fais ceci.\nPuis cela.' },
    { kind: 'text', text: 'Bon courage.' },
  ]);
  // Bloc encore ouvert pendant que la réponse s'écrit.
  assert.deepEqual(splitCodeBlocks('Début\n```ts\nconst a = 1;'), [
    { kind: 'text', text: 'Début' },
    { kind: 'code', lang: 'ts', text: 'const a = 1;' },
  ]);
  assert.deepEqual(splitCodeBlocks('Sans code.'), [{ kind: 'text', text: 'Sans code.' }]);
});
