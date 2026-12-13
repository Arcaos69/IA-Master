// POST /functions/v1/github { action, … } avec le jeton de l'utilisateur connecté (voir github.ts).
//   { action: 'start' }                 → { user_code, verification_uri, interval, expires_in, flow }
//   { action: 'poll', flow? }           → { status: 'pending' | 'connected' | 'expired' | 'denied', … }
//   { action: 'status' }                → { connected, login?, avatar_url?, scopes?, expired?, has_repo_scope?, has_workflow_scope? }
//   { action: 'disconnect' }            → { connected: false }
//   { action: 'repos' }                 → { repos }
//   { action: 'activity', repo }        → { activity }
//   { action: 'ci', repos: [owner/name] } → { ci }
//   { action: 'archive', repo }         → { url, branch, expires_in }   (adresse temporaire, pour le moteur)
//   { action: 'push_token', task_id }   → { token, repo, default_branch, branch }   (pour un `git push`, moteur seulement)
//   { action: 'pr', task_id, title, body } → { pr_number, pr_url, created }
//   { action: 'merge', task_id, by }    → { merged, code?, message, retry?, already? }   (by : 'master' | 'user')
//   { action: 'close_pr', task_id }     → { closed, branch_deleted }   (chantier abandonné)
// Aucun secret à configurer : l'identifiant de l'OAuth App est public (packages/core/src/github.ts).
import type { Database } from '@ia-master/core';
import { withSupabase } from '@supabase/server';

import { refuseThirdPartyOAuth } from '../_shared/oauth-client.ts';
import { handleGithub } from './github.ts';

// Cache court des réponses de GitHub, propre à cette instance de la fonction.
const cache = new Map<string, { at: number; value: unknown }>();

export default {
  fetch: withSupabase<Database>({ auth: 'user' }, async (req, ctx) => {
    if (req.method !== 'POST') return Response.json({ error: 'Méthode non autorisée' }, { status: 405 });
    const refused = refuseThirdPartyOAuth(ctx);
    if (refused) return refused;
    const userId = ctx.userClaims?.id;
    if (!userId) return Response.json({ error: 'Connexion requise.' }, { status: 401 });
    const body = await req.json().catch(() => null);
    const result = await handleGithub({ db: ctx.supabaseAdmin, fetch, cache }, { userId, body }).catch((e) => {
      // Jamais de corps de requête ni d'en-têtes dans les journaux : seulement le message d'erreur.
      console.error('github', e instanceof Error ? e.message : 'erreur');
      return { status: 500, body: { error: 'GitHub est indisponible pour le moment.', code: 'internal' } };
    });
    // Une réponse peut contenir un jeton (push_token) : jamais de cache, ni dans le navigateur ni en chemin.
    return Response.json(result.body, { status: result.status, headers: { 'Cache-Control': 'no-store' } });
  }),
};
