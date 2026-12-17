import assert from 'node:assert/strict';
import { test } from 'node:test';

import { CODE_BLOCK_SPOKEN, cleanForSpeech, takeSpeechChunks } from './speech-text.ts';

test('retire le markdown et garde le texte des liens', () => {
  assert.equal(
    cleanForSpeech('# Titre\n\nUn **mot gras**, un *italique* et [un lien](https://exemple.fr/page).'),
    'Titre\nUn mot gras, un italique et un lien.',
  );
  assert.equal(cleanForSpeech('- un\n- deux\n1. trois'), 'un\ndeux\ntrois');
  assert.equal(cleanForSpeech('Du `code` ici'), 'Du code ici');
});

test('remplace un bloc de code par une mention', () => {
  const out = cleanForSpeech('Voici :\n```ts\nconst a = 1;\n```\nVoilà.');
  assert.equal(out, `Voici :\n${CODE_BLOCK_SPOKEN}\nVoilà.`);
});

test('un bloc de code non refermé est aussi remplacé', () => {
  assert.equal(cleanForSpeech('Début\n```js\nlet x'), `Début\n${CODE_BLOCK_SPOKEN}`);
});

test('retire les blocs d’action du Master', () => {
  const out = cleanForSpeech('C’est noté.\n```chantier\n{"titre":"x"}\n```\nÀ bientôt.');
  assert.equal(out, 'C’est noté.\nÀ bientôt.');
  assert.equal(cleanForSpeech('```note\n{"a":1}\n```'), '');
});

test('retire les URL et les emojis', () => {
  assert.equal(cleanForSpeech('Va sur https://exemple.fr/a?b=1 maintenant 🎉👍'), 'Va sur maintenant');
  assert.equal(cleanForSpeech('Bravo 👩‍💻 !'), 'Bravo !');
});

test('texte vide ou sans rien à dire', () => {
  assert.equal(cleanForSpeech(''), '');
  assert.equal(cleanForSpeech('   \n  '), '');
});

test('découpe en phrases terminées seulement', () => {
  const text = 'Bonjour à tous. Comment allez-vous aujourd’hui ? Je suis en';
  const first = takeSpeechChunks(text, 0);
  assert.deepEqual(first.chunks, ['Bonjour à tous.', 'Comment allez-vous aujourd’hui ?']);
  const last = takeSpeechChunks(`${text} train de lire.`, first.next, true);
  assert.deepEqual(last.chunks, ['Je suis en train de lire.']);
});

test('les phrases très courtes sont regroupées', () => {
  const r = takeSpeechChunks('Oui. Bien sûr. On y va tout de suite.', 0, true);
  assert.deepEqual(r.chunks, ['Oui. Bien sûr.', 'On y va tout de suite.']);
});

test('sans fin demandée, une phrase en cours n’est pas lue', () => {
  const r = takeSpeechChunks('Une phrase pas finie', 0);
  assert.deepEqual(r.chunks, []);
  assert.equal(r.next, 0);
});
