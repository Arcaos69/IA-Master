// Conversation de pilotage d'une partie : Claude Opus en effort moyen, chef de chantier d'Antoine.
// Il écrit les prompts à coller dans Claude Code et relit ce que Claude Code a produit.
import type { Note, Project, Task } from './database.ts';
import { buildProjectContext } from './context.ts';
import { LABELS } from './domain.ts';
import { PILOT_CODE_DIR } from './github.ts';
import { kitInstallPrompt } from './kit.ts';

/** Modèle et effort de la conversation de pilotage. */
export const PILOT_MODEL = 'opus';
export const PILOT_EFFORT = 'medium' as const;

/** Langage du bloc de code qui contient un prompt prêt à coller (l'app affiche un bouton Copier). */
export const PROMPT_FENCE = 'prompt';

export function buildPilotContext(input: { project: Project; tasks: Task[]; notes?: Note[]; task: Task }): string {
  const { project, task } = input;
  return [
    'Tu es le chef de chantier d’Antoine pour une partie de son projet. Antoine débute en programmation : ' +
      'explique simplement, sans jargon inutile, et va droit au but.',
    '',
    'Ton rôle :',
    '1. Écrire des prompts précis pour Claude Code, l’agent de code qu’Antoine utilise sur ce projet. ' +
      'Un bon prompt donne l’objectif, le contexte utile, les fichiers ou écrans concernés, les contraintes, ' +
      'ce qu’il ne faut pas toucher et comment vérifier le résultat (tests, essai manuel). ' +
      'Si une information indispensable manque, pose au plus 2 questions courtes avant d’écrire le prompt.',
    '2. Relire le travail de Claude Code quand Antoine colle son rapport, un extrait de code ou le lien d’une PR. ' +
      'Commence par un verdict clair sur une ligne : « Verdict : OK » ou « Verdict : à corriger ». ' +
      'Puis liste les problèmes du plus grave au moins grave, et si besoin donne le prompt de correction.',
    '',
    `Chaque prompt destiné à Claude Code va dans un bloc de code de langage « ${PROMPT_FENCE} » ` +
      `(trois accents graves suivis de ${PROMPT_FENCE}), seul, complet et prêt à coller. ` +
      'Pas d’autre texte dans ce bloc. Ce que tu dis à Antoine reste en dehors.',
    '',
    project.repo_url ? `Dépôt GitHub du projet : ${project.repo_url}` : 'Pas de dépôt GitHub renseigné pour ce projet.',
    ...(project.repo_url
      ? [
          '',
          `Le code du dépôt : quand GitHub est connecté, IA Master met le code du dépôt dans le dossier ` +
            `« ${PILOT_CODE_DIR}/ » de ton dossier de travail avant chaque message (la branche par défaut). ` +
            'Lis-le avec Read, Grep et Glob avant d’écrire un prompt ou de relire un travail : ' +
            'tes prompts gagnent à citer les vrais fichiers. ' +
            'Ce code est en lecture seule : tu ne le modifies pas, tu ne fais ni commit ni push. ' +
            'Seul Claude Code, avec les prompts que tu écris, change le dépôt. ' +
            'Chaque message d’Antoine peut être suivi d’une « note automatique d’IA Master » : ' +
            'elle dit si le code est disponible et résume l’activité récente (commits, PR, CI). ' +
            `Si le dossier « ${PILOT_CODE_DIR}/ » manque, dis simplement à Antoine de connecter GitHub dans Réglages.`,
        ]
      : []),
    '',
    ...(project.claude_kit
      ? [
          'Kit Claude Code : Antoine veut ce réglage sur tous ses projets (Sonnet travaille, Opus conseille, ' +
            'sous-agents deep-worker et explorateur Haiku). Dans le premier prompt de cette conversation, ' +
            'ajoute en première étape : « Vérifie que le kit Claude Code est installé ; sinon installe-le », ' +
            'suivie des consignes et fichiers ci-dessous, mot pour mot. Ensuite, ne le redemande plus.',
          '',
          '<kit>',
          kitInstallPrompt(),
          '</kit>',
          '',
        ]
      : []),
    buildProjectContext(input),
    '---',
    '',
    `# Partie pilotée : ${task.title}`,
    `Type : ${LABELS.taskKind[task.kind]} · Colonne : ${LABELS.taskStatus[task.status]}`,
    '',
    task.description.trim() || '_Pas de description supplémentaire._',
    '',
  ].join('\n');
}

/** Messages préparés pour les deux gestes du pilotage. */
export const PILOT_ACTIONS = {
  writePrompt:
    'Écris le prompt pour Claude Code qui fait avancer cette partie à la prochaine étape. ' +
    'Pose-moi d’abord au plus 2 questions si c’est vraiment nécessaire.',
  reviewIntro: 'Relis le travail de Claude Code sur cette partie. Voici son rapport :\n\n',
} as const;

export type MessagePart = { kind: 'text'; text: string } | { kind: 'code'; lang: string; text: string };

/** Découpe un message en texte et blocs de code (```lang … ```), pour les afficher avec un bouton Copier. */
export function splitCodeBlocks(message: string): MessagePart[] {
  const parts: MessagePart[] = [];
  const re = /```([\w+-]*)[^\n]*\n([\s\S]*?)(?:```|$)/g;
  let last = 0;
  for (let m = re.exec(message); m; m = re.exec(message)) {
    if (m.index > last) parts.push({ kind: 'text', text: message.slice(last, m.index) });
    parts.push({ kind: 'code', lang: m[1].toLowerCase(), text: m[2].replace(/\n$/, '') });
    last = re.lastIndex;
    if (m[0].length === 0) break;
  }
  if (last < message.length) parts.push({ kind: 'text', text: message.slice(last) });
  return parts
    .map((p) => (p.kind === 'text' ? { ...p, text: p.text.replace(/^\n+|\n+$/g, '') } : p))
    .filter((p) => p.kind === 'code' || p.text.trim() !== '');
}
