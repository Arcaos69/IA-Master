// Refus des jetons OAuth tiers. Lancer : cd supabase/functions/github && deno test --allow-env --allow-read ../_shared
import { assert, assertEquals } from 'jsr:@std/assert@1';

import { isThirdPartyOAuthToken, refuseThirdPartyOAuth } from './oauth-client.ts';

Deno.test('isThirdPartyOAuthToken : client_id présent', () => {
  assert(isThirdPartyOAuthToken({ sub: 'u1', client_id: 'abc-123' }));
});

Deno.test('isThirdPartyOAuthToken : sans client_id (session normale)', () => {
  assert(!isThirdPartyOAuthToken({ sub: 'u1', role: 'authenticated' }));
});

Deno.test('isThirdPartyOAuthToken : client_id vide ou invalide', () => {
  assert(!isThirdPartyOAuthToken({ client_id: '' }));
  assert(!isThirdPartyOAuthToken({ client_id: '   ' }));
  assert(!isThirdPartyOAuthToken({ client_id: null }));
  assert(!isThirdPartyOAuthToken({ client_id: 42 }));
});

Deno.test('isThirdPartyOAuthToken : claims absentes ou d’un autre type', () => {
  for (const v of [undefined, null, 'client_id', 12, true, []]) assert(!isThirdPartyOAuthToken(v));
});

Deno.test('refuseThirdPartyOAuth : 403 en français pour un jeton tiers, avant toute action', async () => {
  for (const ctx of [{ claims: { client_id: 'x' } }, { userClaims: { id: 'u1', client_id: 'x' } }]) {
    const res = refuseThirdPartyOAuth(ctx);
    assert(res);
    assertEquals(res.status, 403);
    assertEquals(await res.json(), { error: 'Cet accès n’est pas autorisé pour cette application' });
  }
});

Deno.test('refuseThirdPartyOAuth : laisse passer une session normale', () => {
  assertEquals(refuseThirdPartyOAuth({ claims: { sub: 'u1' }, userClaims: { id: 'u1' } }), null);
  assertEquals(refuseThirdPartyOAuth({}), null);
});
