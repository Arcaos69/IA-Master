// POST /functions/v1/push
//   - Appelé par la base (pg_net) avec l'en-tête x-push-secret :
//       { type: 'reply', id } · { type: 'review', id } · { type: 'tick', owner_id? }
//   - Appelé par l'app (jeton de l'utilisateur) : { action: 'key' } → { publicKey } ; { action: 'test', endpoint? }
// Aucun secret à configurer : voir push.ts.
import type { Database } from '@ia-master/core';
import { withSupabase } from '@supabase/server';

import { handlePush, type PushRequest } from './push.ts';
import { webPush } from './webpush.ts';

export default {
  // Jeton d'utilisateur ou, sans jeton, secret de la base (vérifié dans handlePush) : la base n'a pas de jeton.
  fetch: withSupabase<Database>({ auth: ['user', 'none'] }, async (req, ctx) => {
    if (req.method !== 'POST') return Response.json({ error: 'Méthode non autorisée' }, { status: 405 });
    const body = await req.json().catch(() => null);
    const request: PushRequest =
      ctx.authMode === 'user' && ctx.userClaims
        ? { mode: 'user', userId: ctx.userClaims.id, body }
        : { mode: 'internal', secret: req.headers.get('x-push-secret'), body };
    const result = await handlePush(
      { db: ctx.supabaseAdmin, projectUrl: Deno.env.get('SUPABASE_URL') ?? '', webPush },
      request,
    ).catch((e) => {
      console.error('push', e);
      return { status: 500, body: { error: 'Notification impossible pour le moment.' } };
    });
    return Response.json(result.body, { status: result.status });
  }),
};
