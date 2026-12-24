// Publication du nombre de places (engines.max_chantiers) : seulement au changement, et 3 au plus tant que la colonne
// n'est pas élargie.
import { assertEquals } from 'jsr:@std/assert@1';

import { createSlotsPublisher } from '../src/places.ts';

/** Fausse colonne : refuse au-delà de `limit`, ou échoue tant que `down`. */
function column(limit: number) {
  const state = { limit, down: false, tries: [] as number[], written: [] as number[] };
  const publish = createSlotsPublisher((slots) => {
    state.tries.push(slots);
    if (state.down) return Promise.resolve({ error: {} });
    if (slots > state.limit) return Promise.resolve({ error: { code: '23514' } });
    state.written.push(slots);
    return Promise.resolve({ error: null });
  });
  return { state, publish };
}

Deno.test('places publiées : seulement quand le nombre change, et dans l’ordre', async () => {
  const c = column(8);
  await c.publish(3);
  await c.publish(3);
  await Promise.all([c.publish(4), c.publish(5)]);
  await c.publish(5);
  assertEquals(c.state.written.at(-1), 5);
  assertEquals(c.state.tries.filter((n) => n === 3 || n === 5), [3, 5]);
});

Deno.test('colonne encore limitée à 3 : on publie 3 une fois, puis la vraie valeur dès la migration appliquée', async () => {
  const c = column(3);
  await c.publish(5);
  await c.publish(5);
  await c.publish(6);
  assertEquals(c.state.written, [3]);
  c.state.limit = 8;
  await c.publish(6);
  assertEquals(c.state.written, [3, 6]);
});

Deno.test('envoi en échec (base injoignable, colonne absente) : refait à l’appel suivant', async () => {
  const c = column(8);
  c.state.down = true;
  await c.publish(4);
  c.state.down = false;
  await c.publish(4);
  assertEquals(c.state.written, [4]);
});
