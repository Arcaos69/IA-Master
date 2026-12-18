// Modifier un message déjà envoyé : règles pures (quel message, quelles conséquences). Miroir de la fonction SQL
// edit_chat_message, qui reste l'autorité ; ici, on décide seulement quoi afficher.
import { compareMessages } from './chat.ts';
import type { Chat, ChatMessage } from './database.ts';

/** Réponse encore en cours (même liste que send_chat_message côté serveur). */
const IN_PROGRESS = ['pending', 'running', 'cancel_requested'];

type EditableMessage = Pick<ChatMessage, 'id' | 'created_at' | 'role' | 'kind' | 'status'>;

/** Une réponse est en cours : modifier ou envoyer est impossible pour l'instant. */
export function hasReplyInProgress(messages: readonly Pick<ChatMessage, 'status'>[]): boolean {
  return messages.some((m) => IN_PROGRESS.includes(m.status));
}

/**
 * Antoine peut-il modifier ce message ? Oui s'il l'a écrit lui-même (ni réponse de l'IA, ni rapport ou événement
 * automatique), dans une discussion libre ou celle du Master (jamais une session de travail de chantier ni un ancien
 * pilotage), et qu'aucune réponse n'est en cours.
 */
export function canEditMessage(
  chat: Pick<Chat, 'kind'>,
  message: Pick<ChatMessage, 'role' | 'kind'>,
  messages: readonly Pick<ChatMessage, 'status'>[],
): boolean {
  if (chat.kind !== 'free' && chat.kind !== 'master') return false;
  if (message.role !== 'user' || message.kind !== 'text') return false;
  return !hasReplyInProgress(messages);
}

/** Ordre du serveur : date de création, puis identifiant à date égale. */
function isAfter(a: EditableMessage, b: EditableMessage): boolean {
  const order = compareMessages(a, b);
  return order !== 0 ? order > 0 : a.id > b.id;
}

/** Messages retirés par la modification de ce message : tous ceux qui viennent après lui. */
export function messagesRemovedByEdit<T extends EditableMessage>(messages: readonly T[], messageId: string): T[] {
  const target = messages.find((m) => m.id === messageId);
  if (!target) return [];
  return messages.filter((m) => m.id !== messageId && isAfter(m, target));
}

/** Phrases à montrer sous le champ de modification (vide : rien à signaler). */
export function editNotices(chat: Pick<Chat, 'kind'>, removedCount: number): string[] {
  const notices: string[] = [];
  if (removedCount > 0) notices.push('Les messages qui suivent seront remplacés par une nouvelle réponse.');
  if (chat.kind === 'master') notices.push('Les actions déjà faites (chantiers lancés, fusions…) ne sont pas annulées.');
  return notices;
}

/** Le texte modifié peut-il partir ? Il peut être vide seulement si le message a des pièces jointes. */
export function canSendEdit(text: string, attachmentCount: number): boolean {
  return text.trim() !== '' || attachmentCount > 0;
}
