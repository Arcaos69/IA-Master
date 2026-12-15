import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { ActionResult } from './master-blocks.ts';
import { answerChoice, answerMessage, latestQuestion, parseAnswerMessage, parseQuestion, questionState, titleWithCount } from './question.ts';

/** Ce que le navigateur relit dans document.title : espaces regroupés, aucun au début ni à la fin. */
const readBack = (title: string) => title.replace(/[\t\n\f\r ]+/g, ' ').replace(/^ | $/g, '');

test('titre de l’onglet : le nombre reste suivi d’une espace même quand la page n’a pas de titre', () => {
  const marked = readBack(titleWithCount('', 1));
  assert.equal(marked, '(1) IA Master');
  assert.equal(titleWithCount(marked, 1), marked, 'stable : pas de boucle ni de double préfixe');
  assert.equal(titleWithCount(marked, 2), '(2) IA Master');
  assert.equal(titleWithCount(marked, 0), 'IA Master');
  assert.equal(titleWithCount('Projets', 1), '(1) Projets');
  assert.equal(titleWithCount('(1) Projets', 0), 'Projets');
  assert.equal(titleWithCount('(1)', 1), '(1) IA Master');
});

test('question complète : la question, le pourquoi, les choix et le conseillé à part', () => {
  const parsed = parseQuestion(
    'Un seul écran ou deux ?\nPourquoi : la connexion est arrêtée en attendant.\n\n- Un seul écran (conseillé)\n- Deux écrans',
  );
  assert.deepEqual(parsed, {
    question: 'Un seul écran ou deux ?',
    why: 'la connexion est arrêtée en attendant.',
    choices: [
      { label: 'Un seul écran', recommended: true },
      { label: 'Deux écrans', recommended: false },
    ],
  });
});

test('pourquoi et choix sont facultatifs ; retours Windows, espaces insécables et accents décomposés acceptés', () => {
  assert.deepEqual(parseQuestion('On publie ?'), { question: 'On publie ?', why: '', choices: [] });
  assert.equal(parseQuestion('On publie ?\r\nPourquoi : la PR attend.').why, 'la PR attend.');
  const choices = parseQuestion('On publie ?\r\n- Oui (Conseillé).\r\n- Non (conseillé)\r\n- Plus tard\r\n- Jamais').choices;
  assert.deepEqual(choices.map((c) => c.label), ['Oui', 'Non', 'Plus tard', 'Jamais']);
  assert.deepEqual(choices.map((c) => c.recommended), [true, false, false, false], 'un seul conseillé');
});

test('texte qui n’a pas la forme : gardé tel quel, sans bouton', () => {
  const free = [
    'Tu préfères quoi ?\nJ’hésite entre deux solutions.',
    'Voici le choix :\n- un seul',
    'Lequel ?\n- a\n- b\n- c\n- d\n- e',
    '- Oui\n- Non',
    'Pourquoi : parce que',
    'Lequel ?\nPourquoi : a\nPourquoi : b',
    'Lequel ?\n- (conseillé)\n- Non',
    'Lequel ?\n-Oui\n-Non',
  ];
  for (const text of free) assert.deepEqual(parseQuestion(text), { question: text, why: '', choices: [] }, text);
});

test('texte bizarre : rien ne plante', () => {
  for (const odd of ['', '   \n\n ', '-', '```', '\u0000', 'x'.repeat(5000), '- \n- ', '(conseillé)']) {
    assert.doesNotThrow(() => parseQuestion(odd));
  }
  assert.deepEqual(parseQuestion(undefined as unknown as string), { question: '', why: '', choices: [] });
});

test('réponse d’un appui : compréhensible toute seule', () => {
  assert.equal(answerMessage('On publie ?', 'Oui'), 'Réponse à ta question « On publie ? » : Oui');
  assert.ok(answerMessage('x'.repeat(900), 'Oui').length < 260);
});

test('réponse d’un appui : lue à l’envers, jusqu’au bout', () => {
  assert.deepEqual(parseAnswerMessage(answerMessage('On publie ?', 'Oui (conseillé)')), {
    question: 'On publie ?',
    choice: 'Oui (conseillé)',
  });
  // Question trop longue : abrégée à 200 caractères, comme à l'aller.
  const long = 'mot '.repeat(100);
  const parsed = parseAnswerMessage(answerMessage(long, 'Non'));
  assert.equal(parsed?.choice, 'Non');
  assert.equal(parsed?.question.length, 200);
  assert.ok(parsed?.question.endsWith('…'));
  // Guillemets dans le texte.
  assert.deepEqual(parseAnswerMessage(answerMessage('Garder « Accueil » ?', 'Oui « vraiment »')), {
    question: 'Garder « Accueil » ?',
    choice: 'Oui « vraiment »',
  });
  // Texte libre ou incomplet.
  for (const free of ['Oui', 'Réponse à ta question', 'Réponse à ta question «  » : Oui', 'Réponse à ta question « A » : ', '']) {
    assert.equal(parseAnswerMessage(free), null);
  }
  assert.equal(parseAnswerMessage(undefined as unknown as string), null);
});

test('réponse d’un appui : rattachée à une question connue', () => {
  const tricky = 'Pris « oui » : et après ?';
  assert.equal(answerChoice(answerMessage(tricky, 'Non'), tricky), 'Non');
  assert.equal(answerChoice(answerMessage('x'.repeat(900), 'Oui'), `${'x'.repeat(900)}`), 'Oui');
  assert.equal(answerChoice(answerMessage('A ?', 'Oui'), 'B ?'), null);
  assert.equal(answerChoice('Oui', 'A ?'), null);
  assert.equal(answerChoice(answerMessage('A ?', ''), 'A ?'), null);
});

const q = (message: string, status: ActionResult['status'] = 'done'): ActionResult => ({ kind: 'question', status, message });
type Message = Parameters<typeof questionState>[0][number];
const reply = (id: string, actions: ActionResult[] = []): Message => ({ id, role: 'assistant', kind: 'text', status: 'done', actions });
const user = (id: string, kind: Message['kind'] = 'text'): Message => ({ id, role: 'user', kind, status: 'done', actions: [] });

test('dernière question exécutée d’une réponse', () => {
  assert.equal(latestQuestion([q('a'), q('b'), q('c', 'invalid')]), 'b');
  assert.equal(latestQuestion([q('a', 'invalid')]), null);
  assert.equal(latestQuestion([]), null);
  assert.equal(latestQuestion(null), null);
});

test('où en est une question : attend, répondue ou remplacée ; les messages automatiques ne répondent pas', () => {
  const asked = reply('q1', [q('?')]);
  assert.equal(questionState([asked], 'q1'), 'open');
  assert.equal(questionState([asked, user('r', 'report'), user('e', 'event'), reply('a')], 'q1'), 'open');
  assert.equal(questionState([asked, user('u'), reply('q2', [q('?')])], 'q1'), 'answered');
  assert.equal(questionState([asked, user('r', 'report'), reply('q2', [q('?')]), user('u')], 'q1'), 'replaced');
});
