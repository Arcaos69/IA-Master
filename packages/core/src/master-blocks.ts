// Actions du Master : des blocs de code balisés dans sa réponse, que le MOTEUR analyse une fois la réponse terminée.
//
//   ```chantier   {"titre": "…", "prompt": "…"}              créer un chantier (mis en file tout de suite)
//                 + "apres": "3f9a1c2b" (ou "precedent")      optionnel : ne démarre qu'une fois ce chantier fusionné
//   ```corriger   {"chantier": "3f9a1c2b", "prompt": "…"}     relancer le chantier avec un prompt de correction
//                 + "apres": "53459871" (ou "precedent")      optionnel : la relance ne démarre qu'une fois ce chantier fusionné
//                 + "renfort": true (chantier et corriger)    optionnel : ce passage-là se fait avec Claude Opus
//   ```fusionner  {"chantier": "3f9a1c2b"}                   fusionner la PR (après vérification côté serveur)
//   ```fermer     {"chantier": "3f9a1c2b", "raison": "…"}     abandonner un chantier
//   ```note       {"texte": "…"}                              ajouter une « prochaine étape »
//   ```terminer   {"etape": "1a2b3c4d"}                       marquer une prochaine étape comme faite (elle disparaît)
//   ```question   {"texte": "…"}                              demander une décision à Antoine
//   ```reagir     {"emoji": "👍"}                             réagir d'un emoji au message d'Antoine (au plus un par réponse)
//
// L'analyse est stricte : un seul objet JSON par bloc, types vérifiés, aucune clé inconnue. Un bloc invalide n'est pas
// exécuté : l'erreur est renvoyée au Master (et affichée à Antoine), jamais ignorée en silence.

/** Valeur de « apres » qui désigne le chantier créé juste avant, dans la même réponse. */
export const PREVIOUS_CHANTIER = 'precedent';

/** Emojis que le Master peut poser en réaction sur un message d'Antoine (liste fermée). */
export const REACTION_EMOJIS = ['👍', '✅', '👌', '👀', '🙏'] as const;
export type ReactionEmoji = (typeof REACTION_EMOJIS)[number];

export function isReactionEmoji(value: unknown): value is ReactionEmoji {
  return typeof value === 'string' && (REACTION_EMOJIS as readonly string[]).includes(value);
}

export const BLOCK_KINDS =['chantier', 'corriger', 'fusionner', 'fermer', 'note', 'terminer', 'question', 'reagir'] as const;
export type BlockKind = (typeof BLOCK_KINDS)[number];

export type MasterBlock =
  | { kind: 'chantier'; titre: string; prompt: string; apres?: string; renfort?: true }
  | { kind: 'corriger'; chantier: string; prompt: string; apres?: string; renfort?: true }
  | { kind: 'fusionner'; chantier: string }
  | { kind: 'fermer'; chantier: string; raison: string }
  | { kind: 'note'; texte: string }
  | { kind: 'terminer'; etape: string }
  | { kind: 'question'; texte: string }
  | { kind: 'reagir'; emoji: ReactionEmoji };

/** Erreur d'un bloc dont la clôture manque : pendant que le Master écrit, ce n'est pas une faute, juste un bloc pas fini. */
export const UNCLOSED_BLOCK_ERROR = 'bloc jamais fermé (réponse coupée ?).';

/** Blocs exécutés par réponse : au-delà, les suivants sont refusés (garde-fou). */
export const MAX_BLOCKS_PER_REPLY = 9;
export const TITLE_MAX = 120;
export const PROMPT_MIN = 20;
export const PROMPT_MAX = 30_000;

export type ParsedBlock =
  | { ok: true; index: number; lang: BlockKind; block: MasterBlock }
  | { ok: false; index: number; lang: BlockKind; error: string };

/** Ce que le moteur écrit dans chat_messages.actions pour chaque bloc, dans l'ordre. */
export type ActionResult = {
  kind: BlockKind;
  /** done : fait. queued : mis en file ou en attente de tests. refused : refusé avec une raison. invalid : bloc illisible. error : échec technique. */
  status: 'done' | 'queued' | 'refused' | 'invalid' | 'error';
  /** Phrase lisible : ce qui s'est passé, ou pourquoi c'est refusé. */
  message: string;
  chantier_id?: string;
  /** Le prochain passage de ce chantier se fera en renfort Opus (la carte l'affiche). */
  renfort?: boolean;
};

export type MasterPart =
  | { kind: 'text'; text: string }
  | { kind: 'code'; lang: string; text: string }
  | { kind: 'action'; parsed: ParsedBlock };

// ---------------------------------------------------------------------------
// Découpage du message en texte, code et blocs d'action
// ---------------------------------------------------------------------------

const OPEN = /^(`{3,})[ \t]*([^\s`]*)[^`]*$/;

/**
 * Parcourt le message ligne à ligne. Une clôture compte au moins autant d'accents graves que l'ouverture : un bloc
 * ouvert avec quatre accents graves peut donc contenir des blocs de trois (utile dans un prompt). Un bloc jamais fermé
 * (message coupé) est signalé comme tel.
 */
function scan(message: string): { before: string; fence: number; lang: string; body: string; closed: boolean }[] {
  const lines = message.split('\n');
  const out: { before: string; fence: number; lang: string; body: string; closed: boolean }[] = [];
  let pending: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const open = OPEN.exec(lines[i].replace(/\r$/, ''));
    if (!open) {
      pending.push(lines[i]);
      continue;
    }
    const fence = open[1].length;
    const body: string[] = [];
    let closed = false;
    let j = i + 1;
    for (; j < lines.length; j++) {
      const close = /^(`{3,})[ \t]*$/.exec(lines[j].replace(/\r$/, ''));
      if (close && close[1].length >= fence) {
        closed = true;
        break;
      }
      body.push(lines[j]);
    }
    out.push({ before: pending.join('\n'), fence, lang: open[2].toLowerCase(), body: body.join('\n'), closed });
    pending = [];
    i = j;
  }
  out.push({ before: pending.join('\n'), fence: 0, lang: '', body: '', closed: true });
  return out;
}

function isBlockKind(lang: string): lang is BlockKind {
  return (BLOCK_KINDS as readonly string[]).includes(lang);
}

// ---------------------------------------------------------------------------
// Validation stricte
// ---------------------------------------------------------------------------

type Fields = Record<string, unknown>;

class Invalid extends Error {}

/** Texte attendu : chaîne, rognée, de `min` à `max` caractères. */
function text(fields: Fields, key: string, min: number, max: number, optional = false): string {
  const value = fields[key];
  if (value === undefined && optional) return '';
  if (typeof value !== 'string') throw new Invalid(`« ${key} » doit être un texte.`);
  const trimmed = value.trim();
  if (trimmed.length < min) throw new Invalid(min <= 1 ? `« ${key} » est vide.` : `« ${key} » est trop court (${min} caractères au moins).`);
  if (trimmed.length > max) throw new Invalid(`« ${key} » est trop long (${max} caractères au plus).`);
  return trimmed;
}

function onlyKeys(fields: Fields, allowed: readonly string[]): void {
  const extra = Object.keys(fields).filter((k) => !allowed.includes(k));
  if (extra.length) throw new Invalid(`clé inconnue : ${extra.map((k) => `« ${k} »`).join(', ')} (attendu : ${allowed.join(', ')}).`);
}

/** « apres » : l'identifiant (6 à 36 caractères) d'un chantier du projet, ou « precedent » (le chantier créé juste avant). */
function afterRef(value: unknown): string {
  if (typeof value !== 'string') throw new Invalid('« apres » doit être un texte.');
  const ref = value.trim().toLowerCase();
  if (ref === PREVIOUS_CHANTIER || ref === 'précédent') return PREVIOUS_CHANTIER;
  if (!/^[0-9a-f-]{6,36}$/.test(ref)) {
    throw new Invalid(`« apres » doit être l’identifiant d’un chantier (8 caractères entre crochets dans l’état des chantiers) ou « ${PREVIOUS_CHANTIER} ».`);
  }
  return ref;
}

/** Clé facultative à deux valeurs : absente vaut false, tout autre type qu'un booléen est refusé. */
function flag(fields: Fields, key: string): boolean {
  const value = fields[key];
  if (value !== undefined && typeof value !== 'boolean') throw new Invalid(`« ${key} » doit être true ou false, sans guillemets.`);
  return value === true;
}

function validate(kind: BlockKind, fields: Fields): MasterBlock {
  switch (kind) {
    case 'chantier': {
      onlyKeys(fields, ['titre', 'prompt', 'apres', 'renfort']);
      const apres = fields.apres === undefined ? null : afterRef(fields.apres);
      return {
        kind,
        titre: text(fields, 'titre', 3, TITLE_MAX).replace(/\s+/g, ' '),
        prompt: text(fields, 'prompt', PROMPT_MIN, PROMPT_MAX),
        ...(apres ? { apres } : {}),
        ...(flag(fields, 'renfort') ? { renfort: true } : {}),
      };
    }
    case 'corriger': {
      onlyKeys(fields, ['chantier', 'prompt', 'apres', 'renfort']);
      const apres = fields.apres === undefined ? null : afterRef(fields.apres);
      return {
        kind,
        chantier: text(fields, 'chantier', 6, 36),
        prompt: text(fields, 'prompt', PROMPT_MIN, PROMPT_MAX),
        ...(apres ? { apres } : {}),
        ...(flag(fields, 'renfort') ? { renfort: true } : {}),
      };
    }
    case 'fusionner':
      onlyKeys(fields, ['chantier']);
      return { kind, chantier: text(fields, 'chantier', 6, 36) };
    case 'fermer':
      onlyKeys(fields, ['chantier', 'raison']);
      return { kind, chantier: text(fields, 'chantier', 6, 36), raison: text(fields, 'raison', 0, 500, true) };
    case 'note':
      onlyKeys(fields, ['texte']);
      return { kind, texte: text(fields, 'texte', 1, 2000) };
    case 'terminer':
      onlyKeys(fields, ['etape']);
      return { kind, etape: text(fields, 'etape', 1, 36) };
    case 'question':
      onlyKeys(fields, ['texte']);
      return { kind, texte: text(fields, 'texte', 1, 1000) };
    case 'reagir': {
      onlyKeys(fields, ['emoji']);
      const emoji = fields.emoji;
      if (typeof emoji !== 'string') throw new Invalid('« emoji » doit être un texte.');
      const clean = emoji.trim();
      if (!isReactionEmoji(clean)) throw new Invalid(`« emoji » non autorisé : ${REACTION_EMOJIS.join(' ')} seulement.`);
      return { kind, emoji: clean };
    }
  }
}

/** Un bloc : JSON → bloc validé, ou message d'erreur lisible (jamais d'exception). */
export function parseBlock(lang: BlockKind, body: string): { ok: true; block: MasterBlock } | { ok: false; error: string } {
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    return { ok: false, error: 'JSON illisible (un seul objet, guillemets doubles, retours à la ligne écrits \\n).' };
  }
  if (typeof json !== 'object' || json === null || Array.isArray(json)) {
    return { ok: false, error: 'le bloc doit contenir un seul objet JSON.' };
  }
  try {
    return { ok: true, block: validate(lang, json as Fields) };
  } catch (e) {
    if (e instanceof Invalid) return { ok: false, error: e.message };
    throw e;
  }
}

/** Le message du Master en texte, blocs de code et blocs d'action (dans l'ordre, pour l'afficher et l'exécuter). */
export function splitMasterMessage(message: string): MasterPart[] {
  const parts: MasterPart[] = [];
  const addText = (t: string) => {
    const clean = t.replace(/^\n+|\n+$/g, '');
    if (clean.trim()) parts.push({ kind: 'text', text: clean });
  };
  let index = 0;
  for (const chunk of scan(message)) {
    addText(chunk.before);
    if (chunk.fence === 0) continue;
    if (!isBlockKind(chunk.lang)) {
      parts.push({ kind: 'code', lang: chunk.lang, text: chunk.body });
      continue;
    }
    const lang = chunk.lang;
    const i = index++;
    if (!chunk.closed) {
      parts.push({ kind: 'action', parsed: { ok: false, index: i, lang, error: UNCLOSED_BLOCK_ERROR } });
    } else if (i >= MAX_BLOCKS_PER_REPLY) {
      parts.push({ kind: 'action', parsed: { ok: false, index: i, lang, error: `trop de blocs (${MAX_BLOCKS_PER_REPLY} au plus par réponse).` } });
    } else {
      const r = parseBlock(lang, chunk.body);
      parts.push({ kind: 'action', parsed: r.ok ? { ok: true, index: i, lang, block: r.block } : { ok: false, index: i, lang, error: r.error } });
    }
  }
  return parts;
}

/** Les blocs d'action de la réponse, dans l'ordre. */
export function parseMasterBlocks(message: string): ParsedBlock[] {
  return splitMasterMessage(message).flatMap((p) => (p.kind === 'action' ? [p.parsed] : []));
}
