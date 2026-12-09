import type { QuotaReading } from '@ia-master/core';

import { supabase } from '@/lib/supabase';

function client() {
  if (!supabase) throw new Error('Supabase n’est pas configuré');
  return supabase;
}

export async function listQuotas(): Promise<QuotaReading[]> {
  const { data, error } = await client().from('quota_readings').select('*').order('profile_id').order('window');
  if (error) throw error;
  return data;
}

/** Prévient à chaque nouvelle mesure (temps réel). */
export function watchQuotas(onChange: () => void): () => void {
  const db = client();
  const channel = db
    .channel(`quotas-${Math.random().toString(36).slice(2)}`)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'quota_readings' }, () => onChange())
    .subscribe();
  return () => {
    db.removeChannel(channel);
  };
}
