// « Bilan des crédits » : lecture des données au clic (jamais au chargement d'un écran) et mémoire locale des bilans.
// Tout le calcul est dans @ia-master/core (credit-report.ts) ; ici : 4 requêtes de base, plus 1 ou 2 pour le début des
// prompts de correction. Lecture seule, colonnes utiles seulement.
import {
  buildCreditReport,
  CORRECTION_PROMPT_CHARS,
  CREDIT_HISTORY_DAYS,
  type CreditChat,
  type CreditInput,
  type CreditReport,
  type CreditReply,
  type CreditSnapshot,
  type CreditTask,
  type CreditUserMessage,
  type ChatUsage,
  type MessageKind,
} from '@ia-master/core';

import { supabase } from '@/lib/supabase';

function client() {
  if (!supabase) throw new Error('Supabase n’est pas configuré');
  return supabase;
}

/** Plafonds de lignes (comme l'historique) : au-delà, le bilan est dit « partiel ». */
export const CREDIT_LIMITS = { tasks: 300, chats: 1000, replies: 1000, userMessages: 1000, prompts: 100 } as const;
const PROMPT_CHUNK = 50;

export type CreditData = {
  now: number;
  /** Les lignes lues : permet de refaire le calcul pour un seul projet sans nouvelle requête. */
  input: CreditInput;
  report: CreditReport;
  /** Un plafond de lignes a été atteint : les chiffres peuvent être un peu en dessous de la réalité. */
  partial: boolean;
  /** Le début des prompts de correction n'a pas pu être lu : les raisons des passages en plus sont moins précises. */
  promptsMissing: boolean;
};

type UserRow = { id: string; chat_id: string; created_at: string; kind: MessageKind | null };
type PromptRow = { id: string; content: string | null };

/**
 * Lit les 30 derniers jours (une requête par ligne) :
 * 1. tâches (7 colonnes) ; 2. discussions Master et worker (4 colonnes) ; 3. réponses de l'IA avec usage (3 colonnes) ;
 * 4. messages d'Antoine / événements (4 colonnes, sans texte) ; 5. texte des seuls messages qui ne sont pas le premier
 * d'une session de chantier (les prompts de correction), 50 par requête, 100 au plus, gardé sur 600 caractères.
 */
export async function loadCreditData(projectId: string | null): Promise<CreditData> {
  const db = client();
  const now = Date.now();
  const since = new Date(now - CREDIT_HISTORY_DAYS * 24 * 3_600_000).toISOString();

  let tasksQuery = db
    .from('tasks')
    .select('id,title,project_id,run_state,attempt,worker_chat_id,finished_at')
    .or(`finished_at.gte.${since},finished_at.is.null`);
  let chatsQuery = db.from('chats').select('id,kind,task_id,project_id').in('kind', ['master', 'worker']);
  if (projectId) {
    tasksQuery = tasksQuery.eq('project_id', projectId);
    chatsQuery = chatsQuery.eq('project_id', projectId);
  }
  const [tasks, chats, replies, users] = await Promise.all([
    tasksQuery.order('updated_at', { ascending: false }).limit(CREDIT_LIMITS.tasks),
    chatsQuery.limit(CREDIT_LIMITS.chats),
    db
      .from('chat_messages')
      .select('chat_id,created_at,usage')
      .eq('role', 'assistant')
      .not('usage', 'is', null)
      .gte('created_at', since)
      .order('created_at', { ascending: false })
      .limit(CREDIT_LIMITS.replies),
    db
      .from('chat_messages')
      .select('id,chat_id,created_at,kind')
      .eq('role', 'user')
      .gte('created_at', since)
      .order('created_at', { ascending: false })
      .limit(CREDIT_LIMITS.userMessages),
  ]);
  for (const r of [tasks, chats, replies, users]) if (r.error) throw r.error;

  const taskRows = tasks.data as CreditTask[];
  const chatRows = chats.data as CreditChat[];
  const replyRows = (replies.data as { chat_id: string; created_at: string; usage: ChatUsage | null }[]) satisfies CreditReply[];
  const userRows = users.data as UserRow[];
  const partial =
    taskRows.length >= CREDIT_LIMITS.tasks ||
    chatRows.length >= CREDIT_LIMITS.chats ||
    replyRows.length >= CREDIT_LIMITS.replies ||
    userRows.length >= CREDIT_LIMITS.userMessages;

  // Les prompts de correction : les messages d'Antoine d'une session de chantier à partir du 2e passage.
  const workerChats = new Set(chatRows.filter((c) => c.kind === 'worker').map((c) => c.id));
  const byChat = new Map<string, UserRow[]>();
  for (const m of [...userRows].sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))) {
    if (!workerChats.has(m.chat_id)) continue;
    const list = byChat.get(m.chat_id) ?? [];
    list.push(m);
    byChat.set(m.chat_id, list);
  }
  const wanted = [...byChat.values()]
    .flatMap((list) => list.slice(1))
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))
    .slice(0, CREDIT_LIMITS.prompts)
    .map((m) => m.id);
  const texts = new Map<string, string>();
  let promptsMissing = false;
  for (let i = 0; i < wanted.length; i += PROMPT_CHUNK) {
    const { data, error } = await db.from('chat_messages').select('id,content').in('id', wanted.slice(i, i + PROMPT_CHUNK));
    if (error) {
      promptsMissing = true;
      break;
    }
    for (const row of data as PromptRow[]) texts.set(row.id, (row.content ?? '').slice(0, CORRECTION_PROMPT_CHARS));
  }

  const userMessages: CreditUserMessage[] = userRows.map((m) => ({
    chat_id: m.chat_id,
    created_at: m.created_at,
    kind: m.kind,
    content: texts.get(m.id) ?? null,
  }));
  const input: CreditInput = { now, tasks: taskRows, chats: chatRows, replies: replyRows, userMessages };
  return { now, input, report: buildCreditReport(input), partial, promptsMissing };
}

// ---------------------------------------------------------------------------
// Mémoire locale des bilans (date + chiffres, rien d'autre)
// ---------------------------------------------------------------------------

const STORAGE_KEY = 'ia-master.credit-reports';
const KEPT = 10;

function isSnapshot(value: unknown): value is CreditSnapshot {
  const v = value as CreditSnapshot | null;
  return (
    !!v &&
    typeof v.at === 'number' &&
    (v.unit === 'quota' || v.unit === 'weighted') &&
    typeof v.totalCost === 'number' &&
    !!v.metrics &&
    typeof v.metrics.merged === 'number'
  );
}

/** Les bilans gardés sur cet appareil, par projet (clé « all » = tous les projets), du plus récent au plus ancien. */
export function savedSnapshots(projectId: string | null): CreditSnapshot[] {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') as Record<string, unknown>;
    const list = raw[projectId ?? 'all'];
    return Array.isArray(list) ? list.filter(isSnapshot) : [];
  } catch {
    return [];
  }
}

/** Garde les chiffres du bilan (les 10 derniers par projet). Sans stockage disponible : ignoré sans bruit. */
export function saveSnapshot(projectId: string | null, snapshot: CreditSnapshot): void {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') as Record<string, unknown>;
    const key = projectId ?? 'all';
    raw[key] = [snapshot, ...savedSnapshots(projectId)].slice(0, KEPT);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(raw));
  } catch {
    // Stockage indisponible : la comparaison « depuis le dernier bilan » attendra.
  }
}
