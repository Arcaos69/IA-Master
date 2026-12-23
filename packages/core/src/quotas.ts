// Lecture des mesures de quotas pour l'écran : uniquement ce que les outils officiels ont dit.
import type { QuotaReading } from './database.ts';

export type QuotaState =
  /** Sous la limite. */
  | 'ok'
  /** Proche de la limite (l'outil l'a signalé, ou 80 % atteints). */
  | 'warning'
  /** Limite atteinte. */
  | 'full'
  /** La remise à zéro annoncée est passée : la mesure n'est plus valable. */
  | 'reset'
  /** L'outil n'a donné ni statut ni pourcentage. */
  | 'unknown';

export type QuotaView = {
  state: QuotaState;
  /** Pourcentage utilisé (0 à 100), seulement s'il a été mesuré et reste valable. */
  usedPct: number | null;
  /** Temps avant la remise à zéro, en millisecondes, si connue et à venir. */
  resetsInMs: number | null;
  /** Âge de la mesure, en millisecondes. */
  ageMs: number;
};

export function viewQuota(r: QuotaReading, now = Date.now()): QuotaView {
  const ageMs = Math.max(0, now - Date.parse(r.measured_at));
  const reset = r.resets_at ? Date.parse(r.resets_at) : NaN;
  if (Number.isFinite(reset) && reset <= now) return { state: 'reset', usedPct: null, resetsInMs: null, ageMs };
  const resetsInMs = Number.isFinite(reset) ? reset - now : null;
  const usedPct = r.used_pct === null || r.used_pct === undefined ? null : Math.max(0, Math.min(100, Number(r.used_pct)));
  let state: QuotaState = 'unknown';
  if (r.status === 'rejected' || (usedPct !== null && usedPct >= 100)) state = 'full';
  else if (r.status === 'allowed_warning' || (usedPct !== null && usedPct >= 80)) state = 'warning';
  else if (r.status === 'allowed' || usedPct !== null) state = 'ok';
  return { state, usedPct, resetsInMs, ageMs };
}

/** « 2 h 14 », « 35 min », « 3 j 4 h ». */
export function formatDuration(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60000));
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ${String(minutes % 60).padStart(2, '0')}`;
  return `${Math.floor(hours / 24)} j ${hours % 24} h`;
}

// ---------------------------------------------------------------------------
// Bascule entre comptes Claude AVANT que la limite tombe
// ---------------------------------------------------------------------------

/** Les seuils de la bascule : un seul endroit à changer. */
export const CLAUDE_SWITCH_SETTINGS = {
  /** À partir de ce pourcentage utilisé sur la fenêtre de 5 h (90 = il reste 10 %), on change de compte. */
  switchAtUsedPct: 90,
  /** Pareil sur la semaine (7 jours) : une semaine vide bloque le compte plusieurs jours, on garde 5 % de marge. */
  weekSwitchAtUsedPct: 95,
  /**
   * Semaine qui se remet à zéro dans `weekEndHours` heures ou moins : ce qui reste serait perdu, on use le compte au plus
   * près de 100 %, en gardant juste de quoi finir et passer le travail à l'autre compte. 99 % tant que rien n'est mesuré ;
   * le moteur l'ajuste d'après la plus forte hausse de la jauge semaine vue entre deux relevés (voir createWeekPace).
   */
  weekEndSwitchAtUsedPct: 99,
  weekEndHours: 24,
  /** Marge après la remise à zéro avant de reprendre (minutes). */
  resumeMarginMinutes: 1,
};

export type ClaudeSwitchSettings = typeof CLAUDE_SWITCH_SETTINGS;

/**
 * Pourcentage à partir duquel une fenêtre fait changer de compte : 90 % sur 5 h ; 95 % sur la semaine, ou 99 % si elle
 * se remet à zéro dans 24 h ou moins. Null : cette fenêtre ne fait changer de compte qu'une fois pleine ou refusée.
 */
export function switchThreshold(window: string, resetsInMs: number | null, settings: ClaudeSwitchSettings = CLAUDE_SWITCH_SETTINGS): number | null {
  if (window === 'five_hour') return settings.switchAtUsedPct;
  if (window !== 'seven_day') return null;
  const weekEnd = resetsInMs !== null && resetsInMs <= settings.weekEndHours * 3_600_000;
  return weekEnd ? settings.weekEndSwitchAtUsedPct : settings.weekSwitchAtUsedPct;
}

/**
 * Marge de fin de semaine mesurée : la plus forte hausse de la jauge semaine (en points) vue entre deux relevés d'un même
 * compte, sur les `keep` dernières. C'est ce qu'il faut garder pour que le travail en cours finisse et passe à l'autre
 * compte avant 100 %. Arrondie au point supérieur, au moins 1, au plus la marge normale de la semaine (5).
 */
export function createWeekPace(keep = 20, base: ClaudeSwitchSettings = CLAUDE_SWITCH_SETTINGS) {
  const last = new Map<string, { pct: number; resetsAt: number }>();
  const jumps: number[] = [];
  const margin = () => {
    const biggest = jumps.length > 0 ? Math.ceil(Math.max(...jumps)) : 100 - base.weekEndSwitchAtUsedPct;
    return Math.min(100 - base.weekSwitchAtUsedPct, Math.max(1, biggest));
  };
  return {
    /** À appeler avec chaque lot de mesures lues. */
    observe(readings: QuotaReading[]): void {
      for (const r of readings) {
        if (r.tool !== 'claude' || r.window !== 'seven_day' || r.used_pct === null || r.used_pct === undefined) continue;
        const pct = Number(r.used_pct);
        const resetsAt = r.resets_at ? Date.parse(r.resets_at) : NaN;
        if (!Number.isFinite(pct) || !Number.isFinite(resetsAt)) continue;
        const prev = last.get(r.profile_id);
        // Même semaine (remise à zéro à moins d'une heure près) et la jauge a monté : c'est une hausse à retenir.
        if (prev && Math.abs(prev.resetsAt - resetsAt) < 3_600_000 && pct > prev.pct) {
          jumps.push(pct - prev.pct);
          if (jumps.length > keep) jumps.shift();
        }
        last.set(r.profile_id, { pct, resetsAt });
      }
    },
    /** Points de marge gardés en fin de semaine. */
    margin,
    /** Réglages de bascule avec le seuil de fin de semaine mesuré. */
    settings(): ClaudeSwitchSettings {
      return { ...base, weekEndSwitchAtUsedPct: 100 - margin() };
    },
  };
}

export type WeekPace = ReturnType<typeof createWeekPace>;

// ---------------------------------------------------------------------------
// Mode Urgence : tous les comptes Claude jusqu'à 100 %, pour une durée limitée
// ---------------------------------------------------------------------------

/** `until` : fin du mode en millisecondes (null = jusqu'à ce qu'Antoine l'arrête). */
export type ClaudeUrgence = { until: number | null };

/** Ligne de la table ai_choices, pour les colonnes du mode Urgence (absentes tant que la migration n'est pas appliquée). */
export type UrgenceChoice = { urgence_active?: boolean | null; urgence_until?: string | null } | null | undefined;

/** Mode Urgence enregistré, ou null. Colonnes absentes ou date de fin illisible : mode normal. */
export function urgenceFromChoice(choice: UrgenceChoice): ClaudeUrgence | null {
  if (choice?.urgence_active !== true) return null;
  if (!choice.urgence_until) return { until: null };
  const until = Date.parse(choice.urgence_until);
  return Number.isFinite(until) ? { until } : null;
}

/** Mode Urgence à cet instant (null une fois la date de fin passée). */
export function activeClaudeUrgence(urgence: ClaudeUrgence | null | undefined, now: number = Date.now()): ClaudeUrgence | null {
  return urgence && (urgence.until === null || now < urgence.until) ? urgence : null;
}

/**
 * LA règle des seuils, à passer à toutes les décisions : en mode Urgence, un compte n'est bloqué qu'à 100 % (5 h ou semaine)
 * ou sur limite refusée ; sinon les réglages `base` (normaux, ou ajustés par createWeekPace). À recalculer à chaque décision.
 */
export function effectiveSwitchSettings(
  urgence: ClaudeUrgence | null | undefined,
  now: number = Date.now(),
  base: ClaudeSwitchSettings = CLAUDE_SWITCH_SETTINGS,
): ClaudeSwitchSettings {
  if (!activeClaudeUrgence(urgence, now)) return base;
  return { ...base, switchAtUsedPct: 100, weekSwitchAtUsedPct: 100, weekEndSwitchAtUsedPct: 100 };
}

/** Ces réglages sont-ils ceux du mode Urgence ? */
export function isUrgenceSettings(settings: ClaudeSwitchSettings): boolean {
  return settings.switchAtUsedPct >= 100 && settings.weekSwitchAtUsedPct >= 100 && settings.weekEndSwitchAtUsedPct >= 100;
}

/** Fenêtres qui comptent pour la bascule : 5 h et semaine. */
const SWITCH_WINDOWS = ['five_hour', 'seven_day'];

/**
 * Jauge la plus remplie d'un compte Claude (5 h ou semaine), avec son nom court (« 5 h », « 7 j ») et si elle a passé
 * son seuil de bascule. Null si aucune n'a de pourcentage valable.
 */
export function claudeFullestWindow(
  readings: QuotaReading[],
  id: string,
  now: number = Date.now(),
  settings: ClaudeSwitchSettings = CLAUDE_SWITCH_SETTINGS,
): { usedPct: number; name: string; low: boolean } | null {
  let best: { usedPct: number; name: string; low: boolean } | null = null;
  for (const window of SWITCH_WINDOWS) {
    const r = readings.find((x) => x.profile_id === id && x.tool === 'claude' && x.window === window);
    if (!r) continue;
    const v = viewQuota(r, now);
    if (v.usedPct === null) continue;
    const limit = switchThreshold(window, v.resetsInMs, settings);
    const low = limit !== null && v.usedPct >= limit;
    // Une jauge qui a passé son seuil passe devant, même moins remplie (99 % sur 5 h < seuil, 96 % semaine > seuil).
    if (!best || (low && !best.low) || (low === best.low && v.usedPct > best.usedPct)) {
      best = { usedPct: v.usedPct, name: window === 'five_hour' ? '5 h' : '7 j', low };
    }
  }
  return best;
}

/**
 * Mode focus : tout le travail Claude passe sur UN compte jusqu'à 100 % de sa semaine. `until` : fin du focus en
 * millisecondes (null = sans date de fin).
 */
export type ClaudeFocus = { profileId: string; until: number | null };

/** La semaine du compte est pleine (100 % ou limite refusée) : une mesure dont la remise à zéro est passée ne compte pas. */
function weekFull(readings: QuotaReading[], id: string, now: number): boolean {
  return readings.some((r) => r.profile_id === id && r.tool === 'claude' && r.window === 'seven_day' && viewQuota(r, now).state === 'full');
}

/** Le focus est réglé, pas expiré, et son compte est prêt (que sa semaine soit pleine ou non). */
function focusConfigured(focus: ClaudeFocus | null | undefined, profileIds: readonly string[], now: number): focus is ClaudeFocus {
  return Boolean(focus && profileIds.includes(focus.profileId) && (focus.until === null || now < focus.until));
}

/**
 * Focus actif : compte prêt, pas expiré, et sa semaine n'est pas pleine. Sinon null : tout se comporte comme sans focus
 * (un compte dont la semaine est pleine ne compte plus comme focus, même si la base n'a pas pu être remise à zéro).
 */
export function activeClaudeFocus(
  focus: ClaudeFocus | null | undefined,
  readings: QuotaReading[] | null | undefined,
  profileIds: readonly string[],
  now: number = Date.now(),
): ClaudeFocus | null {
  if (!focusConfigured(focus, profileIds, now)) return null;
  return weekFull(readings ?? [], focus.profileId, now) ? null : focus;
}

/** Le focus était réglé mais vient de se terminer parce que la semaine du compte est pleine. */
export function claudeFocusEnded(
  focus: ClaudeFocus | null | undefined,
  readings: QuotaReading[] | null | undefined,
  profileIds: readonly string[],
  now: number = Date.now(),
): boolean {
  return focusConfigured(focus, profileIds, now) && weekFull(readings ?? [], focus.profileId, now);
}

/** Ligne de la table ai_choices, pour les colonnes du focus. */
export type FocusChoice = { focus_profile_id?: string | null; focus_until?: string | null } | null | undefined;

/** Les colonnes de ai_choices en focus (null : pas de focus, ou date de fin illisible traitée comme « sans fin »). */
export function focusFromChoice(choice: FocusChoice): ClaudeFocus | null {
  if (!choice?.focus_profile_id) return null;
  const until = choice.focus_until ? Date.parse(choice.focus_until) : NaN;
  return { profileId: choice.focus_profile_id, until: Number.isFinite(until) ? until : null };
}

/** Faut-il utiliser le mode focus maintenant ? (compte Claude prêt, pas expiré, semaine pas pleine). */
export function isFocusActive(
  choice: FocusChoice,
  readings: QuotaReading[] | null | undefined,
  profiles: readonly { id: string; tool: string; ready: boolean }[],
  now: number = Date.now(),
): boolean {
  const ids = profiles.filter((p) => p.tool === 'claude' && p.ready).map((p) => p.id);
  return activeClaudeFocus(focusFromChoice(choice), readings, ids, now) !== null;
}

/** `focus: true` : décision prise à cause du mode focus (le message à l'écran l'explique autrement). */
export type ClaudeDecision =
  | { action: 'continuer' }
  | { action: 'basculer'; vers: string; focus?: true }
  | { action: 'programmer'; compte: string; a: Date; focus?: true };

type AccountState = {
  /** Le compte n'a aucune mesure Claude valable. */
  unknown: boolean;
  /** Fenêtre de 5 h ou semaine presque pleine, ou une limite refusée. */
  blocked: boolean;
  /** Pourcentage de la jauge la plus remplie, 5 h ou semaine (null si inconnu). */
  usedPct: number | null;
  /** Temps avant que le compte soit de nouveau utilisable, en millisecondes (null si inconnu). */
  freeInMs: number | null;
};

function accountState(readings: QuotaReading[], id: string, now: number, settings: ClaudeSwitchSettings): AccountState {
  const own = readings.filter((r) => r.profile_id === id && r.tool === 'claude');
  let blocked = false;
  let usedPct: number | null = null;
  let freeInMs: number | null = 0;
  let measured = false;
  for (const r of own) {
    const v = viewQuota(r, now);
    // Une mesure dont la remise à zéro est passée ne dit plus rien ; le crédit supplémentaire ne bloque pas l'abonnement.
    if (v.state === 'reset' || r.window === 'overage') continue;
    measured = true;
    const limit = switchThreshold(r.window, v.resetsInMs, settings);
    const low = limit !== null && v.usedPct !== null && v.usedPct >= limit;
    if (SWITCH_WINDOWS.includes(r.window) && v.usedPct !== null) usedPct = Math.max(usedPct ?? 0, v.usedPct);
    if (low || r.status === 'rejected' || (v.usedPct !== null && v.usedPct >= 100)) {
      blocked = true;
      // Le compte est libre quand TOUTES les limites atteintes sont remises à zéro ; une remise à zéro inconnue = inconnu.
      freeInMs = v.resetsInMs === null || freeInMs === null ? null : Math.max(freeInMs, v.resetsInMs);
    }
  }
  return { unknown: !measured, blocked, usedPct, freeInMs: blocked ? freeInMs : null };
}

/**
 * Quel compte Claude pour la suite ? (jamais Gemini)
 *  - le compte actuel a de la marge (moins de 90 % sur 5 h, moins de 95 % sur la semaine, 99 % si elle se remet à zéro
 *    dans 24 h), ou aucune mesure : on continue (sur refus, le filet de sécurité est le
 *    changement de compte après coup de processJob) ;
 *  - sinon, si un autre compte prêt n'est pas bloqué, on bascule vers le moins rempli (jauge la plus remplie des deux),
 *    même si la remise à zéro du compte actuel est toute proche : mieux vaut travailler tout de suite que d'attendre.
 *    Un autre compte SANS mesure (jeton illisible) compte comme libre : mieux vaut le tenter que programmer une attente ;
 *  - sinon (tous les comptes sont bloqués) on programme la reprise sur le compte qui se remet à zéro le premier.
 * `profileIds` = comptes Claude prêts. `now` en millisecondes.
 * Mode focus actif sur F (`focus`) : tout part sur F ; la semaine ne la fait quitter qu'à 100 % ou sur refus (le focus
 * est alors terminé et le comportement ci-dessus reprend) ; une fenêtre de 5 h pleine programme la reprise sur F à sa
 * remise à zéro, sans jamais basculer sur l'autre compte.
 */
export function decideClaudeAccount(
  readings: QuotaReading[],
  profileIds: string[],
  currentId: string,
  now: number = Date.now(),
  settings: ClaudeSwitchSettings = CLAUDE_SWITCH_SETTINGS,
  focus?: ClaudeFocus | null,
): ClaudeDecision {
  const on = activeClaudeFocus(focus, readings, profileIds, now);
  if (on) {
    if (currentId !== on.profileId) return { action: 'basculer', vers: on.profileId, focus: true };
    const state = accountState(readings, on.profileId, now, focusSettings(settings));
    if (!state.blocked || state.freeInMs === null) return { action: 'continuer' };
    return { action: 'programmer', compte: on.profileId, a: new Date(now + state.freeInMs + settings.resumeMarginMinutes * 60_000), focus: true };
  }
  const current = accountState(readings, currentId, now, settings);
  if (!current.blocked) return { action: 'continuer' };
  const marginMs = settings.resumeMarginMinutes * 60_000;
  const others = profileIds
    .filter((id) => id !== currentId)
    .map((id) => ({ id, state: accountState(readings, id, now, settings) }));
  const free = others.filter((o) => !o.state.blocked);
  if (free.length > 0) {
    free.sort((a, b) => (a.state.usedPct ?? 50) - (b.state.usedPct ?? 50));
    return { action: 'basculer', vers: free[0].id };
  }
  const waiting = [{ id: currentId, state: current }, ...others]
    .filter((o) => o.state.freeInMs !== null)
    .sort((a, b) => (a.state.freeInMs as number) - (b.state.freeInMs as number));
  if (waiting.length === 0) return { action: 'continuer' };
  return { action: 'programmer', compte: waiting[0].id, a: new Date(now + (waiting[0].state.freeInMs as number) + marginMs) };
}

/** Semaine à 100 % au lieu de 95 % / 99 % : en mode focus, seules les autres limites (5 h, refus) bloquent le compte. */
function focusSettings(settings: ClaudeSwitchSettings): ClaudeSwitchSettings {
  return { ...settings, weekSwitchAtUsedPct: 100, weekEndSwitchAtUsedPct: 100 };
}

/** Âge maximal d'une mesure pour relancer une reprise avant son heure. */
export const EARLY_RESUME_FRESH_MS = 15 * 60_000;

/**
 * Compte Claude réellement libre pour relancer une reprise AVANT son heure, sinon null (on garde l'heure prévue).
 * « Réellement » : ses fenêtres 5 h et 7 j ont toutes deux été mesurées il y a moins de 15 min ET après `sinceMs` (la
 * création de la reprise), et il n'est pas bloqué (mêmes seuils que decideClaudeAccount). Le compte `preferred` d'abord,
 * sinon le moins rempli. Mode focus actif : le compte du focus ou rien.
 */
export function freeClaudeAccount(
  readings: QuotaReading[],
  profileIds: readonly string[],
  preferred: string,
  sinceMs: number,
  now: number = Date.now(),
  settings: ClaudeSwitchSettings = CLAUDE_SWITCH_SETTINGS,
  focus?: ClaudeFocus | null,
): string | null {
  const on = activeClaudeFocus(focus, readings, profileIds, now);
  const measured = (id: string) =>
    SWITCH_WINDOWS.every((window) =>
      readings.some((r) => {
        if (r.profile_id !== id || r.tool !== 'claude' || r.window !== window) return false;
        const at = Date.parse(r.measured_at);
        const v = viewQuota(r, now);
        return at > sinceMs && now - at <= EARLY_RESUME_FRESH_MS && (v.usedPct !== null || v.state === 'reset');
      }),
    );
  const free = (on ? [on.profileId] : profileIds)
    .filter(measured)
    .map((id) => ({ id, state: accountState(readings, id, now, on ? focusSettings(settings) : settings) }))
    .filter((a) => !a.state.blocked)
    .sort((a, b) => Number(b.id === preferred) - Number(a.id === preferred) || (a.state.usedPct ?? 0) - (b.state.usedPct ?? 0));
  return free[0]?.id ?? null;
}

/** Pourcentage utilisé sur 5 h d'un compte (null si inconnu ou périmé). */
export function claudeFiveHourPct(readings: QuotaReading[], id: string, now: number = Date.now()): number | null {
  const r = readings.find((x) => x.profile_id === id && x.tool === 'claude' && x.window === 'five_hour');
  return r ? viewQuota(r, now).usedPct : null;
}

/**
 * « 5 h : 42 % · 7 j : 18 % » pour un compte Claude. Une fenêtre sans pourcentage valable est omise ;
 * null si aucune des deux n'en a.
 */
export function claudeUsageLine(readings: QuotaReading[], id: string, now: number = Date.now()): string | null {
  const parts: string[] = [];
  for (const [window, name] of [['five_hour', '5 h'], ['seven_day', '7 j']]) {
    const r = readings.find((x) => x.profile_id === id && x.tool === 'claude' && x.window === window);
    const pct = r ? viewQuota(r, now).usedPct : null;
    if (pct !== null) parts.push(`${name} : ${Math.round(pct)} %`);
  }
  return parts.length > 0 ? parts.join(' · ') : null;
}

// ---------------------------------------------------------------------------
// Meilleur compte Claude pour démarrer, et pourquoi un autre choix l'est moins
// ---------------------------------------------------------------------------

type AccountRank = {
  id: string;
  /** Presque au bout (5 h ou semaine) ou refusé. */
  blocked: boolean;
  five: number | null;
  week: number | null;
  /** Temps avant la remise à zéro de la semaine (ms), null si inconnu. */
  weekResetMs: number | null;
  /** Fenêtre de 5 h déjà bien entamée (80 % ou plus). */
  busy: boolean;
  /** Points de semaine restants par heure avant la remise à zéro : plus c'est haut, plus il y a à perdre. */
  urgency: number;
};

const BUSY_FIVE_HOUR_PCT = 80;
/** La semaine d'un compte compte comme « bientôt remise à zéro » à moins de 3 jours. */
const WEEK_SOON_MS = 72 * 3_600_000;

function rankAccount(readings: QuotaReading[], id: string, now: number, settings: ClaudeSwitchSettings): AccountRank {
  const view = (window: string) => {
    const r = readings.find((x) => x.profile_id === id && x.tool === 'claude' && x.window === window);
    return r ? viewQuota(r, now) : null;
  };
  const five = view('five_hour');
  const week = view('seven_day');
  const fivePct = five && five.state !== 'reset' ? five.usedPct : null;
  const weekPct = week && week.state !== 'reset' ? week.usedPct : null;
  const weekResetMs = week && week.state !== 'reset' ? week.resetsInMs : null;
  const hours = weekResetMs === null ? 168 : Math.max(1, weekResetMs / 3_600_000);
  return {
    id,
    blocked: accountState(readings, id, now, settings).blocked,
    five: fivePct,
    week: weekPct,
    weekResetMs,
    busy: (fivePct ?? 0) >= BUSY_FIVE_HOUR_PCT,
    urgency: (100 - (weekPct ?? 0)) / hours,
  };
}

/** Ordre de préférence : pas bloqué, 5 h pas trop entamée, semaine qui risque le plus d'être perdue, 5 h la moins remplie. */
function compareRanks(a: AccountRank, b: AccountRank): number {
  return (
    Number(a.blocked) - Number(b.blocked) ||
    Number(a.busy) - Number(b.busy) ||
    b.urgency - a.urgency ||
    (a.five ?? 50) - (b.five ?? 50)
  );
}

export type ClaudeAccountAdvice = {
  /** Compte conseillé. */
  best: string;
  /** Pourquoi `chosen` n'est pas un bon choix maintenant (en clair, avec les chiffres) ; null s'il convient. */
  reason: string | null;
  /**
   * Pour l'écran : pourquoi `best` passe avant `chosen`, même pour une petite différence (la raison forte si elle existe,
   * sinon les chiffres des deux comptes). Null quand `chosen` est le compte conseillé.
   */
  explain: string | null;
};

/**
 * Meilleur compte Claude pour démarrer, d'après le pourcentage utilisé ET la date de remise à zéro :
 *  1. un compte presque au bout (seuils de bascule) passe en dernier ;
 *  2. puis un compte dont la fenêtre de 5 h est à 80 % ou plus ;
 *  3. puis on prend celui dont la semaine a le plus à perdre : le plus de points restants par heure avant sa remise à
 *     zéro (« ce qui n'est pas utilisé avant la remise à zéro est perdu ») ;
 *  4. à égalité, la fenêtre de 5 h la moins remplie.
 * `reason` n'est rempli que si `chosen` est nettement moins bon (bloqué, 5 h entamée quand l'autre ne l'est pas, ou
 * l'autre a deux fois plus à perdre dans les 3 jours) : de petites différences ne valent pas un changement de compte
 * (une session et son cache restent sur leur compte). `label` donne le nom court d'un compte (« Claude 1 »).
 */
export function adviseClaudeAccount(
  readings: QuotaReading[],
  profileIds: string[],
  chosen: string | null,
  label: (id: string) => string,
  now: number = Date.now(),
  settings: ClaudeSwitchSettings = CLAUDE_SWITCH_SETTINGS,
  focus?: ClaudeFocus | null,
): ClaudeAccountAdvice | null {
  if (profileIds.length === 0) return null;
  const on = activeClaudeFocus(focus, readings, profileIds, now);
  if (on) {
    if (!chosen || chosen === on.profileId) return { best: on.profileId, reason: null, explain: null };
    const reason = `Mode focus : tout le travail Claude passe sur ${label(on.profileId)} jusqu'à 100 % de sa semaine.`;
    return { best: on.profileId, reason, explain: reason };
  }
  const measured = profileIds.some((id) => readings.some((r) => r.profile_id === id && r.tool === 'claude'));
  if (!measured) return chosen ? { best: chosen, reason: null, explain: null } : null;
  const ranks = profileIds.map((id) => rankAccount(readings, id, now, settings));
  const best = [...ranks].sort(compareRanks)[0];
  const mine = chosen ? ranks.find((r) => r.id === chosen) : undefined;
  if (!mine || mine.id === best.id || compareRanks(mine, best) === 0) return { best: mine?.id ?? best.id, reason: null, explain: null };
  const reason = whyNot(mine, best, readings, label, now, settings);
  return { best: best.id, reason, explain: reason ?? `${label(best.id)} est conseillé. ${accountFigures(best, label)} ${accountFigures(mine, label)}` };
}

/** « Claude 1 : 5 h 20 %, semaine 60 % (remise à zéro dans 9 h 00). » */
function accountFigures(r: AccountRank, label: (id: string) => string): string {
  const parts: string[] = [];
  if (r.five !== null) parts.push(`5 h ${Math.round(r.five)} %`);
  if (r.week !== null) {
    parts.push(`semaine ${Math.round(r.week)} %${r.weekResetMs !== null ? ` (remise à zéro dans ${formatDuration(r.weekResetMs)})` : ''}`);
  }
  return `${label(r.id)} : ${parts.length > 0 ? parts.join(', ') : 'pas encore de mesure'}.`;
}

function whyNot(
  mine: AccountRank,
  best: AccountRank,
  readings: QuotaReading[],
  label: (id: string) => string,
  now: number,
  settings: ClaudeSwitchSettings,
): string | null {
  const me = label(mine.id);
  const other = label(best.id);
  if (mine.blocked && !best.blocked) {
    const full = claudeFullestWindow(readings, mine.id, now, settings);
    return `${me} est ${full && full.usedPct >= 100 ? 'à sa limite' : 'presque au bout'}${full ? ` (${Math.round(full.usedPct)} % sur ${full.name})` : ''} : il changerait de compte dès le début.`;
  }
  if (mine.busy && !best.busy) {
    return `${me} a déjà utilisé ${Math.round(mine.five ?? 0)} % de sa fenêtre de 5 h, ${other} seulement ${Math.round(best.five ?? 0)} %.`;
  }
  const left = 100 - (best.week ?? 0);
  if (best.weekResetMs !== null && best.weekResetMs <= WEEK_SOON_MS && left >= 10 && best.urgency >= 2 * mine.urgency) {
    const mineReset = mine.weekResetMs === null ? '' : ` Celle de ${me} se remet à zéro dans ${formatDuration(mine.weekResetMs)}.`;
    return `La semaine de ${other} se remet à zéro dans ${formatDuration(best.weekResetMs)} et il lui reste ${Math.round(left)} % : ce qui n'est pas utilisé d'ici là est perdu.${mineReset}`;
  }
  return null;
}

/**
 * Compte à utiliser pour démarrer : `picked` (choisi par ailleurs : session, charge…) sauf si la mesure dit qu'il est
 * presque plein et qu'un autre compte prêt est libre, ou qu'un autre est nettement meilleur (adviseClaudeAccount).
 * Sans mesure, rien ne change.
 */
export function steerClaudeAccount<P extends { id: string; tool: string; ready: boolean }>(
  profiles: readonly P[],
  picked: P | null,
  readings: QuotaReading[] | null | undefined,
  now: number = Date.now(),
  settings: ClaudeSwitchSettings = CLAUDE_SWITCH_SETTINGS,
  focus?: ClaudeFocus | null,
): P | null {
  if (!picked || picked.tool !== 'claude') return picked;
  const ids = profiles.filter((p) => p.tool === 'claude' && p.ready).map((p) => p.id);
  // Mode focus : le compte du focus, même sans aucune mesure et même si un autre serait conseillé.
  const on = activeClaudeFocus(focus, readings, ids, now);
  if (on) return profiles.find((p) => p.id === on.profileId) ?? picked;
  if (!readings || readings.length === 0) return picked;
  const d = decideClaudeAccount(readings, ids, picked.id, now, settings);
  if (d.action === 'basculer') return profiles.find((p) => p.id === d.vers) ?? picked;
  if (d.action === 'programmer') return picked;
  // Pas bloqué, mais un autre compte est nettement meilleur (sa semaine a bien plus à perdre, ou 5 h moins entamée).
  const advice = adviseClaudeAccount(readings, ids, picked.id, (id) => id, now, settings);
  return advice?.reason ? (profiles.find((p) => p.id === advice.best) ?? picked) : picked;
}

/** Heure « 14 h 32 » à Paris (le serveur tourne en UTC : jamais l'heure locale de la machine). */
export function formatParisClock(date: Date): string {
  const parts = new Intl.DateTimeFormat('fr-FR', { timeZone: 'Europe/Paris', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '00';
  return `${Number(get('hour'))} h ${get('minute')}`;
}

export function limitWords(usedPct: number | null): string {
  return usedPct !== null && usedPct >= 100 ? 'à sa limite' : 'presque au bout';
}

/** « Claude 1 presque au bout (92 %) : je continue sur Claude 2 » ; avec la fenêtre : « (96 % sur 7 j) ». */
export function switchNotice(from: string, to: string, usedPct: number | null, window?: string | null): string {
  const pct = usedPct === null ? '' : ` (${Math.round(usedPct)} %${window ? ` sur ${window}` : ''})`;
  return `${from} ${limitWords(usedPct)}${pct} : je continue sur ${to}`;
}

/** « Reprise programmée à 14 h 32 sur Claude 1 ». */
export function resumeNotice(account: string, at: Date): string {
  return `Reprise programmée à ${formatParisClock(at)} sur ${account}`;
}

/** « Mode focus : Claude 1 a rempli sa fenêtre de 5 h, reprise programmée à 14 h 32 sur Claude 1 ». */
export function focusResumeNotice(account: string, at: Date): string {
  return `Mode focus : ${account} a rempli sa fenêtre de 5 h, reprise programmée à ${formatParisClock(at)} sur ${account}`;
}

/** « Mode focus : je continue sur Claude 1 » (le travail revient sur le compte du focus). */
export function focusSwitchNotice(to: string): string {
  return `Mode focus : je continue sur ${to}`;
}

/** « Mode focus terminé : Claude 1 a utilisé 100 % de sa semaine, je continue sur Claude 2 ». */
export function focusEndNotice(from: string, to: string): string {
  return `Mode focus terminé : ${from} a utilisé 100 % de sa semaine, je continue sur ${to}`;
}

const RANK: Record<QuotaState, number> = { reset: 0, ok: 1, unknown: 2, warning: 3, full: 4 };

/**
 * Compte Claude à utiliser maintenant : aucun bloqué, puis le moins chargé (jauge la plus remplie, 5 h ou semaine).
 * Seuls les comptes Claude sont proposés (Gemini reste un secours manuel). Null sans mesure.
 */
export function bestClaudeAccount(readings: QuotaReading[], profileIds: string[], now = Date.now(), focus?: ClaudeFocus | null): string | null {
  // Mode focus : le compte du focus, même sans mesure.
  const on = activeClaudeFocus(focus, readings, profileIds, now);
  if (on) return on.profileId;
  const scored = profileIds.map((id) => {
    // Le crédit supplémentaire (« overage ») refusé ne bloque pas l'abonnement lui-même.
    const own = readings.filter((r) => r.profile_id === id && r.tool === 'claude' && r.window !== 'overage');
    const views = own.map((r) => ({ r, v: viewQuota(r, now) }));
    const worst = Math.max(0, ...views.map((x) => RANK[x.v.state]));
    const five = claudeFullestWindow(readings, id, now)?.usedPct ?? null;
    return { id, measured: own.length > 0, worst, five: five ?? 50 };
  });
  if (!scored.some((s) => s.measured)) return null;
  const usable = scored.filter((s) => s.worst < RANK.full);
  if (usable.length === 0) return null;
  usable.sort((a, b) => a.worst - b.worst || a.five - b.five);
  return usable[0].id;
}

// ---------------------------------------------------------------------------
// Consommation par source : qui mange les crédits (Master, chantiers, discussions)
// ---------------------------------------------------------------------------

export type UsageSource = 'master' | 'master_auto' | 'chantier' | 'discussion';

export const USAGE_SOURCE_LABELS: Record<UsageSource, string> = {
  master: 'Master en Opus (tes messages)',
  master_auto: 'Master en Sonnet (réactions auto)',
  chantier: 'Chantiers (Claude Code)',
  discussion: 'Discussions et pilotage',
};

export type UsageRow = {
  created_at: string;
  model: string | null;
  usage: { input_tokens?: number; output_tokens?: number; cost_usd?: number; cache_read_tokens?: number } | null;
  /** Genre de la conversation (chats.kind). */
  chat_kind: string | null;
};

export type UsageLine = {
  source: UsageSource;
  label: string;
  replies: number;
  inputTokens: number;
  outputTokens: number;
  /** Équivalent au prix de l'API donné par Claude Code (l'abonnement ne facture rien en plus) : sert à comparer. */
  costUsd: number;
  /**
   * Part des jetons lus qui venait du cache (0 à 1), sur les seules réponses où Claude Code l'a mesurée ; null si
   * aucune ne l'a été (réponses plus anciennes). Plus elle est haute, moins la réponse coûte.
   */
  cacheShare: number | null;
  /** Part du total (0 à 1), d'après costUsd. */
  share: number;
};

export function usageSource(row: Pick<UsageRow, 'model' | 'chat_kind'>): UsageSource {
  if (row.chat_kind === 'worker') return 'chantier';
  if (row.chat_kind === 'master') return row.model === 'opus' ? 'master' : 'master_auto';
  return 'discussion';
}

/** Totaux par source depuis `sinceMs`, la plus gourmande d'abord ; les sources sans réponse sont omises. */
export function summarizeUsage(rows: readonly UsageRow[], sinceMs: number): { lines: UsageLine[]; totalUsd: number } {
  const acc = new Map<UsageSource, Omit<UsageLine, 'share' | 'cacheShare'>>();
  /** Jetons lus et relus depuis le cache, sur les réponses où le cache est mesuré. */
  const cache = new Map<UsageSource, { read: number; input: number }>();
  for (const r of rows) {
    const at = Date.parse(r.created_at);
    if (!Number.isFinite(at) || at < sinceMs || !r.usage) continue;
    const source = usageSource(r);
    const line = acc.get(source) ?? { source, label: USAGE_SOURCE_LABELS[source], replies: 0, inputTokens: 0, outputTokens: 0, costUsd: 0 };
    line.replies += 1;
    line.inputTokens += positive(r.usage.input_tokens);
    line.outputTokens += positive(r.usage.output_tokens);
    line.costUsd += positive(r.usage.cost_usd);
    acc.set(source, line);
    if (typeof r.usage.cache_read_tokens === 'number' && positive(r.usage.input_tokens) > 0) {
      const c = cache.get(source) ?? { read: 0, input: 0 };
      c.read += positive(r.usage.cache_read_tokens);
      c.input += positive(r.usage.input_tokens);
      cache.set(source, c);
    }
  }
  const totalUsd = [...acc.values()].reduce((s, l) => s + l.costUsd, 0);
  const lines = [...acc.values()]
    .map((l) => {
      const c = cache.get(l.source);
      return { ...l, share: totalUsd > 0 ? l.costUsd / totalUsd : 0, cacheShare: c ? Math.min(1, c.read / c.input) : null };
    })
    .sort((a, b) => b.costUsd - a.costUsd || b.outputTokens - a.outputTokens);
  return { lines, totalUsd };
}

function positive(n: number | undefined): number {
  return typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : 0;
}
