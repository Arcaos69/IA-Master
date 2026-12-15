// Page « Historique » : les chantiers terminés et rangés (règle dans @ia-master/core, shelfOf). Lecture seule, et
// seulement les colonnes affichées (ni prompts ni rapports).
import { ESTIMATE_HISTORY_DAYS, historyFilter, titlePattern, type HistoryRow, type Task } from '@ia-master/core';

import { supabase } from '@/lib/supabase';

function client() {
  if (!supabase) throw new Error('Supabase n’est pas configuré');
  return supabase;
}

export const HISTORY_PAGE = 50;

export type HistoryItem = Pick<Task, 'id' | 'title' | 'project_id' | 'run_state' | 'finished_at' | 'updated_at' | 'pr_number' | 'pr_url'> & {
  projects: { name: string; color: string } | null;
};

const COLUMNS = 'id,title,project_id,run_state,finished_at,updated_at,pr_number,pr_url,projects(name,color)';

/**
 * Une page de l'historique, du plus récent au plus ancien. La recherche et le filtre sont faits par la base, donc sur
 * tout l'historique. `now` reste le même d'une page à l'autre pour que la liste ne glisse pas.
 */
export async function listHistory(options: {
  now: number;
  projectId: string | null;
  search: string;
  page: number;
}): Promise<{ items: HistoryItem[]; total: number }> {
  let query = client().from('tasks').select(COLUMNS, { count: 'exact' }).or(historyFilter(options.now));
  if (options.projectId) query = query.eq('project_id', options.projectId);
  if (options.search.trim()) query = query.ilike('title', titlePattern(options.search));
  const from = options.page * HISTORY_PAGE;
  const { data, error, count } = await query
    .order('finished_at', { ascending: false })
    .order('id')
    .range(from, from + HISTORY_PAGE - 1);
  if (error) throw error;
  const items = data as unknown as HistoryItem[];
  return { items, total: count ?? from + items.length };
}

/**
 * Pour l'heure de fin estimée : les chantiers fusionnés des 30 derniers jours, quatre colonnes seulement (une seule
 * requête, au chargement de l'écran). Les durées de passage viennent des données déjà chargées par l'écran.
 */
export async function listMergedForEstimate(now: number): Promise<HistoryRow[]> {
  const since = new Date(now - ESTIMATE_HISTORY_DAYS * 24 * 3_600_000).toISOString();
  const { data, error } = await client()
    .from('tasks')
    .select('id,project_id,attempt,finished_at')
    .eq('run_state', 'merged')
    .gte('finished_at', since)
    .order('finished_at', { ascending: false })
    .limit(300);
  if (error) throw error;
  return data as HistoryRow[];
}

/** Nombre de chantiers dans l'historique (sans les charger). */
export async function countHistory(projectId: string | null, now: number): Promise<number> {
  let query = client().from('tasks').select('id', { count: 'exact', head: true }).or(historyFilter(now));
  if (projectId) query = query.eq('project_id', projectId);
  const { count, error } = await query;
  if (error) throw error;
  return count ?? 0;
}
