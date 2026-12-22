import type { QuotaReading, ScheduledResume, UsageRow } from '@ia-master/core';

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

/** Une reprise, avec le chantier concerné (null pour une discussion, ou si sa lecture a échoué). */
export type ListedResume = ScheduledResume & { task: { title: string; paused_at: string | null } | null };

/** Reprises programmées à venir (la plus proche d'abord). */
export async function listResumes(): Promise<ListedResume[]> {
  const { data, error } = await client().from('reprises_programmees').select('*').eq('etat', 'a_faire').order('prevue_a');
  if (error) throw error;
  const rows = data as ScheduledResume[];
  const ids = rows.flatMap((r) => (r.task_id ? [r.task_id] : []));
  const tasks = ids.length ? (await client().from('tasks').select('id, title, paused_at').in('id', ids)).data : null;
  return rows.map((r) => ({ ...r, task: tasks?.find((t) => t.id === r.task_id) ?? null }));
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

/**
 * Réponses des IA depuis `sinceIso`, avec leur consommation et le genre de leur conversation (Master, chantier…).
 * Lu par pages de 1 000 (limite de l'API), 10 000 réponses au plus.
 */
export async function listUsageRows(sinceIso: string): Promise<UsageRow[]> {
  const db = client();
  const { data: chats, error: chatsError } = await db.from('chats').select('id, kind');
  if (chatsError) throw chatsError;
  const kindOf = new Map(chats.map((c) => [c.id, c.kind as string]));
  const rows: UsageRow[] = [];
  for (let page = 0; page < 10; page++) {
    const { data, error } = await db
      .from('chat_messages')
      .select('chat_id, created_at, model, usage')
      .eq('role', 'assistant')
      .not('usage', 'is', null)
      .gte('created_at', sinceIso)
      .order('created_at')
      .range(page * 1000, page * 1000 + 999);
    if (error) throw error;
    for (const m of data) rows.push({ created_at: m.created_at, model: m.model, usage: m.usage, chat_kind: kindOf.get(m.chat_id) ?? null });
    if (data.length < 1000) break;
  }
  return rows;
}
