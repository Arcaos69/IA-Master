// Pièces jointes des discussions : règles partagées par l'app (envoi) et le moteur (lecture par l'IA).

export type Attachment = {
  /** Chemin dans l'espace privé : <id du compte>/<id de la discussion>/<fichier>. */
  path: string;
  /** Nom d'origine, affiché dans la discussion. */
  name: string;
  /** Type MIME (image/png, application/pdf, text/plain…). */
  type: string;
  /** Taille en octets. */
  size: number;
};

export const ATTACHMENTS_BUCKET = 'pieces-jointes';
export const MAX_ATTACHMENTS = 10;
/** 20 Mo : au-delà, les IA lisent mal (et la limite gratuite du stockage est de 50 Mo). */
export const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;

const IMAGE_EXT = ['png', 'jpg', 'jpeg', 'gif', 'webp'];
const TEXT_EXT = [
  'txt', 'md', 'csv', 'tsv', 'json', 'xml', 'yaml', 'yml', 'html', 'css', 'js', 'ts', 'tsx', 'jsx',
  'py', 'java', 'c', 'cpp', 'h', 'cs', 'go', 'rs', 'php', 'rb', 'sh', 'sql', 'log', 'ini', 'toml',
];

export type AttachmentKind = 'image' | 'pdf' | 'text';

function extension(name: string): string {
  const m = /\.([A-Za-z0-9]+)$/.exec(name);
  return m ? m[1].toLowerCase() : '';
}

/** Genre de fichier lisible par les IA, ou null s'il n'est pas pris en charge. */
export function attachmentKind(name: string, type = ''): AttachmentKind | null {
  const ext = extension(name);
  const t = type.toLowerCase();
  if (IMAGE_EXT.includes(ext) || /^image\/(png|jpe?g|gif|webp)$/.test(t)) return 'image';
  if (ext === 'pdf' || t === 'application/pdf') return 'pdf';
  if (TEXT_EXT.includes(ext) || t.startsWith('text/')) return 'text';
  return null;
}

/** Extensions proposées par le sélecteur de fichiers. */
export const ACCEPTED_FILE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'application/pdf', 'text/*']
  .concat([...IMAGE_EXT, 'pdf', ...TEXT_EXT].map((e) => `.${e}`))
  .join(',');

/** Raison du refus d'un fichier, ou null s'il est accepté. */
export function attachmentProblem(name: string, type: string, size: number): string | null {
  if (!attachmentKind(name, type)) {
    return `« ${name} » : format non pris en charge (photos, PDF et fichiers texte uniquement).`;
  }
  if (size > MAX_ATTACHMENT_BYTES) return `« ${name} » dépasse 20 Mo.`;
  if (size <= 0) return `« ${name} » est vide.`;
  return null;
}

/** Nom de fichier sûr (sans accents, espaces ni caractères spéciaux), extension conservée. */
export function safeFileName(name: string): string {
  const ext = extension(name);
  const base = (ext ? name.slice(0, -(ext.length + 1)) : name)
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^A-Za-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return `${base || 'fichier'}${ext ? `.${ext}` : ''}`;
}

/** Chemin de rangement d'un nouveau fichier dans l'espace privé. */
export function attachmentPath(ownerId: string, chatId: string, name: string, unique: string): string {
  return `${ownerId}/${chatId}/${unique}-${safeFileName(name)}`;
}

/** Taille lisible : « 340 Ko », « 2,4 Mo ». */
export function formatSize(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} Ko`;
  return `${(bytes / (1024 * 1024)).toFixed(1).replace('.', ',')} Mo`;
}

/**
 * Consigne ajoutée au message pour que l'IA ouvre les fichiers, déposés par le moteur dans son
 * dossier de travail (`files` : chemins relatifs à ce dossier).
 */
export function attachmentsInstruction(files: { localPath: string; name: string; type: string }[]): string {
  if (files.length === 0) return '';
  const lines = files.map((f) => {
    const kind = attachmentKind(f.name, f.type);
    const label = kind === 'image' ? 'image' : kind === 'pdf' ? 'PDF' : 'texte';
    return `- ${f.localPath} (${label}, nom d'origine : ${f.name})`;
  });
  return (
    `Antoine a joint ${files.length > 1 ? `${files.length} fichiers` : 'un fichier'}, ` +
    `déposé${files.length > 1 ? 's' : ''} dans ton dossier de travail :\n${lines.join('\n')}\n` +
    'Ouvre-les avec ton outil de lecture de fichiers avant de répondre, et appuie ta réponse sur leur contenu.'
  );
}
