import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createLostSends, type LostSend } from './lost-send.ts';

const file = (path: string) => ({ path, name: `${path}.png`, type: 'image/png', size: 10 });
const storage = () => {
  const drafts = new Map<string, string>();
  return { drafts, lost: createLostSends((id) => drafts.get(id) ?? '', (id, text) => void drafts.set(id, text)) };
};

test('envoi perdu, écran quitté : le texte rejoint le brouillon de sa discussion, les fichiers reviennent à l’ouverture', () => {
  const { drafts, lost } = storage();
  drafts.set('a', 'déjà tapé');
  lost.recover('a', { text: 'premier', files: [file('x')] });
  lost.recover('a', { text: '', files: [file('x'), file('y')] });
  assert.equal(drafts.get('a'), 'déjà tapé\npremier');
  assert.equal(drafts.has('b'), false);

  const got: LostSend[] = [];
  lost.attach('b', (l) => got.push(l))();
  assert.equal(got.length, 0);
  lost.attach('a', (l) => got.push(l))();
  lost.attach('a', (l) => got.push(l))();
  assert.deepEqual(got, [{ text: '', files: [file('x'), file('y')] }]);
});

test('envoi perdu, discussion rouverte entre-temps : l’écran présent le reçoit, rien n’est écrit sous lui', () => {
  const { drafts, lost } = storage();
  const got: LostSend[] = [];
  const oldLeave = lost.attach('a', () => assert.fail('écran remplacé'));
  const leave = lost.attach('a', (l) => got.push(l));
  oldLeave();
  lost.recover('a', { text: 'salut', files: [] });
  assert.deepEqual(got, [{ text: 'salut', files: [] }]);
  assert.equal(drafts.size, 0);
  leave();
  lost.recover('a', { text: 'encore', files: [] });
  assert.equal(drafts.get('a'), 'encore');
});
