// POST /functions/v1/github { action, … } avec le jeton de l'utilisateur connecté (voir github.ts).
//   { action: 'start' }                 → { user_code, verification_uri, interval, expires_in }
//   { action: 'poll' }                  → { status: 'pending' | 'connected' | 'expired' | 'denied', … }
//   { action: 'status' }                → { connected, login?, avatar_url?, scopes?, expired? }
//   { action: 'disconnect' }            → { connected: false }
//   { action: 'repos' }                 → { repos }
//   { action: 'activity', repo }        → { activity }
//   { action: 'ci', repos: [owner/name] } → { ci }
//   { action: 'archive', repo }         → { url, branch, expires_in }   (adresse temporaire, pour le moteur)
// Aucun secret à configurer : l'identifiant de l'OAuth App est public (packages/core/src/github.ts).
import type { Database } from '@ia-master/core';
import { withSupabase } from '@supabase/server';

import { handleGithub } from './github.ts';

// Cache court des réponses de GitHub, propre à cette instance de la fonction.
const cache = new Map<string, { at: number; value: unknown }>();

export default {
  fetch: withSupabase<Database>({ auth: 'user' }, async (req, ctx) => {
    if (req.method !== 'POST') return Response.json({ error: 'Méthode non autorisée' }, { status: 405 });
    const userId = ctx.userClaims?.id;
    if (!userId) return Response.json({ error: 'Connexion requise.' }, { status: 401 });
    const body = await req.json().catch(() => null);
    const result = await handleGithub({ db: ctx.supabaseAdmin, fetch, cache }, { userId, body }).catch((e) => {
      // Jamais de corps de requête ni d'en-têtes dans les journaux : seulement le message d'erreur.
      console.error('github', e instanceof Error ? e.message : 'erreur');
      return { status: 500, body: { error: 'GitHub est indisponible pour le moment.', code: 'internal' } };
    });
    return Response.json(result.body, { status: result.status });
  }),
};
