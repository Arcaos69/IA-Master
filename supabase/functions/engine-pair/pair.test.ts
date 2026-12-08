import { assertEquals } from 'jsr:@std/assert@1';

import { pairEngine, type PairAdmin } from './pair.ts';

const CODE = 'a'.repeat(48);

function admin(valid = true): PairAdmin & { used: string[] } {
  const used: string[] = [];
  return {
    used,
    consume: (c) => {
      used.push(c);
      return Promise.resolve(valid && c === CODE && used.length === 1 ? 'user-1' : null);
    },
    report: (c) => Promise.resolve(c === CODE),
    emailOf: () => Promise.resolve('antoine@example.com'),
    magicLinkHash: () => Promise.resolve('hash-123'),
  };
}

Deno.test('code valide : jeton de connexion pour le bon compte', async () => {
  const r = await pairEngine(admin(), { code: CODE });
  assertEquals(r, { status: 200, body: { email: 'antoine@example.com', token_hash: 'hash-123' } });
});

Deno.test('code mal formé : refusé sans toucher à la base', async () => {
  const a = admin();
  assertEquals((await pairEngine(a, { code: 'abc' })).status, 400);
  assertEquals((await pairEngine(a, null)).status, 400);
  assertEquals(a.used.length, 0);
});

Deno.test('code inconnu ou déjà utilisé : refusé', async () => {
  const a = admin();
  assertEquals((await pairEngine(a, { code: CODE })).status, 200);
  assertEquals((await pairEngine(a, { code: CODE })).status, 403);
  assertEquals((await pairEngine(admin(false), { code: 'b'.repeat(48) })).status, 403);
});

Deno.test('suivi d’installation : enregistré sans appairer', async () => {
  const a = admin();
  assertEquals(await pairEngine(a, { code: CODE, report: 'Paquets installés' }), { status: 200, body: { ok: true } });
  assertEquals(a.used.length, 0);
  assertEquals((await pairEngine(a, { code: 'b'.repeat(48), report: 'x' })).status, 404);
});
