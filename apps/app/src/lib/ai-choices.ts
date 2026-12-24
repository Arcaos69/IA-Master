// Choix de l'utilisateur : quelle IA fait son Master, laquelle fait ses chantiers (table ai_choices, une ligne par personne).
import type { AiChoice, AiRole, SavedAi } from '@ia-master/core';
import { useCallback, useEffect } from 'react';

import { useAsync } from '@/hooks/use-async';
import { supabase } from '@/lib/supabase';

/** Écrans à relire après un changement de focus ou d'Urgence (les onglets restent montés). */
const listeners = new Set<() => Promise<unknown>>();
// Attendu par les enregistrements : le bouton reste en cours tant que l'écran n'a pas relu ce qui est enregistré.
const changed = () => Promise.all([...listeners].map((listener) => listener()));

function client() {
  if (!supabase) throw new Error('Supabase n’est pas configuré');
  return supabase;
}

/** Ma ligne de choix, ou null si je n'ai encore rien choisi (réglage par défaut). */
export async function getAiChoice(): Promise<AiChoice | null> {
  const { data, error } = await client().from('ai_choices').select('*').maybeSingle();
  if (error) throw error;
  return data;
}

/** Enregistre mon choix pour un rôle ; `null` revient au réglage par défaut. L'autre rôle n'est pas touché. */
export async function saveAiChoice(role: AiRole, choice: SavedAi | null): Promise<void> {
  const columns: Partial<Omit<AiChoice, 'owner_id' | 'updated_at'>> =
    role === 'master'
      ? { master_tool: choice?.tool ?? null, master_profile_id: choice?.profileId ?? null, master_model: choice?.model ?? null }
      : { worker_tool: choice?.tool ?? null, worker_profile_id: choice?.profileId ?? null, worker_model: choice?.model ?? null };
  // owner_id est rempli par la base (mon identifiant) : une seule ligne par personne.
  const { error } = await client().from('ai_choices').upsert(columns, { onConflict: 'owner_id' });
  if (error) throw error;
}

/** Règle (ou arrête, avec `null`) le mode focus. N'écrit que les deux colonnes du focus : le reste de la ligne n'est pas touché. */
export async function saveFocus(profileId: string | null, until: Date | null): Promise<void> {
  const columns = { focus_profile_id: profileId, focus_until: profileId && until ? until.toISOString() : null };
  const { error } = await client().from('ai_choices').upsert(columns, { onConflict: 'owner_id' });
  if (error) throw error;
  await changed();
}

/**
 * Active (jusqu'à `until`, ou sans fin avec `null`) ou arrête le mode Urgence. Appelé uniquement par un bouton de l'écran
 * Quotas. L'activation arrête le focus dans la même écriture.
 */
export async function saveUrgence(active: boolean, until: Date | null): Promise<void> {
  const columns = {
    urgence_active: active,
    urgence_until: active && until ? until.toISOString() : null,
    ...(active ? { focus_profile_id: null, focus_until: null } : {}),
  };
  const { error } = await client().from('ai_choices').upsert(columns, { onConflict: 'owner_id' });
  // Colonne inconnue : la migration du mode Urgence n'est pas appliquée.
  if (error?.code === 'PGRST204' || error?.code === '42703') {
    throw new Error('Le mode Urgence n’est pas encore disponible : la migration de la base n’est pas appliquée.');
  }
  if (error) throw error;
  await changed();
}

/** Mon choix d'IA, relu à la demande. `enabled` faux : rien n'est chargé (écrans qui n'en ont pas besoin). */
export function useAiChoice(enabled = true) {
  const load = useCallback(() => (enabled ? getAiChoice() : Promise.resolve(null)), [enabled]);
  const result = useAsync(load, enabled ? 'ai-choice' : undefined);
  const { reload } = result;
  useEffect(() => {
    if (!enabled) return;
    const listener = () => reload();
    listeners.add(listener);
    return () => void listeners.delete(listener);
  }, [enabled, reload]);
  return result;
}
