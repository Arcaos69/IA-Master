// Petites règles pures de la zone de saisie : noms de fichiers collés, brouillons, texte copié d'un message.

const EXT_BY_TYPE: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
};

/** Le navigateur appelle « image.png » toute capture collée : ce n'est pas un vrai nom. */
const GENERIC_NAME = /^image\.(png|jpe?g|gif|webp)$/i;

const two = (n: number) => String(n).padStart(2, '0');

/**
 * Nom d'un fichier collé : celui du fichier s'il en a un vrai, sinon « capture-2026-12-09-14h32.png ».
 * `now` est l'heure locale de la capture.
 */
export function pastedFileName(name: string, type: string, now: Date): string {
  const clean = name.trim();
  if (clean && !GENERIC_NAME.test(clean)) return clean;
  const fromName = /\.([A-Za-z0-9]+)$/.exec(clean)?.[1];
  const ext = EXT_BY_TYPE[type.toLowerCase()] ?? (fromName ? fromName.toLowerCase() : 'png');
  const day = `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
  return `capture-${day}-${two(now.getHours())}h${two(now.getMinutes())}.${ext}`;
}

export type SendKey = {
  key: string;
  ctrl?: boolean;
  meta?: boolean;
  shift?: boolean;
  /** Une réponse s'écrit. */
  active: boolean;
  /** Un envoi est en cours. */
  sending: boolean;
};

/**
 * Que fait une touche dans la zone de texte ? « send » : envoyer ; « queue » : mettre en file d'attente (Ctrl/Cmd + Entrée
 * toujours, Entrée seule pendant une réponse ou un envoi) ; « none » : la touche garde son effet normal (Maj + Entrée = retour
 * à la ligne).
 */
export function enterAction(k: SendKey): 'send' | 'queue' | 'none' {
  if (k.key !== 'Enter' || k.shift) return 'none';
  if (k.ctrl || k.meta) return 'queue';
  return k.active || k.sending ? 'queue' : 'send';
}

/** Clé de stockage local du brouillon d'une discussion. */
export function draftKey(chatId: string): string {
  return `ia-master:brouillon:${chatId}`;
}

/**
 * Texte copié par le bouton Copier d'un message : son Markdown tel quel.
 * Sans texte (message avec seulement des fichiers), on liste les noms des fichiers.
 */
export function messageCopyText(message: { content?: string | null; attachments?: { name: string }[] | null }): string {
  const text = (message.content ?? '').trim();
  if (text) return text;
  return (message.attachments ?? []).map((a) => a.name).join('\n');
}
