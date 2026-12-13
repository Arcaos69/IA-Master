// Refus des jetons OAuth tiers : la réponse 403 part avant toute lecture du corps ou toute action.
import { assert, assertEquals } from 'jsr:@std/assert@1';

import { isThirdPartyOAuthToken, refuseThirdPartyOAuth } from '../_shared/oauth-client.ts';

Deno.test('jeton d’un client OAuth tiers : 403 en français, session normale acceptée', async () => {
  const res = refuseThirdPartyOAuth({ claims: { sub: 'u1', client_id: 'client-tiers' }, userClaims: { id: 'u1' } });
  assert(res);
  assertEquals(res.status, 403);
  assertEquals((await res.json()).error, 'Cet accès n’est pas autorisé pour cette application');
  assertEquals(refuseThirdPartyOAuth({ claims: { sub: 'u1' }, userClaims: { id: 'u1' } }), null);
  assert(!isThirdPartyOAuthToken(undefined));
});
