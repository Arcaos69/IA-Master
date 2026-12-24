import assert from 'node:assert/strict';
import { test } from 'node:test';

import { latestWrite, stillPending } from './optimistic.ts';

function deferred() {
  let resolve!: () => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<void>((ok, ko) => {
    resolve = ok;
    reject = ko;
  });
  return { promise, resolve, reject };
}

const tracker = () => {
  const shown: (number | 'serveur')[] = [];
  return { shown, show: (s: { value: number } | null) => shown.push(s ? s.value : 'serveur') };
};

test('le choix s’affiche avant la réponse, puis reste après la réussite', async () => {
  const { shown, show } = tracker();
  const writes = latestWrite<number>(show);
  const save = deferred();
  const done = writes.write(1, () => save.promise);
  assert.deepEqual(shown, [1]);
  assert.equal(writes.busy(), true);
  save.resolve();
  assert.equal(await done, null);
  assert.equal(writes.busy(), false);
  assert.deepEqual(shown, [1]);
});

test('retour à la valeur du serveur après un échec', async () => {
  const { shown, show } = tracker();
  const writes = latestWrite<number>(show);
  const failure = new Error('hors ligne');
  const result = await writes.write(1, () => Promise.reject(failure));
  assert.deepEqual(result, { error: failure });
  assert.deepEqual(shown, [1, 'serveur']);
});

test('retour au dernier choix confirmé, pas à l’ancien', async () => {
  const { shown, show } = tracker();
  const writes = latestWrite<number>(show);
  await writes.write(1, () => Promise.resolve());
  await writes.write(2, () => Promise.reject(new Error('non')));
  assert.deepEqual(shown, [1, 2, 1]);
  writes.forget();
  await writes.write(3, () => Promise.reject(new Error('non')));
  assert.equal(shown.at(-1), 'serveur');
});

test('double appui : envois dans l’ordre, l’échec du premier ne recule pas', async () => {
  const { shown, show } = tracker();
  const writes = latestWrite<number>(show);
  const first = deferred();
  const sent: number[] = [];
  const a = writes.write(1, (v) => {
    sent.push(v);
    return first.promise;
  });
  const b = writes.write(2, async (v) => {
    sent.push(v);
  });
  await Promise.resolve();
  assert.deepEqual(sent, [1]);
  first.reject(new Error('non'));
  assert.equal(await a, null);
  assert.equal(await b, null);
  assert.deepEqual(sent, [1, 2]);
  assert.deepEqual(shown, [1, 2]);
});

test('un ajout en attente disparaît dès que la liste lue le contient', () => {
  const pending = [{ id: 'tmp-1', body: 'Idée', known: ['a'] }];
  assert.deepEqual(stillPending(pending, [{ id: 'a', body: 'Idée' }]), pending);
  assert.deepEqual(
    stillPending(pending, [
      { id: 'a', body: 'Idée' },
      { id: 'b', body: 'Idée' },
    ]),
    [],
  );
});

test('deux ajouts identiques : une ligne arrivée n’en remplace qu’un', () => {
  const pending = [
    { id: 'tmp-1', body: 'x', known: [] },
    { id: 'tmp-2', body: 'x', known: [] },
  ];
  assert.deepEqual(stillPending(pending, [{ id: 'a', body: 'x' }]), [pending[1]]);
});
