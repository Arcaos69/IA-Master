import type { QuotaReading, ScheduledResume } from '@ia-master/core';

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

/** Reprises programmées à venir (la plus proche d'abord). */
export async function listResumes(): Promise<ScheduledResume[]> {
  const { data, error } = await client().from('reprises_programmees').select('*').eq('etat', 'a_faire').order('prevue_a');
  if (error) throw error;
  return data;
}

/** Annule une reprise encore à faire (sans effet si le moteur l'a déjà relancée). */
export async function cancelResume(id: string): Promise<void> {
  const { error } = await client().from('reprises_programmees').update({ etat: 'annulee' }).eq('id', id).eq('etat', 'a_faire');
  if (error) throw error;
}

/** Prévient à chaque changement des reprises programmées (temps réel). */
export function watchResumes(onChange: () => void): () => void {
  const db = client();
  const channel = db
    .channel(`reprises-${Math.random().toString(36).slice(2)}`)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'reprises_programmees' }, () => onChange())
    .subscribe();
  return () => {
    db.removeChannel(channel);
  };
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
