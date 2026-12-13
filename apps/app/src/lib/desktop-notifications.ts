// Notifications Windows de l'application PC (Electron). Le web push n'y marche pas : tant que l'application est
// ouverte (même réduite), on écoute la connexion temps réel de Supabase et on affiche une notification native
// (API web Notification) pour les mêmes événements que le web et Android, quand la fenêtre n'a pas le focus.
// Couverts : reply, review (y compris la question du Master), report, merged, failed.
// Non couverts : down, limit, reset (calculés par le serveur à partir de l'heure, sans changement de ligne à écouter) ;
// application fermée : aucune notification.
import {
  type Chat,
  type ChatMessage,
  detectDesktopEvent,
  type DesktopChange,
  type DesktopEventKind,
  emptyDesktopSeen,
  failedMessage,
  mergedMessage,
  type NotificationType,
  parseMasterBlocks,
  type PushMessage,
  pruneDesktopSeen,
  questionMessage,
  replyMessage,
  reportMessage,
  reviewMessage,
  shouldShowDesktopNotification,
  type Task,
  testMessage,
} from '@ia-master/core';

import { desktopVersion } from '@/lib/bureau';
import { listPrefs, safeAppPath } from '@/lib/push';
import { supabase } from '@/lib/supabase';

const STORAGE_KEY = 'ia-master.desktop-notifications';
const ICON = '/icons/ia-master-m-192.png';

/** Interrupteur « Notifications sur ce PC » : propre à l'appareil, activé tant qu'il n'a pas été coupé. */
export function desktopNotificationsEnabled(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) !== 'off';
  } catch {
    return true;
  }
}

export function setDesktopNotificationsEnabled(enabled: boolean): void {
  try {
    localStorage.setItem(STORAGE_KEY, enabled ? 'on' : 'off');
  } catch {
    // Stockage indisponible : l'interrupteur reste sans effet durable.
  }
}

type Bridge = { focusWindow?: () => Promise<boolean> };

function bridge(): Bridge | undefined {
  return (window as unknown as { iaMasterBureau?: Bridge }).iaMasterBureau;
}

/** Affiche une notification Windows ; au clic, la fenêtre revient au premier plan et l'app ouvre la page. */
function show(message: PushMessage, open: (path: string) => void): void {
  if (typeof Notification === 'undefined' || Notification.permission === 'denied') {
    throw new Error('Windows ou l’application bloque les notifications.');
  }
  const notification = new Notification(message.title, {
    body: message.body,
    tag: message.tag,
    icon: ICON,
    requireInteraction: message.urgent === true,
  });
  notification.onclick = () => {
    notification.close();
    bridge()?.focusWindow?.().catch(() => {});
    window.focus();
    open(safeAppPath(message.url));
  };
}

/** Notification de test, locale : ne passe ni par le serveur, ni par les interrupteurs, ni par le test du focus. */
export function showDesktopTestNotification(open: (path: string) => void): void {
  show({ ...testMessage(), body: 'Tout fonctionne : tu recevras les alertes d’IA Master sur ce PC.' }, open);
}

const TYPE_OF: Record<DesktopEventKind, NotificationType> = {
  reply: 'reply',
  review: 'review',
  report: 'report',
  merged: 'merged',
  failed: 'failed',
};

/**
 * Lance l'écoute (application PC seulement). `open` navigue vers un chemin de l'app.
 * Renvoie la fonction d'arrêt.
 */
export function startDesktopNotifications(open: (path: string) => void): () => void {
  if (desktopVersion() === null || !supabase) return () => {};
  const db = supabase;
  const seen = emptyDesktopSeen();
  const shown = new Set<string>();
  // Changements reçus avant la fin du premier chargement : traités ensuite, contre l'état connu au démarrage.
  let queue: DesktopChange[] | null = [];
  let stopped = false;

  async function projectName(projectId: string): Promise<string | null> {
    const { data } = await db.from('projects').select('name').eq('id', projectId).limit(1);
    return data?.[0]?.name ?? null;
  }

  async function taskInfo(id: string) {
    const { data } = await db
      .from('tasks')
      .select('id, title, project_id, run_state, attention, pr_number')
      .eq('id', id)
      .limit(1);
    const task = data?.[0] as Pick<Task, 'id' | 'title' | 'project_id' | 'run_state' | 'attention' | 'pr_number'> | undefined;
    return task ? { task, project: await projectName(task.project_id) } : null;
  }

  /** Message d'une réponse d'IA terminée, ou null (session de travail, réponse automatique du Master). */
  async function replyFor(id: string): Promise<PushMessage | null> {
    const { data: rows } = await db.from('chat_messages').select('id, chat_id, content, status').eq('id', id).limit(1);
    const message = rows?.[0] as Pick<ChatMessage, 'id' | 'chat_id' | 'content' | 'status'> | undefined;
    if (!message || message.status !== 'done') return null;
    const { data: chats } = await db
      .from('chats')
      .select('id, title, kind, task_id, project_id')
      .eq('id', message.chat_id)
      .limit(1);
    const chat = chats?.[0] as Pick<Chat, 'id' | 'title' | 'kind' | 'task_id' | 'project_id'> | undefined;
    if (!chat || chat.kind === 'worker') return null;
    if (chat.kind === 'master') {
      const { data: last } = await db
        .from('chat_messages')
        .select('kind')
        .eq('chat_id', chat.id)
        .eq('role', 'user')
        .order('created_at', { ascending: false })
        .limit(1);
      const kind = last?.[0]?.kind;
      if (kind === 'report' || kind === 'event') return null;
      const asksQuestion = parseMasterBlocks(message.content ?? '').some((b) => b.ok && b.block.kind === 'question');
      if (asksQuestion && chat.project_id && (await listPrefs()).review) {
        return questionMessage(message.content, chat.project_id ? await projectName(chat.project_id) : null, chat.project_id);
      }
    }
    return replyMessage(chat, message.content ?? '');
  }

  async function buildMessage(kind: DesktopEventKind, id: string): Promise<PushMessage | null> {
    if (kind === 'reply') return replyFor(id);
    const found = await taskInfo(id);
    if (!found) return null;
    const { task, project } = found;
    if (kind === 'merged') return mergedMessage(task, project);
    if (kind === 'report') return reportMessage(task, project);
    if (kind === 'failed') return failedMessage(task, task.attention);
    return reviewMessage(task, project, task.attention);
  }

  async function handle(change: DesktopChange): Promise<void> {
    const hit = detectDesktopEvent(seen, change);
    pruneDesktopSeen(seen);
    if (!hit || shown.has(hit.key)) return;
    if (!desktopNotificationsEnabled() || !shouldShowDesktopNotification({
      deviceEnabled: true,
      typeEnabled: true,
      windowFocused: document.hasFocus(),
      windowHidden: document.hidden,
    })) {
      return;
    }
    shown.add(hit.key);
    try {
      const message = await buildMessage(hit.kind, hit.id);
      if (!message) return;
      // Les interrupteurs par type sont les mêmes que sur le web : lus au moment de l'événement.
      const typeEnabled = (await listPrefs())[message.type === 'test' ? TYPE_OF[hit.kind] : message.type];
      if (!shouldShowDesktopNotification({
        deviceEnabled: desktopNotificationsEnabled(),
        typeEnabled,
        windowFocused: document.hasFocus(),
        windowHidden: document.hidden,
      })) {
        return;
      }
      show(message, open);
    } catch (error) {
      console.warn('Notification du PC :', error);
    }
  }

  const receive = (table: DesktopChange['table']) => (payload: { eventType: string; new: unknown; old: unknown }) => {
    const eventType = payload.eventType as 'INSERT' | 'UPDATE' | 'DELETE';
    const row = (eventType === 'DELETE' ? payload.old : payload.new) as { id?: string } | null;
    if (!row?.id) return;
    const change = { table, eventType, row } as DesktopChange;
    if (queue) queue.push(change);
    else void handle(change);
  };

  const channel = db
    .channel(`bureau-notifications-${Math.random().toString(36).slice(2)}`)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'tasks' }, receive('tasks'))
    .on('postgres_changes', { event: '*', schema: 'public', table: 'chat_messages' }, receive('chat_messages'))
    .subscribe();

  // Premier chargement : on note l'état de départ sans rien annoncer, puis on rejoue ce qui est arrivé pendant ce temps.
  void (async () => {
    try {
      const [tasks, messages] = await Promise.all([
        db.from('tasks').select('id, status, run_state'),
        db.from('chat_messages').select('id, status').eq('role', 'assistant').in('status', ['pending', 'running']),
      ]);
      for (const t of tasks.data ?? []) seen.tasks[t.id] = { status: t.status, run_state: t.run_state };
      for (const m of messages.data ?? []) seen.messages[m.id] = m.status;
    } catch {
      // Sans état de départ, rien n'est annoncé avant d'avoir vu chaque ligne bouger : pas d'avalanche.
    }
    const waiting = queue ?? [];
    queue = null;
    if (!stopped) for (const change of waiting) await handle(change);
  })();

  return () => {
    stopped = true;
    queue = null;
    void db.removeChannel(channel);
  };
}
