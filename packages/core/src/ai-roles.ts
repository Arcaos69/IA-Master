// Quelle IA fait le Master, laquelle fait les chantiers ? Des conseils (jamais des blocages, sauf une exception) et la
// règle qui, d'après les IA prêtes et le choix enregistré, donne l'IA à utiliser. Fonctions pures : l'app (Réglages,
// conversation du Master) et le moteur (réactions automatiques, file des chantiers) s'appuient sur les mêmes règles.
//
// Sans choix enregistré, rien ne change : Master sur Claude Opus, chantiers sur Claude Sonnet (MASTER_MODEL, WORKER_MODEL).
import { shortProfileLabel } from './chat.ts';
import type { AiChoice, EngineProfile } from './database.ts';
import type { EngineTool } from './domain.ts';
import { MASTER_AUTO_MODEL, MASTER_MODEL, WORKER_MODEL } from './master.ts';

export const AI_ROLES = ['master', 'worker'] as const;
export type AiRole = (typeof AI_ROLES)[number];

export const AI_LEVELS = ['conseille', 'bien', 'correct', 'deconseille', 'bientot', 'impossible'] as const;
export type AiLevel = (typeof AI_LEVELS)[number];

/** Titres des deux rôles, pour les écrans. */
export const AI_ROLE_LABELS: Record<AiRole, string> = { master: 'Le Master', worker: 'Les chantiers' };

const BADGES: Record<AiLevel, string> = {
  conseille: 'Conseillé',
  bien: 'Bien',
  correct: 'Correct',
  deconseille: 'Déconseillé',
  bientot: 'Bientôt',
  impossible: 'Impossible',
};

/**
 * Gemini (Antigravity) lit-il le dossier du code du projet comme Claude ? Non, pour l'instant : Claude Code ne reçoit que
 * Read, Grep et Glob (aucune modification possible), alors que Antigravity n'a pas de réglage de ce genre. Lui donner du
 * code venu d'un dépôt, avec le pouvoir d'agir sur le PC, ne serait pas sûr. Gemini est donc traité comme Groq.
 */
export const GEMINI_READS_CODE = false;

/** Conseil sur une IA pour un rôle. `selectable` faux : visible mais grisée, impossible à choisir. */
export type AiAdvice = {
  level: AiLevel;
  badge: string;
  /** Une phrase simple qui dit pourquoi. */
  text: string;
  selectable: boolean;
  /** Pour classer : plus grand = meilleur. */
  rank: number;
};

/** La seule exception à « on conseille, on ne bloque pas », en une phrase. */
export const WORKER_EXCEPTION_NOTE =
  'Seule exception : un chantier modifie les fichiers du projet, donc on ne peut pas y mettre une IA qui n’en est pas capable.';

function advice(level: AiLevel, text: string, rank: number, selectable = true): AiAdvice {
  return { level, badge: BADGES[level], text, selectable, rank };
}

const CODE_LINE = GEMINI_READS_CODE ? 'lit le code' : 'ne lit pas encore le code du projet';

/** Conseil sur une IA (outil + modèle) pour un rôle. Un modèle inconnu est jugé comme les autres modèles de son outil. */
export function adviceFor(role: AiRole, tool: EngineTool | string, model?: string | null): AiAdvice {
  const m = (model ?? '').toLowerCase();
  if (role === 'master') {
    switch (tool) {
      case 'claude':
        if (m === 'opus') return advice('conseille', 'Le meilleur choix : il lit le code du projet et suit bien tes consignes.', 100);
        if (m === 'sonnet') return advice('bien', 'Bien : il lit le code du projet, avec moins de limites utilisées.', 90);
        return advice('correct', 'Correct : il lit le code du projet, mais il est moins précis pour découper le travail.', 70);
      case 'antigravity':
        return advice('correct', `Correct : suit moins bien les consignes, et ${CODE_LINE}.`, 50);
      case 'groq':
        return advice('deconseille', 'Déconseillé : ne lit pas le code du projet et se trompe plus souvent.', 20);
      case 'openrouter':
        return advice('deconseille', 'Déconseillé : ne lit pas le code du projet et se trompe plus souvent.', 10);
      default:
        return advice('deconseille', 'Déconseillé : IA inconnue.', 0);
    }
  }
  switch (tool) {
    case 'claude':
      if (m === 'sonnet') return advice('conseille', 'Conseillé : bon pour le code, et il ménage tes limites.', 100);
      if (m === 'opus') return advice('bien', 'Très bon mais use vite tes limites.', 90);
      return advice('correct', 'Correct : rapide, mais moins sûr pour modifier du code.', 60);
    case 'antigravity':
      return advice('bientot', 'Bientôt : Gemini ne peut pas encore faire de chantiers.', 0, false);
    case 'groq':
    case 'openrouter':
      return advice('impossible', 'Impossible : ces IA ne peuvent pas modifier les fichiers du projet.', 0, false);
    default:
      return advice('impossible', 'Impossible : cette IA ne peut pas modifier les fichiers du projet.', 0, false);
  }
}

/** Ce que le moteur a besoin de savoir d'un profil (un sous-ensemble d'EngineProfile). */
export type AiProfile = Pick<EngineProfile, 'id' | 'tool' | 'label' | 'ready' | 'models'>;

/** Une IA que l'on peut choisir : un profil prêt et l'un de ses modèles. */
export type AiOption<P extends AiProfile = AiProfile> = {
  profile: P;
  model: string;
  modelLabel: string;
  advice: AiAdvice;
};

/** Toutes les IA des profils prêts, avec leur conseil pour ce rôle (dans l'ordre des profils puis des modèles). */
export function aiOptions<P extends AiProfile>(role: AiRole, profiles: readonly P[]): AiOption<P>[] {
  const out: AiOption<P>[] = [];
  for (const profile of profiles) {
    if (!profile.ready) continue;
    const models = profile.models.length ? profile.models : [{ id: '', label: 'Modèle par défaut' }];
    for (const m of models) out.push({ profile, model: m.id, modelLabel: m.label, advice: adviceFor(role, profile.tool, m.id) });
  }
  return out;
}

/** La meilleure IA que l'on peut choisir parmi les profils prêts, ou null. */
export function bestAi<P extends AiProfile>(role: AiRole, profiles: readonly P[]): AiOption<P> | null {
  let best: AiOption<P> | null = null;
  for (const o of aiOptions(role, profiles)) {
    if (o.advice.selectable && (!best || o.advice.rank > best.advice.rank)) best = o;
  }
  return best;
}

/** Une IA choisie et enregistrée (tout est facultatif : null = réglage par défaut). */
export type SavedAi = { tool: EngineTool | null; profileId: string | null; model: string | null };

/** Le choix enregistré pour un rôle, ou null s'il n'y en a pas. */
export function savedChoice(row: Partial<AiChoice> | null | undefined, role: AiRole): SavedAi | null {
  if (!row) return null;
  const saved: SavedAi =
    role === 'master'
      ? { tool: row.master_tool ?? null, profileId: row.master_profile_id ?? null, model: row.master_model ?? null }
      : { tool: row.worker_tool ?? null, profileId: row.worker_profile_id ?? null, model: row.worker_model ?? null };
  return saved.tool ? saved : null;
}

/** Réglage par défaut d'IA Master : Master sur Claude Opus, chantiers sur Claude Sonnet. */
export function defaultAi(role: AiRole): { tool: EngineTool; model: string } {
  return { tool: 'claude', model: role === 'master' ? MASTER_MODEL : WORKER_MODEL };
}

/** Le modèle à demander à ce profil : celui voulu s'il existe, sinon le modèle par défaut du rôle (Claude) ou le premier. */
function modelFor(role: AiRole, profile: AiProfile, wanted: string | null | undefined): string {
  // Les noms de modèles de Claude Code sont connus d'avance : sans liste (profil incomplet), le modèle voulu est gardé.
  const known = profile.tool === 'claude' && profile.models.length === 0;
  if (wanted && (known || profile.models.some((m) => m.id === wanted))) return wanted;
  if (profile.tool === 'claude') {
    const byRole = defaultAi(role).model;
    if (known || profile.models.some((m) => m.id === byRole)) return byRole;
  }
  return profile.models[0]?.id ?? '';
}

export const NO_MASTER_AI_MESSAGE =
  'Aucune IA n’est prête pour le Master. Connecte-en une dans Réglages : Claude avec ton abonnement, ou Groq et OpenRouter ' +
  'avec une clé gratuite. Vérifie aussi que ton serveur IA est allumé.';

export const NO_WORKER_AI_MESSAGE =
  'Aucune IA capable de faire des chantiers n’est connectée : il faut Claude (abonnement payant). Gemini arrive bientôt.';

/** Avis quand l'IA choisie n'est pas prête : « Ton IA choisie n’est pas prête : réponse faite avec Groq. » */
export function fallbackNotice(role: AiRole, usedLabel: string, chosen: boolean): string {
  const what = role === 'master' ? 'réponse faite' : 'chantier fait';
  return chosen
    ? `Ton IA choisie n’est pas prête : ${what} avec ${usedLabel}.`
    : `Aucun compte Claude n’est prêt : ${what} avec ${usedLabel}.`;
}

/** Nom court d'une IA pour l'écran : « Claude 1 · Opus », « Groq · GPT-OSS 120B ». */
export function aiName(profile: Pick<AiProfile, 'label' | 'models'>, model: string | null | undefined): string {
  const base = shortProfileLabel(profile.label);
  const found = profile.models.find((m) => m.id === (model ?? ''));
  const label = (found?.label ?? '').replace(/^Claude\s+/, '').replace(/^Modèle par défaut$/, '').trim();
  return label ? `${base} · ${label}` : base;
}

export type ResolvedAi<P extends AiProfile = AiProfile> =
  | {
      ok: true;
      profile: P;
      model: string;
      advice: AiAdvice;
      /** Avis à montrer quand l'IA choisie n'est pas prête (réponse faite avec une autre), sinon null. */
      notice: string | null;
      /** Vrai si l'IA vient d'un choix enregistré (même si on s'est rabattu ensuite). */
      fromChoice: boolean;
    }
  | { ok: false; message: string };

/**
 * L'IA à utiliser pour un rôle, d'après les IA prêtes et le choix enregistré (null = réglage par défaut).
 * - Choix prêt (le compte choisi, ou un autre compte du même outil) : on l'utilise.
 * - Sinon : la meilleure IA prête, avec un avis. Un chantier ne se rabat jamais sur une IA qui ne peut pas modifier le code.
 * - Aucune IA : un message clair qui dit quoi faire.
 */
export function resolveAi<P extends AiProfile>(role: AiRole, profiles: readonly P[], saved: SavedAi | null): ResolvedAi<P> {
  const ready = profiles.filter((p) => p.ready);
  const want = saved?.tool ? saved : { ...defaultAi(role), profileId: null as string | null };
  const sameTool = ready.filter((p) => p.tool === want.tool);
  const profile = sameTool.find((p) => p.id === want.profileId) ?? sameTool[0];
  if (profile && adviceFor(role, profile.tool, '').selectable) {
    const model = modelFor(role, profile, saved?.tool ? saved.model : null);
    return { ok: true, profile, model, advice: adviceFor(role, profile.tool, model), notice: null, fromChoice: Boolean(saved?.tool) };
  }
  const best = bestAi(role, ready);
  if (!best) return { ok: false, message: role === 'master' ? NO_MASTER_AI_MESSAGE : NO_WORKER_AI_MESSAGE };
  const model = modelFor(role, best.profile, best.model);
  return {
    ok: true,
    profile: best.profile,
    model,
    advice: adviceFor(role, best.profile.tool, model),
    notice: fallbackNotice(role, aiName(best.profile, model), Boolean(saved?.tool)),
    fromChoice: Boolean(saved?.tool),
  };
}

/**
 * Modèle des réactions automatiques du Master (rapport de chantier, échec, action refusée). Claude Opus : Sonnet, comme avant
 * (économie de crédits). Toute autre IA, y compris un autre modèle Claude : la même.
 */
export function masterAutoModelFor(tool: EngineTool | string, model: string): string {
  return tool === 'claude' && model === MASTER_MODEL ? MASTER_AUTO_MODEL : model;
}
