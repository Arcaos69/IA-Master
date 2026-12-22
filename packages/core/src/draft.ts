/** Brouillon de la zone de saisie, tenu hors de l'écran : taper ne redessine que ceux qui s'y abonnent. */
export type Draft = {
  get: () => string;
  set: (text: string) => void;
  subscribe: (listener: () => void) => () => void;
  /** Passe à une autre discussion : enregistre la précédente, puis relit le brouillon de la nouvelle. */
  open: (chatId: string) => void;
  /** Enregistre tout de suite ce qui ne l'est pas encore (départ de la page, changement de discussion). */
  flush: () => void;
};

/**
 * Les écritures sont regroupées : une au plus par `delayMs` pendant la frappe. Un texte vidé (message envoyé)
 * s'enregistre immédiatement, pour qu'il ne revienne jamais.
 */
export function createDraft(
  load: (chatId: string) => string,
  save: (chatId: string, text: string) => void,
  delayMs = 400,
): Draft {
  let text = '';
  let chat: string | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const listeners = new Set<() => void>();

  const change = (value: string) => {
    if (value === text) return;
    text = value;
    listeners.forEach((listener) => listener());
  };
  const flush = () => {
    if (timer === null) return;
    clearTimeout(timer);
    timer = null;
    if (chat !== null) save(chat, text);
  };

  return {
    get: () => text,
    set: (value) => {
      if (value === text) return;
      change(value);
      // Tant qu'aucune discussion n'est ouverte, on n'écrit rien (le texte vide effacerait son brouillon).
      if (chat === null) return;
      if (timer === null) timer = setTimeout(flush, delayMs);
      if (!value) flush();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    open: (chatId) => {
      flush();
      chat = chatId;
      change(load(chatId));
    },
    flush,
  };
}
