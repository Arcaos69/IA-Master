// Messages envoyés tout de suite (« locaux ») et pièces jointes affichées hors de la bulle : règles pures, sans interface.
import { attachmentKind, type Attachment } from './attachments.ts';
import type { ChatMessage } from './database.ts';
import { compareMessages } from './chat.ts';

/** Message d'Antoine affiché avant que le serveur ne l'ait confirmé. */
export type LocalSend = {
  /** Identifiant local, stable : sert de clé d'affichage au vrai message qui le remplace. */
  id: string;
  chatId: string;
  content: string;
  attachments: Attachment[];
  /**
   * Dernier message de la conversation au moment de l'envoi : le vrai message est forcément plus récent
   * (même horloge, celle du serveur : pas de décalage entre l'appareil et la base).
   */
  after: Pick<ChatMessage, 'id' | 'created_at' | 'role'> | null;
};

type MatchableMessage = Pick<ChatMessage, 'id' | 'chat_id' | 'role' | 'content' | 'created_at' | 'attachments'> & {
  kind?: ChatMessage['kind'];
};

function pathsKey(list: readonly Pick<Attachment, 'path'>[] | null | undefined): string {
  return (list ?? [])
    .map((a) => a.path)
    .sort()
    .join('\n');
}

/**
 * Le vrai message qui correspond à un message local : même conversation, rôle « user », même texte et mêmes pièces
 * jointes, créé après le dernier message connu à l'envoi. Un vrai message ne remplace qu'un seul message local (le plus
 * ancien d'abord), pour que deux « ok » envoyés à la suite restent deux messages.
 * Renvoie, pour chaque vrai message reconnu, l'identifiant du message local qu'il remplace.
 */
export function matchLocals(messages: readonly MatchableMessage[], locals: readonly LocalSend[]): Map<string, string> {
  const result = new Map<string, string>();
  const taken = new Set<string>();
  const sorted = [...messages].sort(compareMessages);
  for (const local of locals) {
    const text = local.content.trim();
    const paths = pathsKey(local.attachments);
    const found = sorted.find(
      (m) =>
        !taken.has(m.id) &&
        m.role === 'user' &&
        (m.kind ?? 'text') === 'text' &&
        m.chat_id === local.chatId &&
        (m.content ?? '').trim() === text &&
        pathsKey(m.attachments) === paths &&
        (!local.after || compareMessages(m, local.after) > 0),
    );
    if (found) {
      taken.add(found.id);
      result.set(found.id, local.id);
    }
  }
  return result;
}

/** Message local mis sous la forme d'un message de la conversation (pour l'afficher avec la même bulle). */
export function localAsMessage(local: LocalSend, createdAt: string, ownerId = ''): ChatMessage {
  return {
    id: local.id,
    owner_id: ownerId,
    chat_id: local.chatId,
    role: 'user',
    content: local.content,
    status: 'done',
    engine_id: null,
    profile_id: null,
    model: null,
    error: null,
    usage: null,
    attachments: local.attachments,
    notice: null,
    kind: 'text',
    chantier_id: null,
    actions: [],
    created_at: createdAt,
    updated_at: createdAt,
  } as ChatMessage;
}

export type PhotoGrid = {
  /** Nombre de colonnes (1 : une seule grande photo). */
  columns: 1 | 2;
  /** Photos montrées. */
  shown: number;
  /** Photos cachées, annoncées par « +n » sur la dernière. */
  extra: number;
  /** Le dernier carreau occupe toute la rangée (3 photos : deux carreaux, puis un large). */
  lastSpansRow: boolean;
};

export const MAX_GRID_PHOTOS = 4;

/** Grille de photos d'un message : 1 grande, sinon 2 colonnes, 4 visibles au plus puis « +n ». */
export function photoGrid(count: number): PhotoGrid {
  const n = Math.max(0, Math.floor(count));
  if (n <= 1) return { columns: 1, shown: n, extra: 0, lastSpansRow: false };
  const shown = Math.min(n, MAX_GRID_PHOTOS);
  return { columns: 2, shown, extra: n - shown, lastSpansRow: shown % 2 === 1 };
}

/** Largeur maximale d'une photo dans la conversation : 240 px sur téléphone, 320 px sur ordinateur (jamais plus que la place). */
export function maxPhotoWidth(screenWidth: number): number {
  const wanted = screenWidth < 600 ? 240 : 320;
  return Math.max(120, Math.min(wanted, Math.floor(screenWidth * 0.8)));
}

/** Rapport hauteur/largeur par défaut tant que la photo n'est pas lue. */
export const DEFAULT_PHOTO_RATIO = 0.75;
/** Une photo très haute (capture d'écran) ne dépasse pas ce rapport hauteur/largeur. */
export const MAX_PHOTO_RATIO = 1.4;
/** Une photo très large (panorama) ne devient pas plus plate que ce rapport. */
export const MIN_PHOTO_RATIO = 0.4;

/**
 * Taille d'affichage d'une photo : la largeur maximale, la hauteur suit les proportions (bornées pour éviter une bande
 * ou une tour). Les petites images ne sont pas agrandies. Dimensions inconnues : proportions 4/3.
 */
export function photoSize(width: number | null | undefined, height: number | null | undefined, maxWidth: number): { width: number; height: number } {
  const known = !!width && !!height && width > 0 && height > 0;
  const ratio = known ? Math.min(MAX_PHOTO_RATIO, Math.max(MIN_PHOTO_RATIO, height! / width!)) : DEFAULT_PHOTO_RATIO;
  const w = known ? Math.min(maxWidth, width!) : maxWidth;
  // Petite image : on la garde nette, mais pas plus étroite qu'une vignette lisible.
  const shown = Math.round(Math.max(Math.min(w, maxWidth), Math.min(96, maxWidth)));
  return { width: shown, height: Math.round(shown * ratio) };
}

/** Taille lisible en français : « 512 o », « 340 Ko », « 1,2 Mo » (sans « ,0 » inutile). */
export function formatFileSize(bytes: number): string {
  const b = Math.max(0, bytes);
  if (b < 1024) return `${Math.round(b)} o`;
  const one = (n: number) => n.toFixed(1).replace(/\.0$/, '').replace('.', ',');
  if (b < 1024 * 1024) {
    const ko = b / 1024;
    return `${ko < 10 ? one(ko) : Math.round(ko)} Ko`;
  }
  if (b < 1024 * 1024 * 1024) {
    const mo = b / (1024 * 1024);
    return `${mo < 100 ? one(mo) : Math.round(mo)} Mo`;
  }
  return `${one(b / (1024 * 1024 * 1024))} Go`;
}

/** Type d'un fichier pour la carte : « PDF », « TXT », « CSV »… (l'extension en majuscules, sinon « Fichier »). */
export function fileTypeLabel(name: string, type = ''): string {
  const kind = attachmentKind(name, type);
  if (kind === 'pdf') return 'PDF';
  if (kind === 'image') return 'Photo';
  const m = /\.([A-Za-z0-9]{1,5})$/.exec(name);
  if (m) return m[1].toUpperCase();
  return kind === 'text' ? 'Texte' : 'Fichier';
}

/** « PDF · 1,2 Mo ». */
export function fileDescription(name: string, type: string, size: number): string {
  return `${fileTypeLabel(name, type)} · ${formatFileSize(size)}`;
}

/** Nom coupé au milieu en gardant l'extension : « rapport-trimes…2026.pdf ». */
export function shortenFileName(name: string, max = 30): string {
  if (max < 8 || name.length <= max) return name;
  const m = /\.[A-Za-z0-9]{1,5}$/.exec(name);
  const ext = m ? m[0] : '';
  const base = ext ? name.slice(0, -ext.length) : name;
  const room = max - ext.length - 1;
  if (room < 4) return `${name.slice(0, max - 1)}…`;
  const tail = Math.min(4, Math.floor(room / 3));
  const head = room - tail;
  return `${base.slice(0, head).trimEnd()}…${tail > 0 ? base.slice(-tail) : ''}${ext}`;
}
