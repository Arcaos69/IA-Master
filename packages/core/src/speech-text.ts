// Texte à lire à voix haute : nettoyage d'une réponse de l'IA (markdown, code, blocs du Master, emojis, URL)
// et découpage en phrases pour lire au fur et à mesure. Fonctions pures.

import { BLOCK_KINDS } from './master-blocks.ts';

/** Ce qui remplace un bloc de code dans la lecture. */
export const CODE_BLOCK_SPOKEN = '(bloc de code, voir à l’écran)';

const MASTER_LANGS: readonly string[] = BLOCK_KINDS;

// Emojis, pictogrammes, sélecteurs de variation, liaisons et drapeaux.
const EMOJI = /[\p{Extended_Pictographic}\p{Regional_Indicator}‍️⃣]/gu;

/** Retire les blocs ``` ... ``` : blocs du Master supprimés, autres blocs remplacés par une mention. Gère un bloc non refermé (réponse en cours). */
function stripFences(text: string): string {
  const lines = text.split('\n');
  const out: string[] = [];
  let inFence = false;
  let master = false;
  let fenceChar = '';
  for (const line of lines) {
    const m = /^\s*(```+|~~~+)\s*([^\s`]*)/.exec(line);
    if (!inFence) {
      if (m) {
        inFence = true;
        fenceChar = m[1]![0]!;
        master = MASTER_LANGS.includes((m[2] ?? '').toLowerCase());
        if (!master) out.push(CODE_BLOCK_SPOKEN);
        continue;
      }
      out.push(line);
    } else if (m && m[1]![0] === fenceChar && (m[2] ?? '') === '' && /^\s*(```+|~~~+)\s*$/.test(line)) {
      inFence = false;
      master = false;
    }
  }
  return out.join('\n');
}

/** Texte brut prononçable à partir d'un message en markdown. */
export function cleanForSpeech(markdown: string): string {
  let t = stripFences(markdown ?? '');
  t = t.replace(/`([^`\n]+)`/g, '$1');
  t = t.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1');
  t = t.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');
  t = t.replace(/<(https?:\/\/[^>\s]+)>/g, '');
  t = t.replace(/\b(?:https?:\/\/|www\.)[^\s)>\]]+/gi, '');
  t = t.replace(/<[^>\n]+>/g, '');
  t = t.replace(/^\s{0,3}#{1,6}\s+/gm, '');
  t = t.replace(/^\s{0,3}>\s?/gm, '');
  t = t.replace(/^\s*[-*+]\s+\[[ xX]\]\s+/gm, '');
  t = t.replace(/^\s*[-*+]\s+/gm, '');
  t = t.replace(/^\s*\d+[.)]\s+/gm, '');
  t = t.replace(/^\s*([-*_])(\s*\1){2,}\s*$/gm, '');
  t = t.replace(/^\s*\|?[\s:|-]+\|[\s:|-]*$/gm, '');
  t = t.replace(/\|/g, ', ');
  t = t.replace(/(\*\*|__)(.+?)\1/g, '$2');
  t = t.replace(/(\*|_)(?=\S)(.+?)(?<=\S)\1/g, '$2');
  t = t.replace(/~~(.+?)~~/g, '$1');
  t = t.replace(/[*_`]+/g, '');
  t = t.replace(EMOJI, '');
  t = t.replace(/[ \t]+/g, ' ');
  t = t.replace(/ *\n */g, '\n').replace(/\n{2,}/g, '\n');
  return t.trim();
}

const MIN_CHUNK = 12;

/**
 * Découpe un texte propre en phrases à lire, à partir de la position `from`.
 * Seules les phrases terminées (ponctuation puis espace ou saut de ligne) sont rendues ;
 * avec `final`, la fin du texte est rendue aussi. `next` est la position à fournir au prochain appel.
 */
export function takeSpeechChunks(text: string, from: number, final = false): { chunks: string[]; next: number } {
  const chunks: string[] = [];
  let start = Math.min(Math.max(from, 0), text.length);
  let i = start;
  while (i < text.length) {
    const c = text[i]!;
    const after = text[i + 1];
    const boundary = c === '\n' || (/[.!?…;:]/.test(c) && after !== undefined && /\s/.test(after));
    if (boundary) {
      const piece = text.slice(start, i + 1).trim();
      if (piece.length >= MIN_CHUNK || c === '\n') {
        if (piece) chunks.push(piece);
        start = i + 1;
      }
    }
    i++;
  }
  if (final) {
    const piece = text.slice(start).trim();
    if (piece) chunks.push(piece);
    start = text.length;
  }
  return { chunks, next: start };
}

/** Phrase dite quand la réponse de l'IA est en erreur. */
export const SPOKEN_ERROR_TEXT = 'Désolé, je n’ai pas pu répondre.';
