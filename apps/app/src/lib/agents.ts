// Données de l'écran « Agents » : les chantiers lancés, leurs sessions de travail et la conversation du Master de
// chaque projet. Rien n'est écrit ici : lecture seule. La transformation est dans @ia-master/core (agents.ts).
import { isArchived, type AgentChat, type AgentInput, type AgentMessage, type Task } from '@ia-master/core';

import { supabase } from '@/lib/supabase';

function client() {
  if (!supabase) throw new Error('Supabase n’est pas configuré');
  return supabase;
}

/** Chantiers lus : tous ceux qui sont ouverts, plus les plus récemment terminés (le tableau en montre 12 par colonne). */
const MAX_TASKS = 80;
const OPEN: Task['run_state'][] = ['queued', 'running', 'reported', 'merging', 'failed'];

// Les réponses de Claude Code sont longues et inutiles ici : on ne charge que leurs mesures (compte, modèle, tokens).
const LIGHT = 'id,chat_id,role,status,profile_id,model,usage,notice,kind,chantier_id,actions,created_at,updated_at';
const FULL = `${LIGHT},content`;

// La file n'a pas de limite : les chantiers ouverts se lisent par pages (Supabase rend 1000 lignes au plus), et les
// identifiants par paquets (ils voyagent dans l'adresse de la requête, dont la longueur est limitée).
const PAGE = 500;
const IDS_PER_QUERY = 200;

async function loadOpenTasks(): Promise<Task[]> {
  const rows: Task[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await client()
      .from('tasks')
      .select('*')
      .in('run_state', OPEN)
      .order('created_at')
      .order('id')
      .range(from, from + PAGE - 1);
    if (error) throw error;
    rows.push(...data);
    if (data.length < PAGE) return rows;
  }
}

/** La même lecture sur chaque paquet d'identifiants, résultats mis bout à bout (liste vide : aucune requête). */
async function byPackets<T>(ids: string[], read: (packet: string[]) => PromiseLike<{ data: T[] | null; error: Error | null }>): Promise<T[]> {
  const packets: string[][] = [];
  for (let i = 0; i < ids.length; i += IDS_PER_QUERY) packets.push(ids.slice(i, i + IDS_PER_QUERY));
  const replies = await Promise.all(packets.map(read));
  return replies.flatMap((r) => {
    if (r.error) throw r.error;
    return r.data ?? [];
  });
}

export async function loadAgentsData(): Promise<AgentInput> {
  const db = client();
  const recent = await db
    .from('tasks')
    .select('*')
    .neq('run_state', 'draft')
    .order('updated_at', { ascending: false })
    .limit(MAX_TASKS);
  if (recent.error) throw recent.error;
  // Un chantier encore ouvert mais plus ancien que les 80 derniers ne doit jamais disparaître.
  const open = await loadOpenTasks();
  const byId = new Map<string, Task>();
  for (const t of [...recent.data, ...open]) byId.set(t.id, t);
  // Les chantiers partis dans l'Historique ne sont plus au tableau : inutile de charger leurs messages. Seuls des
  // chantiers terminés sont rangés, jamais un chantier ouvert ou en échec.
  const now = Date.now();
  const tasks = [...byId.values()].filter((t) => !isArchived(t, now));

  const [workerChats, masterChats] = await Promise.all([
    byPackets(tasks.map((t) => t.id), (ids) => db.from('chats').select('id,kind,task_id,project_id').eq('kind', 'worker').in('task_id', ids)),
    db.from('chats').select('id,kind,task_id,project_id').eq('kind', 'master'),
  ]);
  if (masterChats.error) throw masterChats.error;
  const chats: AgentChat[] = [...workerChats, ...masterChats.data];
  const workerIds = workerChats.map((c) => c.id);
  const masterIds = masterChats.data.map((c) => c.id);

  const [passes, prompts, master] = await Promise.all([
    byPackets(workerIds, (ids) =>
      db.from('chat_messages').select(LIGHT).in('chat_id', ids).eq('role', 'assistant').order('created_at', { ascending: false }).limit(1500),
    ),
    byPackets(workerIds, (ids) =>
      db.from('chat_messages').select(FULL).in('chat_id', ids).eq('role', 'user').order('created_at', { ascending: false }).limit(600),
    ),
    masterIds.length
      ? db.from('chat_messages').select(FULL).in('chat_id', masterIds).order('created_at', { ascending: false }).limit(400)
      : null,
  ]);
  if (master?.error) throw master.error;

  const messages = new Map<string, AgentMessage>();
  for (const m of passes as unknown as Omit<AgentMessage, 'content'>[]) messages.set(m.id, { ...m, content: '' });
  for (const m of [...prompts, ...(master?.data ?? [])] as unknown as AgentMessage[]) messages.set(m.id, m);
  return { tasks, chats, messages: [...messages.values()] };
}

/**
 * Prévient à chaque changement d'un chantier ou à chaque nouveau message (temps réel) ; renvoie la fonction d'arrêt.
 * Les modifications de messages (une réponse qui s'écrit par morceaux) ne sont pas suivies : chacune renverrait le
 * message entier, des milliers de fois par réponse. Le changement d'état du chantier suffit à rafraîchir l'écran.
 * `onLive` dit si le suivi en direct est réellement établi : faux tant que l'abonnement n'est pas accepté, ou coupé.
 */
export function watchAgents(onChange: () => void, onLive: (live: boolean) => void): () => void {
  const db = client();
  const channel = db
    .channel(`agents-${Math.random().toString(36).slice(2)}`)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'tasks' }, () => onChange())
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'chat_messages' }, () => onChange())
    .subscribe((status) => onLive(status === 'SUBSCRIBED'));
  return () => {
    db.removeChannel(channel);
  };
}
