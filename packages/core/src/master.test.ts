import assert from 'node:assert/strict';
import { test } from 'node:test';

import { chatPath } from './chat.ts';
import { BLOCK_KINDS } from './master-blocks.ts';
import {
  buildMasterContext,
  buildMasterStateNote,
  buildWorkerContext,
  chatEffortFor,
  effortLabelFr,
  effortShortFr,
  ideaProposalMessage,
  masterEffort,
  MASTER_EFFORT,
  MASTER_MODEL,
  masterTitle,
  noteText,
  WORKER_CONTINUE_PROMPT,
  WORKER_EFFORT,
  WORKER_MODEL,
} from './master.ts';
import { fixtureNote, fixtureProject, fixtureTask } from './fixtures.ts';
import { parseMasterBlocks } from './master-blocks.ts';
import { parseQuestion } from './question.ts';

test('le Master tourne sur Opus en effort moyen, ses chantiers sur Sonnet', () => {
  assert.equal(MASTER_MODEL, 'opus');
  assert.equal(MASTER_EFFORT, 'medium');
  assert.equal(WORKER_MODEL, 'sonnet');
  assert.equal(masterTitle({ name: 'Recettes' }), 'Master · Recettes');
});

test('un niveau de réflexion choisi à la main gagne ; l’ancien « high » automatique ne compte pas comme un choix', () => {
  for (const kind of ['master', 'pilot'] as const) {
    assert.equal(chatEffortFor({ kind, effort: null }, 'opus'), 'medium');
    assert.equal(chatEffortFor({ kind, effort: 'high' }, 'opus'), 'medium');
    for (const effort of ['low', 'xhigh', 'max'] as const) assert.equal(chatEffortFor({ kind, effort }, 'opus'), effort);
  }
  assert.equal(chatEffortFor({ kind: 'free', effort: 'high' }, 'opus'), 'high');
  assert.equal(chatEffortFor({ kind: 'free', effort: null }, 'opus'), null);
  assert.equal(effortLabelFr('medium'), 'Réflexion moyenne');
  assert.equal(effortShortFr('medium'), 'Moyen');
  assert.equal(effortShortFr(masterEffort(null, 'opus')), 'Moyen');
  assert.equal(masterEffort({ effort: 'max' }, 'opus'), 'max');
});

test('Master et chantiers reçoivent la consigne de recherches ciblées', () => {
  const rule = /recherches ciblées, ne lis que les lignes utiles/;
  assert.match(buildMasterContext({ project: fixtureProject() }), rule);
  assert.match(buildWorkerContext({ project: fixtureProject(), task: fixtureTask() }), rule);
});

test('le contexte du Master donne le rôle, le format exact des six blocs et les règles', () => {
  const text = buildMasterContext({ project: fixtureProject(), tasks: [] });
  assert.match(text, /Tu es le Master du projet « Appli de recettes »/);
  assert.match(text, /LANCER toi-même/);
  for (const kind of BLOCK_KINDS) assert.match(text, new RegExp('```' + kind + '\\n'), `exemple du bloc ${kind}`);
  // Règles demandées par Antoine.
  assert.match(text, /Plusieurs chantiers travaillent en même temps/);
  assert.match(text, /lancent en parallèle, sans "apres"/);
  assert.match(text, /modifient les mêmes fichiers ou si l’un a besoin du résultat de l’autre/);
  assert.doesNotMatch(text, /Un seul chantier travaille/);
  assert.match(text, /consomme les crédits d’Antoine/);
  assert.match(text, /SEULEMENT après avoir relu le rapport/);
  assert.match(text, /crée tout de suite le ou les chantiers, en file/);
  assert.match(text, /Mets "apres" \(l’identifiant de l’autre\) seulement si/);
  assert.match(text, /Ne garde jamais un chantier à lancer plus tard dans la conversation/);
  assert.doesNotMatch(text, /lance le second après la fusion du premier/);
  assert.match(text, /Clé facultative « apres »/);
  assert.match(text, /« precedent »/);
  assert.match(text, /complet et autonome/);
  assert.match(text, /commandes de vérification RÉELLES/);
  assert.match(text, /en français/);
  assert.match(text, /Il ne pousse pas/);
  assert.match(text, /QUATRE accents graves/);
  // Le dépôt, le dossier du code, le kit, le projet.
  assert.match(text, /github\.com\/antoine\/recettes/);
  assert.match(text, /dossier « depot\/ »/);
  assert.match(text, /kit Claude Code d’Antoine/);
  assert.match(text, /sans advisor Opus ni sous-agents/);
  assert.match(text, /# Projet : Appli de recettes/);
  assert.match(text, /Gérer mes recettes/);
  assert.doesNotMatch(buildMasterContext({ project: fixtureProject({ claude_kit: false }), tasks: [] }), /kit Claude Code d’Antoine/);
  assert.match(buildMasterContext({ project: fixtureProject({ repo_url: '' }), tasks: [] }), /Aucun dépôt GitHub/);
});

test('les exemples du contexte sont de vrais blocs : ils passent l’analyse stricte', () => {
  const text = buildMasterContext({ project: fixtureProject(), tasks: [] });
  const blocks = parseMasterBlocks(text);
  // Un second exemple de chantier montre la clé « apres ».
  assert.deepEqual(blocks.map((b) => b.lang), ['chantier', 'chantier', ...BLOCK_KINDS.filter((k) => k !== 'chantier')]);
  for (const b of blocks) assert.ok(b.ok, `${b.lang} : ${b.ok ? '' : b.error}`);
  const withAfter = blocks.find((b) => b.ok && b.block.kind === 'chantier' && b.block.apres);
  assert.ok(withAfter?.ok && withAfter.block.kind === 'chantier' && withAfter.block.apres === '3f9a1c2b');
  const fixAfter = blocks.find((b) => b.ok && b.block.kind === 'corriger' && b.block.apres);
  assert.ok(fixAfter?.ok && fixAfter.block.kind === 'corriger' && fixAfter.block.apres === '53459871');
});

test('consignes : « corriger » accepte « apres », et le Master ne promet jamais une relance sans elle', () => {
  const text = buildMasterContext({ project: fixtureProject(), tasks: [] });
  assert.match(text, /- corriger : .*Clé facultative « apres »/);
  assert.match(text, /Ne promets jamais de relancer un chantier plus tard : utilise corriger avec "apres"\./);
});

test('état des chantiers : un chantier relancé « après » un autre l’affiche aussi en file', () => {
  const relaunched = fixtureTask({
    id: '1a5a53aa-1111-4222-8333-444455556666',
    title: 'À corriger',
    run_state: 'queued',
    attempt: 1,
    depends_on: '53459871-1111-4222-8333-444455556666',
  });
  const note = buildMasterStateNote({ project: fixtureProject(), chantiers: [relaunched] });
  assert.match(note, /\[1a5a53aa\] « À corriger » : .* · après \[53459871\] · tentative 1/);
});

test('les consignes du Master documentent le bloc reagir et la règle de réaction', () => {
  const text = buildMasterContext({ project: fixtureProject(), tasks: [] });
  const example = parseMasterBlocks(text).find((b) => b.ok && b.block.kind === 'reagir');
  assert.ok(example?.ok && example.block.kind === 'reagir' && example.block.emoji === '👍');
  assert.match(text, /Emojis permis : 👍 ✅ 👌 👀 🙏/);
  assert.match(text, /Au plus un bloc reagir par réponse/);
  assert.match(
    text,
    /Si le message d’Antoine est une simple information ou un remerciement, sans question, sans demande et sans décision à prendre, réponds UNIQUEMENT par un bloc reagir, sans aucun texte\. Jamais pour un rapport ou un événement automatique : ceux-là demandent un verdict ou une action\. Dans le doute, réponds normalement\./,
  );
});

test('les consignes du Master pour poser une question, et son exemple dans la forme attendue', () => {
  const text = buildMasterContext({ project: fixtureProject(), tasks: [] });
  assert.match(text, /Une seule question à la fois, toujours avec un bloc question/);
  assert.match(text, /sans lire le reste de la conversation/);
  assert.match(text, /aucun jargon/);
  assert.match(text, /ce qui est arrêté en attendant/);
  assert.match(text, /repose la question avec un nouveau bloc question/);
  assert.match(text, /Ne dis jamais que le travail continue/);
  assert.doesNotMatch(text, /2 questions/);
  const example = parseMasterBlocks(text).find((b) => b.ok && b.block.kind === 'question');
  assert.ok(example?.ok && example.block.kind === 'question');
  const parsed = parseQuestion(example.block.texte);
  assert.equal(parsed.choices.length, 2);
  assert.equal(parsed.choices.filter((c) => c.recommended).length, 1);
  assert.ok(parsed.why);
});

test('l’état des chantiers dit exactement où en est chacun', () => {
  const chantiers = [
    fixtureTask({ id: '3f9a1c2b-1111-4222-8333-444455556666', title: 'Connexion', run_state: 'running', attempt: 1, created_at: '2026-12-09T10:00:00Z' }),
    fixtureTask({
      id: '4a0b2d3c-1111-4222-8333-444455556666',
      title: 'Accueil',
      run_state: 'reported',
      attempt: 2,
      pr_number: 12,
      attention: 'Fusion refusée : tests en échec',
      created_at: '2026-12-09T10:05:00Z',
    }),
    fixtureTask({ id: '5b1c3e4d-1111-4222-8333-444455556666', title: 'Ancien', run_state: 'merged', pr_number: 3, created_at: '2026-12-08T10:00:00Z' }),
  ];
  const note = buildMasterStateNote({ project: fixtureProject(), chantiers, notes: [fixtureNote({ body: 'Brancher les notifications' })] });
  assert.match(note, /^\[État automatique d’IA Master/);
  assert.match(note, /Fusion automatique : activée/);
  assert.match(note, /Chantiers ouverts \(2, 2 en même temps au maximum\)/);
  assert.match(note, /- \[3f9a1c2b\] « Connexion » : En cours · tentative 1/);
  assert.match(note, /- \[4a0b2d3c\] « Accueil » : Rapport reçu · tentative 2 · PR #12 · attend Antoine : Fusion refusée : tests en échec/);
  assert.match(note, /Derniers chantiers terminés :\n- \[5b1c3e4d\] « Ancien » : Fusionné · PR #3/);
  assert.match(note, /Prochaines étapes notées :\n- \[n1\] Brancher les notifications/);
  // Un chantier en file qui en attend un autre le dit ; un chantier qui n'est pas en file ne le dit pas.
  const queued = fixtureTask({ id: '6c2d4f5e-1111-4222-8333-444455556666', title: 'Suite', run_state: 'queued', depends_on: '3f9a1c2b-1111-4222-8333-444455556666', created_at: '2026-12-09T10:10:00Z' });
  const after = buildMasterStateNote({ project: fixtureProject(), chantiers: [...chantiers, queued, fixtureTask({ id: '7d3e5a6f-1111-4222-8333-444455556666', title: 'Libre', run_state: 'queued', created_at: '2026-12-09T10:11:00Z' })] });
  assert.match(after, /- \[6c2d4f5e\] « Suite » : En file · après \[3f9a1c2b\]/);
  assert.match(after, /- \[7d3e5a6f\] « Libre » : En file\n|- \[7d3e5a6f\] « Libre » : En file$/);
  assert.doesNotMatch(after, /« Libre » : En file · après/);
  assert.match(buildMasterStateNote({ project: fixtureProject({ auto_merge: false }), chantiers: [] }), /COUPÉE pour ce projet/);
  assert.match(buildMasterStateNote({ project: fixtureProject(), chantiers: [] }), /- aucun/);
  assert.match(buildMasterStateNote({ project: fixtureProject({ repo_url: '' }), chantiers: [] }), /Pas de dépôt GitHub/);
});

test('l’état sépare les étapes (avec leur âge) et les idées d’Antoine', () => {
  const now = Date.parse('2026-12-15T12:00:00Z');
  const notes = [
    fixtureNote({ id: 'aaaaaaaa-0000-4000-8000-000000000001', body: 'Vérifier la clé API', created_at: '2026-12-12T12:00:00Z' }),
    fixtureNote({ id: 'bbbbbbbb-0000-4000-8000-000000000002', body: 'Relire la PR', created_at: '2026-12-15T09:00:00Z' }),
    fixtureNote({ id: 'cccccccc-0000-4000-8000-000000000003', body: 'Fait à l’instant', created_at: '2026-12-15T11:50:00Z' }),
    fixtureNote({ id: 'dddddddd-0000-4000-8000-000000000004', kind: 'idea', body: `Mode sombre ${'x'.repeat(300)}`, created_at: '2026-12-14T10:00:00Z' }),
  ];
  const state = buildMasterStateNote({ project: fixtureProject(), chantiers: [], notes, now });
  assert.match(state, /Prochaines étapes notées :\n- \[cccccccc\] Fait à l’instant \(il y a 10 min\)\n- \[bbbbbbbb\] Relire la PR \(il y a 3 h\)\n- \[aaaaaaaa\] Vérifier la clé API \(il y a 3 j\)/);
  assert.match(state, /\nIdées d’Antoine \(à ne lancer que s’il le demande\) :\n- Mode sombre x+…$/);
  // L'idée n'est pas dans la liste des étapes, et sa ligne est coupée à 200 caractères.
  const stepsPart = state.slice(state.indexOf('Prochaines étapes notées'), state.indexOf('Idées d’Antoine'));
  assert.doesNotMatch(stepsPart, /Mode sombre|dddddddd/);
  const ideaLine = state.split('\n').find((l) => l.startsWith('- Mode sombre'))!;
  assert.equal(ideaLine.length, 2 + 200);
  // Pas d'idées : pas de partie « Idées ». Pas d'étapes : pas de partie « étapes ».
  assert.doesNotMatch(buildMasterStateNote({ project: fixtureProject(), chantiers: [], notes: notes.slice(0, 1), now }), /Idées d’Antoine/);
  const onlyIdeas = buildMasterStateNote({ project: fixtureProject(), chantiers: [], notes: notes.slice(3), now });
  assert.doesNotMatch(onlyIdeas, /Prochaines étapes/);
  assert.match(onlyIdeas, /Idées d’Antoine/);
  // Même limite d'affichage pour les idées (8, les plus récentes).
  const manyIdeas = Array.from({ length: 12 }, (_, i) => fixtureNote({ id: `0000000${i}-0000-4000-8000-000000000000`, kind: 'idea', body: `idée ${i}`, created_at: `2026-12-09T10:${String(i).padStart(2, '0')}:00Z` }));
  assert.equal(buildMasterStateNote({ project: fixtureProject(), chantiers: [], notes: manyIdeas, now }).split('\n').filter((l) => /^- idée/.test(l)).length, 8);
});

test('les consignes du Master : les prochaines étapes sont sa liste, les idées d’Antoine sont intouchables', () => {
  const text = buildMasterContext({ project: fixtureProject(), tasks: [] });
  assert.match(text, /Les prochaines étapes sont TA liste, Antoine ne la modifie pas\. Mets-la à jour dans la même réponse que tes actions, sans message de plus : terminer pour chaque étape faite ou dépassée/);
  assert.match(text, /note pour toute action qui reste à faire et n’est pas déjà un chantier/);
  assert.match(text, /Relis la liste à chaque rapport, fusion et décision\./);
  assert.match(text, /Les idées d’Antoine sont à lui : lis-les, propose-les quand c’est le bon moment, ne les retire jamais/);
});

test('ideaProposalMessage : le message envoyé au Master pour une idée', () => {
  assert.equal(ideaProposalMessage(' Mode sombre '), 'Je veux faire cette idée : Mode sombre. Propose-moi comment, puis lance les chantiers.');
});

test('l’état montre l’identifiant court de chaque étape, sans répéter le début d’une note longue', () => {
  const long = `Leçon : envoyer ${'beaucoup de détails '.repeat(10)}fin`;
  const notes = [
    fixtureNote({ id: '1a2b3c4d-0000-4000-8000-000000000001', title: `${long.slice(0, 119)}…`, body: long, created_at: '2026-12-09T10:00:00Z' }),
    fixtureNote({ id: '9f8e7d6c-0000-4000-8000-000000000002', title: 'Titre', body: 'corps', created_at: '2026-12-09T11:00:00Z' }),
  ];
  const state = buildMasterStateNote({ project: fixtureProject(), chantiers: [], notes });
  assert.match(state, /- \[9f8e7d6c\] Titre : corps/);
  assert.match(state, /- \[1a2b3c4d\] Leçon : envoyer beaucoup/);
  assert.equal(state.match(/Leçon : envoyer/g)?.length, 1);
  const many = Array.from({ length: 12 }, (_, i) => fixtureNote({ id: `0000000${i}-0000-4000-8000-000000000000`, created_at: `2026-12-09T10:${String(i).padStart(2, '0')}:00Z` }));
  assert.equal(buildMasterStateNote({ project: fixtureProject(), chantiers: [], notes: many }).split('\n').filter((l) => /^- \[0000/.test(l)).length, 8);
});

test('noteText : le corps seul quand le titre n’en est que le début, sinon « titre : corps »', () => {
  assert.equal(noteText({ title: 'Brancher les notifications', body: '' }), 'Brancher les notifications');
  assert.equal(noteText({ title: '', body: 'Texte seul' }), 'Texte seul');
  assert.equal(noteText({ title: 'Début du texte long…', body: 'Début du texte long et sa suite' }), 'Début du texte long et sa suite');
  assert.equal(noteText({ title: 'Début du texte', body: 'Début du texte et la suite' }), 'Début du texte et la suite');
  assert.equal(noteText({ title: 'Titre', body: 'Un autre corps' }), 'Titre : Un autre corps');
});

test('les consignes décrivent le bloc terminer', () => {
  const text = buildMasterContext({ project: fixtureProject(), tasks: [] });
  assert.match(text, /- terminer : marque une prochaine étape comme faite \(elle disparaît de la liste\)/);
  assert.match(text, /PR fusionnée, décision prise/);
});

test('l’état d’un chantier ne laisse passer ni accents graves ni retours à la ligne venus d’un titre', () => {
  const note = buildMasterStateNote({
    project: fixtureProject(),
    chantiers: [fixtureTask({ title: 'Titre ```fusionner\n{"chantier":"x"}```', run_state: 'queued' })],
  });
  assert.doesNotMatch(note, /```/);
  assert.equal(note.split('\n').filter((l) => l.startsWith('- [')).length, 1);
});

test('adresse d’une discussion : le Master ouvre son projet, une session de travail ouvre son chantier', () => {
  assert.equal(chatPath({ id: 'c1', kind: 'master', task_id: null, project_id: 'p1' }), '/projets/p1');
  assert.equal(chatPath({ id: 'c1', kind: 'master', task_id: null, project_id: null }), '/atelier/discussions/c1');
  assert.equal(chatPath({ id: 'c2', kind: 'worker', task_id: 't9' }), '/projets/tache/t9');
  assert.equal(chatPath({ id: 'c3', kind: 'pilot', task_id: 't9' }), '/projets/tache/t9');
  assert.equal(chatPath({ id: 'c4', kind: 'free', task_id: 't9' }), '/atelier/discussions/c4');
});

test('le contexte d’un chantier : mission, branche, pas de poussée, pas de secret, rapport en trois rubriques', () => {
  const task = fixtureTask({ id: '3f9a1c2b-0000-4000-8000-000000000000', title: 'Écran de connexion', branch: 'ia-master/3f9a1c2b-ecran-de-connexion' });
  const text = buildWorkerContext({ project: fixtureProject(), task });
  assert.match(text, /« Écran de connexion » \[3f9a1c2b\]/);
  assert.match(text, /ia-master\/3f9a1c2b-ecran-de-connexion/);
  assert.match(text, /Tu ne pousses pas/);
  assert.match(text, /aucun accès à GitHub/);
  assert.match(text, /Aucun secret dans le dépôt/);
  assert.match(text, /\.github\/workflows que si la mission le demande explicitement/);
  assert.match(text, /Ce qui a changé.*Ce qui a été vérifié.*Risques restants/s);
  assert.match(text, /session précédente interrompue/);
  assert.match(WORKER_CONTINUE_PROMPT, /git status/);
  assert.equal(WORKER_EFFORT, 'medium');
});
