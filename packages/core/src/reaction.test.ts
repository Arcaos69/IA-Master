import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { ChatMessage } from './database.ts';
import type { ActionResult } from './master-blocks.ts';
import { isReactionOnly, reactionLabel, reactionsByMessage } from './reaction.ts';

const REACT: ActionResult = { kind: 'reagir', status: 'done', message: '👍' };
const reagir = (emoji = '👍') => '```reagir\n' + JSON.stringify({ emoji }) + '\n```';

const msg = (id: string, o: Partial<ChatMessage>): ChatMessage =>
  ({ id, role: 'assistant', kind: 'text', status: 'done', content: '', actions: [], ...o }) as ChatMessage;

test('isReactionOnly : une réponse sans texte avec un seul bloc reagir réussi', () => {
  assert.equal(isReactionOnly(msg('a', { content: reagir(), actions: [REACT] })), true);
  assert.equal(isReactionOnly(msg('a', { content: `\n  \n${reagir()}\n \n  `, actions: [REACT] })), true);
});

test('isReactionOnly : refusée dès qu’il y a du texte, un autre bloc ou un échec', () => {
  assert.equal(isReactionOnly(msg('a', { content: `Merci !\n\n${reagir()}`, actions: [REACT] })), false);
  assert.equal(isReactionOnly(msg('a', { content: `${reagir()}\n\nMerci`, actions: [REACT] })), false);
  const note: ActionResult = { kind: 'note', status: 'done', message: 'ok' };
  assert.equal(isReactionOnly(msg('a', { content: `${reagir()}\n\n\`\`\`note\n{"texte":"x"}\n\`\`\``, actions: [REACT, note] })), false);
  assert.equal(isReactionOnly(msg('a', { content: `${reagir()}\n\n${reagir('✅')}`, actions: [REACT, REACT] })), false);
  assert.equal(isReactionOnly(msg('a', { content: reagir(), actions: [{ ...REACT, status: 'refused' }] })), false);
  assert.equal(isReactionOnly(msg('a', { content: reagir(), actions: [] })), false);
  assert.equal(isReactionOnly(msg('a', { content: reagir(), actions: [REACT], status: 'running' })), false);
  assert.equal(isReactionOnly(msg('a', { content: reagir('😂'), actions: [{ ...REACT, message: '😂' }] })), false);
  assert.equal(isReactionOnly(msg('a', { role: 'user', content: reagir(), actions: [REACT] })), false);
});

test('reactionsByMessage : l’emoji va sur le dernier message d’Antoine qui précède', () => {
  const map = reactionsByMessage([
    msg('u1', { role: 'user', content: 'Salut' }),
    msg('m1', { content: 'Bonjour' }),
    msg('u2', { role: 'user', content: 'FYI : c’est fusionné' }),
    msg('m2', { content: reagir('✅'), actions: [{ ...REACT, message: '✅' }] }),
    msg('u3', { role: 'user', content: 'Merci' }),
    msg('m3', { content: `Avec plaisir.\n${reagir()}`, actions: [REACT] }),
  ]);
  assert.deepEqual([...map], [['u2', '✅'], ['u3', '👍']]);
});

test('reactionsByMessage : ignore rapports et événements, réactions sans message d’Antoine et réactions en échec', () => {
  const map = reactionsByMessage([
    msg('m0', { content: reagir(), actions: [REACT] }),
    msg('u1', { role: 'user', content: 'ok' }),
    msg('r1', { role: 'user', kind: 'report', content: 'rapport' }),
    msg('m1', { content: reagir(), actions: [{ ...REACT, status: 'refused' }] }),
    msg('m2', { content: 'texte', actions: null as unknown as ActionResult[] }),
  ]);
  assert.equal(map.size, 0);
  const kept = reactionsByMessage([
    msg('u1', { role: 'user', content: 'ok' }),
    msg('r1', { role: 'user', kind: 'event', content: 'info' }),
    msg('m1', { content: reagir(), actions: [REACT] }),
  ]);
  assert.deepEqual([...kept], [['u1', '👍']]);
});

test('libellé d’accessibilité', () => {
  assert.equal(reactionLabel('👍'), 'Le Master a réagi : 👍');
});
