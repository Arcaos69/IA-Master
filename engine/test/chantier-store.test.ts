// Lectures longues de la base (file sans limite, gros projets), avec une fausse base qui trie, filtre et coupe comme la vraie.
import type { Task } from '@ia-master/core';
import { assert, assertEquals } from 'jsr:@std/assert@1';

import { supabaseChantierStore, TASK_SUMMARY_COLUMNS } from '../src/chantier-store.ts';
import type { Db } from '../src/supabase.ts';

/** Supabase ne rend jamais plus de 1000 lignes par requête. */
const MAX_ROWS = 1000;

type Row = Record<string, unknown>;

function fakeDb(rows: Partial<Task>[]) {
  const queries: { columns: string; order: string[]; rows: number }[] = [];
  const from = () => {
    const filters: ((r: Row) => boolean)[] = [];
    const order: string[] = [];
    let columns = '*';
    let window: [number, number] = [0, MAX_ROWS - 1];
    const query = {
      select: (c: string) => ((columns = c), query),
      eq: (k: string, v: unknown) => (filters.push((r) => r[k] === v), query),
      in: (k: string, v: unknown[]) => (filters.push((r) => v.includes(r[k])), query),
      or: () => query,
      order: (k: string) => (order.push(k), query),
      range: (a: number, b: number) => ((window = [a, b]), query),
      limit: (n: number) => ((window = [0, n - 1]), query),
      then: (done: (reply: unknown) => unknown) => {
        const data = (rows as Row[])
          .filter((r) => filters.every((f) => f(r)))
          .sort((a, b) => order.reduce((d, k) => d || String(a[k]).localeCompare(String(b[k])), 0))
          .slice(window[0], Math.min(window[1] + 1, window[0] + MAX_ROWS));
        queries.push({ columns, order: [...order], rows: data.length });
        return Promise.resolve({ data, error: null }).then(done);
      },
    };
    return query;
  };
  return { store: supabaseChantierStore({ from } as unknown as Db, 'engine-1'), queries };
}

const id = (i: number) => `id-${String(i).padStart(5, '0')}`;
/** Même date pour tous : seul l'identifiant départage, l'ordre doit rester stable d'une page à l'autre. */
const tasks = (n: number): Partial<Task>[] =>
  Array.from({ length: n }, (_, i) => ({ id: id(n - 1 - i), project_id: 'p1', run_state: 'queued', queued_at: 'x', created_at: 'x' }));

Deno.test('file longue : lue en entier, par pages, avec un ordre stable et les colonnes légères', async () => {
  const { store, queries } = fakeDb(tasks(1234));
  const queue = await store.queuedTasks();
  assertEquals(queue.map((t) => t.id), Array.from({ length: 1234 }, (_, i) => id(i)));
  assertEquals(queries.map((q) => q.rows), [500, 500, 234]);
  assert(queries.every((q) => q.columns === TASK_SUMMARY_COLUMNS && q.order.join() === 'queued_at,id'));
});

Deno.test('file courte : une seule requête', async () => {
  const { store, queries } = fakeDb(tasks(60));
  assertEquals((await store.queuedTasks()).length, 60);
  assertEquals(queries.map((q) => q.rows), [60]);
});

Deno.test('projet de plus de 500 chantiers : aucun ne manque', async () => {
  const { store } = fakeDb(tasks(1600));
  const all = await store.projectTasks('p1');
  assertEquals(new Set(all.map((t) => t.id)).size, 1600);
});

Deno.test('chantiers attendus : lus par paquets d’identifiants', async () => {
  const { store, queries } = fakeDb(tasks(450));
  assertEquals((await store.taskSummaries(Array.from({ length: 451 }, (_, i) => id(i)))).length, 450);
  assertEquals(queries.map((q) => q.rows), [200, 200, 50]);
  assert(queries.every((q) => q.columns === TASK_SUMMARY_COLUMNS));
  assertEquals(await store.taskSummaries([]), []);
});
