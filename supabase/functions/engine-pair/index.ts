// POST /functions/v1/engine-pair { code } → { email, token_hash } ; { code, report } → suivi d'installation (voir pair.ts).
import type { Database } from '@ia-master/core';
import { withSupabase } from '@supabase/server';

import { pairEngine } from './pair.ts';

export default {
  fetch: withSupabase<Database>({ auth: 'publishable' }, async (req, { supabaseAdmin }) => {
    if (req.method !== 'POST') return Response.json({ error: 'Méthode non autorisée' }, { status: 405 });
    const body = await req.json().catch(() => null);
    const result = await pairEngine(
      {
        async consume(code) {
          const { data, error } = await supabaseAdmin.rpc('consume_engine_pairing', { p_code: code });
          if (error) throw error;
          return (data as string | null) ?? null;
        },
        async report(code, text) {
          const { data, error } = await supabaseAdmin.rpc('record_engine_report', { p_code: code, p_report: text });
          if (error) throw error;
          return data === true;
        },
        async emailOf(userId) {
          const { data } = await supabaseAdmin.auth.admin.getUserById(userId);
          return data.user?.email ?? null;
        },
        async magicLinkHash(email) {
          const { data, error } = await supabaseAdmin.auth.admin.generateLink({ type: 'magiclink', email });
          if (error) throw error;
          return data.properties?.hashed_token ?? null;
        },
      },
      body,
    ).catch((e) => {
      console.error('engine-pair', e);
      return { status: 500, body: { error: 'Appairage impossible pour le moment.' } };
    });
    return Response.json(result.body, { status: result.status });
  }),
};
