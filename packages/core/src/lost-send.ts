// Envoi échoué dont l'écran a été quitté : le texte et les fichiers reviennent dans la zone de saisie de LEUR discussion,
// tout de suite si elle est à l'écran, sinon à sa prochaine ouverture.
import { type Attachment } from './attachments.ts';
import { restoreToDraft } from './send-queue.ts';

export type LostSend = { text: string; files: Attachment[] };
type Restore = (lost: LostSend) => void;

/** `load` et `save` : le brouillon rangé d'une discussion. Les fichiers joints, eux, restent en mémoire (comme à l'écran). */
export function createLostSends(load: (chatId: string) => string, save: (chatId: string, text: string) => void) {
  const screens = new Map<string, Restore>();
  const waiting = new Map<string, Attachment[]>();

  return {
    /** L'écran d'une discussion s'annonce (il reçoit les fichiers en attente) ; renvoie la fonction de départ. */
    attach(chatId: string, restore: Restore): () => void {
      screens.set(chatId, restore);
      const files = waiting.get(chatId);
      if (files) {
        waiting.delete(chatId);
        restore({ text: '', files });
      }
      return () => {
        if (screens.get(chatId) === restore) screens.delete(chatId);
      };
    },
    recover(chatId: string, lost: LostSend): void {
      const screen = screens.get(chatId);
      if (screen) return screen(lost);
      const back = restoreToDraft(load(chatId), waiting.get(chatId) ?? [], { id: '', ...lost });
      save(chatId, back.text);
      if (back.files.length > 0) waiting.set(chatId, back.files);
    },
  };
}
