// Quelle IA fait le Master, laquelle fait les chantiers ? Des conseils (jamais des blocages, sauf une exception) et la
// règle qui, d'après les IA prêtes et le choix enregistré, donne l'IA à utiliser. Fonctions pures : l'app (Réglages,
// conversation du Master) et le moteur (réactions automatiques, file des chantiers) s'appuient sur les mêmes règles.
//
// Sans choix enregistré, rien ne change : Master sur Claude Opus, chantiers sur Claude Sonnet (MASTER_MODEL, WORKER_MODEL).
import { defaultChoice, shortModelLabel, shortProfileLabel, steerClaudeChoice, type ChatTarget, type TargetChoice } from './chat.ts';
import type { AiChoice, EngineProfile, QuotaReading } from './database.ts';
import type { EngineTool } from './domain.ts';
import { MASTER_AUTO_MODEL, MASTER_MODEL, WORKER_MODEL } from './master.ts';
import { claudeFullestWindow, type ClaudeFocus, type ClaudeUrgence, effectiveSwitchSettings, formatDuration, isUrgenceSettings, switchThreshold, viewQuota } from './quotas.ts';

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
 * Gemini (Antigravity) peut-il lire le dossier du code du projet ? Oui, mais seulement si le serveur le lance avec des
 * options de lecture seule (variable IA_MASTER_AGY_READONLY_ARGS, voir engine/src/tools/antigravity.ts) : sans elles, le
 * moteur ne lui donne pas le code. L'écran ne peut pas le savoir : la mention dit donc « à activer sur le serveur ».
 */
export const GEMINI_READS_CODE = true;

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

const CODE_LINE = GEMINI_READS_CODE ? 'lit le code du projet en lecture seule (à activer sur le serveur)' : 'ne lit pas encore le code du projet';

/** Conseil sur une IA (outil + modèle) pour un rôle. Un modèle inconnu est jugé comme les autres modèles de son outil. */
export function adviceFor(role: AiRole, tool: EngineTool | string, model?: string | null, workerReady = false): AiAdvice {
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
      return workerReady
        ? advice('correct', 'Correct : modifie les fichiers du projet, mais suit moins bien les consignes que Claude. À choisir à la main.', 40)
        : advice('bientot', 'Pas encore activé : Gemini ne fait des chantiers que si le serveur l’autorise (IA_MASTER_AGY_WORKER_ARGS).', 0, false);
    case 'groq':
    case 'openrouter':
      return advice('impossible', 'Impossible : ces IA ne peuvent pas modifier les fichiers du projet.', 0, false);
    default:
      return advice('impossible', 'Impossible : cette IA ne peut pas modifier les fichiers du projet.', 0, false);
  }
}

/** Ce que le moteur a besoin de savoir d'un profil (un sous-ensemble d'EngineProfile). */
export type AiProfile = Pick<EngineProfile, 'id' | 'tool' | 'label' | 'ready' | 'models'> & Partial<Pick<EngineProfile, 'worker_ready'>>;

/** Conseil sur le profil lui-même : Gemini ne devient sélectionnable pour les chantiers que si le serveur l'a activé. */
export function profileAdvice(role: AiRole, profile: AiProfile, model?: string | null): AiAdvice {
  return adviceFor(role, profile.tool, model, profile.worker_ready === true);
}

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
    for (const m of models) out.push({ profile, model: m.id, modelLabel: m.label, advice: profileAdvice(role, profile, m.id) });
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
  'Aucune IA capable de faire des chantiers n’est connectée : il faut Claude (abonnement payant), ou Gemini si ton serveur l’autorise pour les chantiers.';

/** Avis quand l'IA choisie n'est pas prête : « Ton IA choisie n’est pas prête : réponse faite avec Groq. » */
export function fallbackNotice(role: AiRole, usedLabel: string, chosen: boolean): string {
  const what = role === 'master' ? 'réponse faite' : 'chantier fait';
  return chosen
    ? `Ton IA choisie n’est pas prête : ${what} avec ${usedLabel}.`
    : `Aucun compte Claude n’est prêt : ${what} avec ${usedLabel}.`;
}

/** Nom court d'une IA pour l'écran : « Claude 1 · Opus », « Groq · GPT-OSS 120B ». */
/** Nom de l'IA qui exécute un chantier, d'après sa conversation (Claude Code tant qu'aucune session Gemini n'existe). */
export function workerAiLabel(chat: { system_context?: string | null; sessions?: Record<string, string> | null } | null | undefined): string {
  if (!chat) return 'Claude Code';
  return chat.sessions?.antigravity || /^Tu es Gemini\b/.test(chat.system_context ?? '') ? 'Gemini' : 'Claude Code';
}

export function aiName(profile: Pick<AiProfile, 'label' | 'models'>, model: string | null | undefined): string {
  const base = shortProfileLabel(profile.label);
  const found = profile.models.find((m) => m.id === (model ?? ''));
  const label = (found ? shortModelLabel(found.label) : '').replace(/^Par défaut$/, '').trim();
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
  if (profile && profileAdvice(role, profile, '').selectable) {
    const model = modelFor(role, profile, saved?.tool ? saved.model : null);
    return { ok: true, profile, model, advice: profileAdvice(role, profile, model), notice: null, fromChoice: Boolean(saved?.tool) };
  }
  // Un chantier ne se rabat jamais sur Gemini : il n'y va que sur choix explicite (ci-dessus), jamais par défaut.
  const best = bestAi(role, role === 'worker' ? ready.filter((p) => p.tool === 'claude') : ready);
  if (!best) return { ok: false, message: role === 'master' ? NO_MASTER_AI_MESSAGE : NO_WORKER_AI_MESSAGE };
  const model = modelFor(role, best.profile, best.model);
  return {
    ok: true,
    profile: best.profile,
    model,
    advice: profileAdvice(role, best.profile, model),
    notice: fallbackNotice(role, aiName(best.profile, model), Boolean(saved?.tool)),
    fromChoice: Boolean(saved?.tool),
  };
}

/**
 * IA proposée à l'ouverture de la conversation du Master (pure : les mesures de quotas et l'heure sont données).
 * - Sans choix enregistré et avec un Claude prêt : Claude Opus, compte conseillé d'après les limites.
 * - Avec un choix enregistré : il fixe l'OUTIL et le MODÈLE. Pour Claude, le COMPTE reste choisi d'après les quotas : le
 *   compte enregistré (ou, dans une conversation déjà commencée, celui de la conversation) n'est que le point de départ.
 *   Un compte bloqué (seuil de bascule atteint) laisse la place à un compte libre ; une petite différence ne change rien
 *   (la session et son cache restent sur leur compte). Sans mesure, le point de départ est gardé.
 * - Gemini, Groq, OpenRouter : aucun changement de compte.
 * `fresh` (conversation sans compte encore) : le meilleur compte d'emblée ; sinon, le compte de la conversation est gardé
 * sauf s'il est nettement moins bon ou bloqué.
 */
export function masterInitialChoice(
  targets: ChatTarget[],
  chat: { engine_id?: string | null; profile_id?: string | null; model?: string | null },
  saved: SavedAi | null,
  readings: QuotaReading[] | null | undefined,
  now: number = Date.now(),
  focus?: ClaudeFocus | null,
  urgence?: ClaudeUrgence | null,
): TargetChoice | null {
  const claude = targets.filter((t) => t.profile.tool === 'claude');
  const fresh = !chat.profile_id;
  if (!saved && claude.length > 0) {
    const d = defaultChoice(claude, { engineId: chat.engine_id, profileId: chat.profile_id }, undefined);
    if (!d) return null;
    const model = d.target.profile.models.some((m) => m.id === MASTER_MODEL) ? MASTER_MODEL : d.model;
    return steerClaudeChoice(claude, { target: d.target, model }, readings, fresh, now, focus, urgence);
  }
  const r = resolveAi('master', targets.map((t) => t.profile), saved);
  const resolved = r.ok ? targets.find((x) => x.profile.id === r.profile.id) : undefined;
  if (!r.ok || !resolved) return null;
  if (r.profile.tool !== 'claude') return { target: resolved, model: r.model };
  // Point de départ : le compte de la conversation s'il existe encore, sinon le compte enregistré.
  const own = chat.profile_id
    ? (claude.find((t) => t.profile.id === chat.profile_id && t.engineId === chat.engine_id) ?? claude.find((t) => t.profile.id === chat.profile_id && t.online))
    : undefined;
  const start = own ?? resolved;
  const model = start.profile.models.some((m) => m.id === r.model) ? r.model : (start.profile.models[0]?.id ?? '');
  return steerClaudeChoice(claude, { target: start, model }, readings, fresh, now, focus, urgence);
}

/**
 * Phrase courte pour la liste des comptes : pourquoi le compte Claude affiché est celui-là, ou null s'il n'y a rien à dire.
 * - Il est très rempli mais gardé : sa semaine se remet bientôt à zéro, ce qui reste serait perdu.
 * - Un autre compte est presque au bout : celui-ci a le plus de marge.
 */
export function claudeAccountNote(
  readings: QuotaReading[],
  accounts: { id: string; label: string }[],
  selectedId: string,
  now: number = Date.now(),
  urgence?: ClaudeUrgence | null,
): string | null {
  const settings = effectiveSwitchSettings(urgence, now);
  const me = accounts.find((a) => a.id === selectedId);
  if (!me || readings.length === 0) return null;
  const week = readings.find((r) => r.profile_id === selectedId && r.tool === 'claude' && r.window === 'seven_day');
  const v = week ? viewQuota(week, now) : null;
  const weekEnd = settings.weekEndHours * 3_600_000;
  if (v && v.usedPct !== null && v.resetsInMs !== null && v.resetsInMs <= weekEnd && v.usedPct >= settings.weekSwitchAtUsedPct) {
    const limit = switchThreshold('seven_day', v.resetsInMs, settings) ?? 100;
    if (v.usedPct < limit) return `${me.label} gardé : sa semaine se remet à zéro dans ${formatDuration(v.resetsInMs)}, ce qui reste serait perdu.`;
  }
  if (claudeFullestWindow(readings, selectedId, now, settings)?.low) return null;
  const full = accounts.find((a) => a.id !== selectedId && claudeFullestWindow(readings, a.id, now, settings)?.low);
  return full ? `${full.label} est ${isUrgenceSettings(settings) ? 'à sa limite' : 'presque au bout'} : ${me.label} a le plus de marge.` : null;
}

/**
 * Modèle des réactions automatiques du Master (rapport de chantier, échec, action refusée). Claude Opus : Sonnet, comme avant
 * (économie de crédits). Toute autre IA, y compris un autre modèle Claude : la même.
 */
export function masterAutoModelFor(tool: EngineTool | string, model: string): string {
  return tool === 'claude' && model === MASTER_MODEL ? MASTER_AUTO_MODEL : model;
}

/** Modèle d'un passage en renfort (clé « renfort » des blocs « chantier » et « corriger »). */
export const RENFORT_MODEL = 'opus';

/** Pourquoi le choix d'Antoine pour les chantiers passe devant le renfort Opus, ou null : le renfort s'applique. */
export function renfortIgnoredReason(saved: SavedAi | null, tool: string = 'claude'): string | null {
  if (saved?.tool === 'antigravity' || tool !== 'claude') return 'les chantiers sont sur Gemini';
  if (saved?.model) return 'un modèle précis est choisi pour les chantiers';
  return null;
}

/**
 * Liste des IA à l'écran : groupées par profil, la conseillée en premier. Dans un groupe et entre les groupes, on classe
 * par rang, les IA que l'on ne peut pas choisir à la fin ; à égalité, l'ordre reçu est gardé.
 */
export function sortAiGroups<P extends AiProfile>(options: readonly AiOption<P>[]): { profile: P; options: AiOption<P>[] }[] {
  const groups = new Map<string, { profile: P; options: AiOption<P>[] }>();
  for (const o of options) {
    const group = groups.get(o.profile.id);
    if (group) group.options.push(o);
    else groups.set(o.profile.id, { profile: o.profile, options: [o] });
  }
  const score = (o: AiOption<P> | undefined) => (o?.advice.selectable ? o.advice.rank : -1);
  const out = [...groups.values()];
  for (const g of out) g.options.sort((a, b) => score(b) - score(a));
  return out.sort((a, b) => score(b.options[0]) - score(a.options[0]));
}

/** Comptes d'un serveur : ceux à reconnecter d'abord, les autres dans l'ordre reçu. */
export function sortAccounts<T extends { ready: boolean }>(profiles: readonly T[]): T[] {
  return [...profiles].sort((a, b) => Number(a.ready) - Number(b.ready));
}
