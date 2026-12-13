// POST /functions/v1/run-task { task_id, model_id } — lance une tâche par API (canal B).
import type { Database } from '@ia-master/core';
import { withSupabase } from '@supabase/server';

import { refuseThirdPartyOAuth } from '../_shared/oauth-client.ts';
import { generate } from './providers.ts';
import { RunError, runTask } from './run.ts';

export default {
  fetch: withSupabase<Database>({ auth: 'user' }, async (req, ctx) => {
    const { supabase, supabaseAdmin } = ctx;
    if (req.method !== 'POST') return Response.json({ error: 'Méthode non autorisée' }, { status: 405 });
    const refused = refuseThirdPartyOAuth(ctx);
    if (refused) return refused;
    const body = await req.json().catch(() => null);
    const taskId = typeof body?.task_id === 'string' ? body.task_id : null;
    const modelId = typeof body?.model_id === 'string' ? body.model_id : null;
    if (!taskId || !modelId) return Response.json({ error: 'task_id et model_id sont requis' }, { status: 400 });

    try {
      const result = await runTask({
        db: supabase,
        // La propriété du compte est vérifiée avant, avec le client de l'utilisateur (RLS).
        readKey: async (accountId) => {
          const { data, error } = await supabaseAdmin.rpc('get_provider_key', { p_account_id: accountId });
          if (error) throw new RunError('Lecture de la clé impossible.', 500);
          return data;
        },
        generate,
        taskId,
        modelId,
      });
      return Response.json(result);
    } catch (e) {
      if (e instanceof RunError) return Response.json({ error: e.message }, { status: e.status });
      console.error('run-task', e);
      const message = e instanceof Error ? e.message : String(e);
      return Response.json({ error: `L’appel à l’IA a échoué : ${message}` }, { status: 502 });
    }
  }),
};
