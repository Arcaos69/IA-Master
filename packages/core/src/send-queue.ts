// File d'attente des messages écrits pendant que l'IA répond : règles pures (ajout, retrait, reprise dans la zone de
// texte, décision d'envoi, stockage local). Le serveur ne voit un message qu'au moment où il quitte la file.
import { MAX_ATTACHMENTS, type Attachment } from './attachments.ts';

export type QueuedMessage = {
  id: string;
  text: string;
  /** Fichiers déjà téléversés. */
  files: Attachment[];
};

/** Clé de stockage local de la file d'une discussion. */
export function queueKey(chatId: string): string {
  return `ia-master:file:${chatId}`;
}

/** Ajoute à la fin (l'ordre d'envoi est l'ordre d'arrivée). Un message vide est ignoré. */
export function enqueue(queue: readonly QueuedMessage[], item: QueuedMessage): QueuedMessage[] {
  if (!item.text.trim() && item.files.length === 0) return [...queue];
  return [...queue, { ...item, text: item.text.trim() }];
}

export function removeFromQueue(queue: readonly QueuedMessage[], id: string): QueuedMessage[] {
  return queue.filter((q) => q.id !== id);
}

/** Remonte un élément d'un cran (sans effet en tête de file ou s'il est inconnu). */
export function moveUp(queue: readonly QueuedMessage[], id: string): QueuedMessage[] {
  const i = queue.findIndex((q) => q.id === id);
  if (i <= 0) return [...queue];
  const next = [...queue];
  [next[i - 1], next[i]] = [next[i], next[i - 1]];
  return next;
}

/**
 * Modifier : le texte et les fichiers d'un élément retiré de la file reviennent dans la zone de saisie.
 * Si la zone n'est pas vide, le texte s'ajoute à la suite et les fichiers aussi (sans doublon, 10 au plus).
 */
export function restoreToDraft(
  text: string,
  files: readonly Attachment[],
  item: QueuedMessage,
): { text: string; files: Attachment[] } {
  const merged = text.trim() ? (item.text ? `${text.trimEnd()}\n${item.text}` : text) : item.text;
  const have = new Set(files.map((f) => f.path));
  const extra = item.files.filter((f) => !have.has(f.path));
  return { text: merged, files: [...files, ...extra].slice(0, MAX_ATTACHMENTS) };
}

/** Extrait d'une ligne pour la liste. */
export function queueExcerpt(item: QueuedMessage, max = 80): string {
  const line = item.text.replace(/\s+/g, ' ').trim();
  if (!line) return item.files.length === 1 ? item.files[0].name : `${item.files.length} fichiers`;
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
}

/** Une réponse arrêtée (ou en cours d'arrêt) met la file en pause. */
export function pausesQueue(lastStatus: string | null): boolean {
  return lastStatus === 'cancelled' || lastStatus === 'cancel_requested';
}

export type QueueState = {
  /** Une réponse s'écrit. */
  active: boolean;
  /** Un envoi est en cours. */
  sending: boolean;
  paused: boolean;
  /** Statut de la dernière réponse de l'IA (null : aucune). */
  lastStatus: string | null;
  /** Discussion chargée et une IA est prête. */
  ready: boolean;
};

/** Le message à envoyer maintenant, ou null. Un seul à la fois : le suivant attend la fin de la réponse. */
export function nextToSend(queue: readonly QueuedMessage[], s: QueueState): QueuedMessage | null {
  if (queue.length === 0 || s.paused || s.active || s.sending || !s.ready) return null;
  if (pausesQueue(s.lastStatus)) return null;
  if (s.lastStatus === 'pending' || s.lastStatus === 'running') return null;
  return queue[0];
}

export function serializeQueue(queue: readonly QueuedMessage[]): string {
  return JSON.stringify(queue);
}

/** Relit la file stockée ; tout ce qui est abîmé est écarté. */
export function parseQueue(raw: string | null | undefined): QueuedMessage[] {
  if (!raw) return [];
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(data)) return [];
  const out: QueuedMessage[] = [];
  for (const d of data) {
    if (!d || typeof d !== 'object') continue;
    const { id, text, files } = d as Record<string, unknown>;
    if (typeof id !== 'string' || typeof text !== 'string' || !Array.isArray(files)) continue;
    const ok = files.filter(
      (f): f is Attachment =>
        !!f &&
        typeof f === 'object' &&
        typeof (f as Attachment).path === 'string' &&
        typeof (f as Attachment).name === 'string' &&
        typeof (f as Attachment).type === 'string' &&
        typeof (f as Attachment).size === 'number',
    );
    if (!text.trim() && ok.length === 0) continue;
    out.push({ id, text, files: ok });
  }
  return out;
}
