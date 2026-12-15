// La question du Master à Antoine (bloc « question »). Le bloc n'a qu'une clé « texte » (le moteur installé à part refuse
// toute autre clé) : la structure est donc écrite DANS ce texte.
//
//   Un seul écran ou deux ?                       ← la question, courte et complète
//   Pourquoi : l’accueil attend ce choix.         ← facultatif
//   - Un seul écran (conseillé)                   ← facultatif : 2 à 4 choix
//   - Deux écrans
//
// Un texte qui n'a pas cette forme (ancienne question libre) est gardé tel quel, sans choix.
import type { ChatMessage } from './database.ts';
import type { ActionResult } from './master-blocks.ts';

export type QuestionChoice = { label: string; recommended: boolean };

export type ParsedQuestion = {
  question: string;
  /** Ce qui est bloqué et ce que la réponse change, ou chaîne vide. */
  why: string;
  choices: QuestionChoice[];
};

const CHOICE = /^-\s+(.+)$/;
const WHY = /^Pourquoi\s*:\s*(.*)$/i;
const RECOMMENDED = /\s*\(\s*conseill[ée]e?\s*\)\s*\.?$/i;
const MIN_CHOICES = 2;
const MAX_CHOICES = 4;

export function parseQuestion(texte: string): ParsedQuestion {
  const raw = typeof texte === 'string' ? texte.normalize('NFC').trim() : '';
  const free: ParsedQuestion = { question: raw, why: '', choices: [] };
  const [first, ...rest] = raw
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  if (!first || CHOICE.test(first) || WHY.test(first)) return free;

  let why = '';
  const choices: QuestionChoice[] = [];
  for (const line of rest) {
    const choice = CHOICE.exec(line);
    if (choice) {
      const label = choice[1].replace(RECOMMENDED, '').trim();
      if (!label) return free;
      // Un seul choix conseillé : le premier marqué.
      choices.push({ label, recommended: RECOMMENDED.test(choice[1]) && !choices.some((c) => c.recommended) });
      continue;
    }
    const reason = WHY.exec(line);
    if (!reason || why) return free;
    why = reason[1].trim();
  }
  if (choices.length > 0 && (choices.length < MIN_CHOICES || choices.length > MAX_CHOICES)) return free;
  return { question: first, why, choices };
}

/** Message envoyé quand Antoine touche un choix : il se comprend tout seul, sans la question sous les yeux. */
export function answerMessage(question: string, choice: string): string {
  const line = question.replace(/\s+/g, ' ').trim();
  const short = line.length > 200 ? `${line.slice(0, 199).trimEnd()}…` : line;
  return `Réponse à ta question « ${short} » : ${choice}`;
}

const ANSWER_PREFIX = 'Réponse à ta question « ';
const ANSWER_SEP = ' » : ';

/**
 * Inverse de answerMessage : { question (déjà abrégée), choice } ou null si le texte n'a pas cette forme. Un « » : » dans la
 * question rend la coupure ambiguë (la première est retenue) : pour rattacher un message à une question connue, utiliser
 * answerChoice.
 */
export function parseAnswerMessage(content: string): { question: string; choice: string } | null {
  if (typeof content !== 'string' || !content.startsWith(ANSWER_PREFIX)) return null;
  const at = content.indexOf(ANSWER_SEP, ANSWER_PREFIX.length);
  if (at <= ANSWER_PREFIX.length) return null;
  const choice = content.slice(at + ANSWER_SEP.length);
  if (!choice.trim()) return null;
  return { question: content.slice(ANSWER_PREFIX.length, at), choice };
}

/** Le choix contenu dans un message de réponse à CETTE question (même abrègement que answerMessage), ou null. */
export function answerChoice(content: string, question: string): string | null {
  const head = answerMessage(question, '');
  if (typeof content !== 'string' || !content.startsWith(head)) return null;
  const choice = content.slice(head.length);
  return choice.trim() ? choice : null;
}

/** Texte de la dernière question exécutée d'une réponse (même règle que la vue SQL open_questions), ou null. */
export function latestQuestion(actions: ActionResult[] | null | undefined): string | null {
  if (!Array.isArray(actions)) return null;
  for (let i = actions.length - 1; i >= 0; i--) {
    const a = actions[i];
    if (a?.kind === 'question' && a.status === 'done') return typeof a.message === 'string' ? a.message : '';
  }
  return null;
}

/**
 * Titre de l'onglet du navigateur : « (2) IA Master » tant que des questions attendent. Les pages de l'app n'ont pas de
 * titre : sans nom à la suite, le navigateur retirerait l'espace de « (2) ». Sans effet si on l'applique deux fois.
 */
export function titleWithCount(title: string, count: number): string {
  const base = title.replace(/^\(\d+\)(\s+|$)/, '').trim() || 'IA Master';
  return count > 0 ? `(${count}) ${base}` : base;
}

export type QuestionState = 'open' | 'answered' | 'replaced';

export const QUESTION_STATE_LABELS: Record<QuestionState, string> = {
  open: 'À toi de répondre',
  answered: 'Répondu',
  replaced: 'Remplacée',
};

/**
 * Où en est la question posée par le message `messageId`, d'après les messages de la conversation (du plus ancien au
 * plus récent). Répondu : Antoine a écrit après. Remplacée : une question plus récente est arrivée avant qu'il écrive.
 * Les rapports et informations automatiques ne sont pas une réponse.
 */
export function questionState(
  messages: Pick<ChatMessage, 'id' | 'role' | 'kind' | 'status' | 'actions'>[],
  messageId: string,
): QuestionState {
  const at = messages.findIndex((m) => m.id === messageId);
  if (at < 0) return 'open';
  for (const m of messages.slice(at + 1)) {
    if (m.role === 'user' && m.kind === 'text') return 'answered';
    if (m.role === 'assistant' && m.status === 'done' && latestQuestion(m.actions) !== null) return 'replaced';
  }
  return 'open';
}
