// Page « Historique » : les chantiers terminés et rangés (règle dans @ia-master/core, shelfOf). Lecture seule, et
// seulement les colonnes affichées (ni prompts ni rapports).
import { ESTIMATE_HISTORY_DAYS, historyFilter, titlePattern, type HistoryInput, type Task } from '@ia-master/core';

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

/** Taille d'une page (le maximum que renvoie la base par défaut) et nombre de pages au plus. */
const ESTIMATE_PAGE = 1000;
const ESTIMATE_MAX_PAGES = 10;
/** Identifiants par requête, pour que l'adresse reste courte. */
const IDS_PER_QUERY = 150;

async function allPages<T>(page: (from: number, to: number) => PromiseLike<{ data: unknown; error: unknown }>): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < ESTIMATE_MAX_PAGES; i++) {
    const { data, error } = await page(i * ESTIMATE_PAGE, (i + 1) * ESTIMATE_PAGE - 1);
    if (error) throw error;
    const rows = data as T[];
    out.push(...rows);
    if (rows.length < ESTIMATE_PAGE) break;
  }
  return out;
}

/**
 * Pour l'heure de fin et la consommation : sur 30 jours, les chantiers fusionnés (archivés compris), les réponses des IA
 * (sans leurs textes) et le genre de leurs discussions. Lu une fois, au chargement de l'écran.
 */
export async function loadEstimateHistory(now: number): Promise<HistoryInput> {
  const since = new Date(now - ESTIMATE_HISTORY_DAYS * 24 * 3_600_000).toISOString();
  const db = client();
  const [tasks, messages] = await Promise.all([
    allPages<HistoryInput['tasks'][number]>((from, to) =>
      db
        .from('tasks')
        .select('id,project_id,attempt,run_state,finished_at,updated_at')
        .eq('run_state', 'merged')
        .gte('finished_at', since)
        .order('finished_at', { ascending: false })
        .order('id')
        .range(from, to),
    ),
    allPages<HistoryInput['messages'][number]>((from, to) =>
      db
        .from('chat_messages')
        .select('id,chat_id,role,status,profile_id,model,usage,notice,created_at,updated_at')
        .eq('role', 'assistant')
        .gte('created_at', since)
        .order('created_at', { ascending: false })
        .order('id')
        .range(from, to),
    ),
  ]);
  const ids = [...new Set(messages.map((m) => m.chat_id))];
  const chats: HistoryInput['chats'][number][] = [];
  for (let i = 0; i < ids.length; i += IDS_PER_QUERY) {
    const { data, error } = await db.from('chats').select('id,kind,task_id').in('id', ids.slice(i, i + IDS_PER_QUERY));
    if (error) throw error;
    chats.push(...(data as HistoryInput['chats'][number][]));
  }
  return { tasks, chats, messages };
}

/** Nombre de chantiers dans l'historique (sans les charger). */
export async function countHistory(projectId: string | null, now: number): Promise<number> {
  let query = client().from('tasks').select('id', { count: 'exact', head: true }).or(historyFilter(now));
  if (projectId) query = query.eq('project_id', projectId);
  const { count, error } = await query;
  if (error) throw error;
  return count ?? 0;
}
