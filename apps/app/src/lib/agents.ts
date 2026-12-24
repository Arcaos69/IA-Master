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
  const open = await db.from('tasks').select('*').in('run_state', OPEN);
  if (open.error) throw open.error;
  const byId = new Map<string, Task>();
  for (const t of [...recent.data, ...open.data]) byId.set(t.id, t);
  // Les chantiers partis dans l'Historique ne sont plus au tableau : inutile de charger leurs messages. Seuls des
  // chantiers terminés sont rangés, jamais un chantier ouvert ou en échec.
  const now = Date.now();
  const tasks = [...byId.values()].filter((t) => !isArchived(t, now));

  const [workerChats, masterChats] = await Promise.all([
    tasks.length ? db.from('chats').select('id,kind,task_id,project_id').eq('kind', 'worker').in('task_id', tasks.map((t) => t.id)) : null,
    db.from('chats').select('id,kind,task_id,project_id').eq('kind', 'master'),
  ]);
  if (workerChats?.error) throw workerChats.error;
  if (masterChats.error) throw masterChats.error;
  const chats: AgentChat[] = [...(workerChats?.data ?? []), ...masterChats.data];
  const workerIds = (workerChats?.data ?? []).map((c) => c.id);
  const masterIds = masterChats.data.map((c) => c.id);

  const [passes, prompts, master] = await Promise.all([
    workerIds.length
      ? db.from('chat_messages').select(LIGHT).in('chat_id', workerIds).eq('role', 'assistant').order('created_at', { ascending: false }).limit(1500)
      : null,
    workerIds.length
      ? db.from('chat_messages').select(FULL).in('chat_id', workerIds).eq('role', 'user').order('created_at', { ascending: false }).limit(600)
      : null,
    masterIds.length
      ? db.from('chat_messages').select(FULL).in('chat_id', masterIds).order('created_at', { ascending: false }).limit(400)
      : null,
  ]);
  for (const r of [passes, prompts, master]) if (r?.error) throw r.error;

  const messages = new Map<string, AgentMessage>();
  for (const m of (passes?.data ?? []) as unknown as Omit<AgentMessage, 'content'>[]) messages.set(m.id, { ...m, content: '' });
  for (const m of [...(prompts?.data ?? []), ...(master?.data ?? [])] as unknown as AgentMessage[]) messages.set(m.id, m);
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
