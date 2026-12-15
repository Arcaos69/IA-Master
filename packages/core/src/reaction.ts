// Réaction du Master : un simple emoji posé sur le message d'Antoine, sans bulle de réponse.
import type { ChatMessage } from './database.ts';
import { type ActionResult, isReactionEmoji, type ReactionEmoji, splitMasterMessage } from './master-blocks.ts';

/** Les seuls champs lus : un message complet convient, un test peut n'en donner que quelques-uns. */
export type ReactionMessage = Pick<ChatMessage, 'id' | 'role' | 'content' | 'actions' | 'status' | 'kind'>;

/** L'emoji d'une réaction réussie dans les résultats d'actions (le dernier), sinon null. */
function reactionOf(actions: ActionResult[] | null | undefined): ReactionEmoji | null {
  let found: ReactionEmoji | null = null;
  for (const a of actions ?? []) if (a.kind === 'reagir' && a.status === 'done' && isReactionEmoji(a.message)) found = a.message;
  return found;
}

/**
 * Réponse du Master qui n'est qu'une réaction : terminée, aucun texte (une fois les blocs retirés), un seul bloc,
 * « reagir », exécuté avec succès. Alors pas de bulle.
 */
export function isReactionOnly(message: Pick<ReactionMessage, 'role' | 'content' | 'actions' | 'status'>): boolean {
  if (message.role !== 'assistant' || message.status !== 'done') return false;
  const actions = message.actions ?? [];
  if (actions.length !== 1 || reactionOf(actions) === null) return false;
  return isReactionContent(message.content);
}

/** Le texte du Master ne contient, blocs retirés, rien d'autre qu'un seul bloc « reagir » valide (avant même l'exécution). */
export function isReactionContent(content: string | null | undefined): boolean {
  const parts = splitMasterMessage(content ?? '');
  return parts.length === 1 && parts[0].kind === 'action' && parts[0].parsed.ok && parts[0].parsed.block.kind === 'reagir';
}

/**
 * Pour chaque message d'Antoine (role user, kind text) : l'emoji dont le Master l'a marqué. Une réaction va sur le
 * dernier message d'Antoine qui la précède (messages dans l'ordre de la conversation) ; sans message d'Antoine avant
 * elle, rien. La dernière réaction l'emporte.
 */
export function reactionsByMessage(messages: readonly Pick<ReactionMessage, 'id' | 'role' | 'kind' | 'actions'>[]): Map<string, ReactionEmoji> {
  const map = new Map<string, ReactionEmoji>();
  let target: string | null = null;
  for (const m of messages) {
    if (m.role === 'user') {
      if (m.kind === 'text') target = m.id;
      continue;
    }
    const emoji = reactionOf(m.actions);
    if (emoji && target) map.set(target, emoji);
  }
  return map;
}

/** Libellé d'accessibilité de la pastille. */
export function reactionLabel(emoji: ReactionEmoji): string {
  return `Le Master a réagi : ${emoji}`;
}
