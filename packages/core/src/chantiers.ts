// Chantiers : les « tâches » (tasks) d'un projet, lancées et suivies automatiquement par le Master.
// Un chantier = une branche Git, une session Claude Code de travail, une PR. Logique pure (sans réseau ni base) :
// états, passages permis, correspondance avec tasks.status, file d'attente, noms de branche, rapport.
// Les mêmes règles sont vérifiées côté base par la migration 20261209150000_master_chantiers.sql
// (chantier_transition_allowed, chantier_status) : les tests des deux côtés attendent les mêmes tableaux.
import { isEngineOnline } from './chat.ts';
import type { Engine, Task } from './database.ts';
import type { TaskStatus } from './domain.ts';

export const RUN_STATES = [
  'draft',
  'queued',
  'running',
  'reported',
  'merging',
  'merged',
  'failed',
  'cancelled',
  'closed',
] as const;
/**
 * draft : en attente, pas lancé (les anciennes parties). queued : lancé, attend une place (voir parallelChantiers).
 * running : Claude Code travaille. reported : rapport reçu, le Master relit. merging : fusion demandée,
 * en attente des tests. merged : PR fusionnée. failed : le travail a planté. cancelled : abandonné (fermé sans
 * fusion). closed : terminé sans PR (anciennes parties finies).
 */
export type RunState = (typeof RUN_STATES)[number];

export const RUN_STATE_LABELS: Record<RunState, string> = {
  draft: 'En attente',
  queued: 'En file',
  running: 'En cours',
  reported: 'Rapport reçu',
  merging: 'Fusion en cours',
  merged: 'Fusionné',
  failed: 'En échec',
  cancelled: 'Abandonné',
  closed: 'Terminé',
};

export function isRunState(value: unknown): value is RunState {
  return typeof value === 'string' && (RUN_STATES as readonly string[]).includes(value);
}

/** Chantiers en même temps quand la machine n'a pas pu être mesurée, ou que le moteur ne publie pas sa limite. */
export const DEFAULT_PARALLEL_CHANTIERS = 2;
/** Plafond, quelle que soit la puissance du serveur. */
export const PARALLEL_CHANTIERS_CEILING = 8;
/** Places de base d'une grande machine, ouvertes sans mesure. Au-delà, chaque place se gagne (chantierSlots). */
export const BASE_CHANTIERS = 3;
/** Chantiers non terminés par projet : au-delà, le Master doit d'abord en finir (garde-fou contre un emballement). */
export const MAX_OPEN_CHANTIERS = 12;

// ---------------------------------------------------------------------------
// Passages permis (machine d'états)
// ---------------------------------------------------------------------------

export const TRANSITIONS: Record<RunState, readonly RunState[]> = {
  draft: ['queued', 'cancelled', 'closed'],
  queued: ['running', 'cancelled'],
  // running → queued : le serveur a redémarré, le chantier repart (même session Claude Code).
  running: ['reported', 'failed', 'cancelled', 'queued'],
  // reported → queued : le Master demande une correction ; reported → merged : fusionné à la main sur GitHub.
  reported: ['queued', 'merging', 'merged', 'cancelled'],
  merging: ['merged', 'reported', 'cancelled'],
  merged: [],
  failed: ['queued', 'cancelled'],
  cancelled: ['queued'],
  closed: [],
};

export function canTransition(from: RunState, to: RunState): boolean {
  return from === to || TRANSITIONS[from].includes(to);
}

/** Terminé pour de bon : plus rien ne se passera sur ce chantier. */
export function isFinished(state: RunState): boolean {
  return state === 'merged' || state === 'closed' || state === 'cancelled';
}

/** Le chantier occupe une place ou attend son tour (il occupe une place ou compte dans le plafond). */
export function isOpen(state: RunState): boolean {
  return !isFinished(state);
}

// ---------------------------------------------------------------------------
// Rangement des chantiers terminés : « mur des fusions » (7 jours au plus) ; l'« Historique » les liste tous
// C'est un affichage calculé selon l'heure : l'état réel (run_state) ne change pas et rien n'est supprimé.
// ---------------------------------------------------------------------------

const HOUR_MS = 3_600_000;
/** Temps maximal pendant lequel une fusion reste sur le mur des fusions (moins si la rangée est pleine). */
export const WALL_MS = 7 * 24 * HOUR_MS;

type Dated = Partial<Pick<Task, 'finished_at' | 'updated_at'>>;

/** Date de fin d'un chantier terminé : finished_at, ou à défaut updated_at (ancienne base). null si rien n'est lisible. */
export function finishedDate(task: Dated): string | null {
  for (const date of [task.finished_at, task.updated_at]) {
    if (date && Number.isFinite(Date.parse(date))) return date;
  }
  return null;
}

/**
 * Où ranger un chantier terminé hors de l'Historique : 'merged' (encore récent : mur des fusions, 7 jours pile) ou
 * 'history' (rangé). Un chantier fermé ou annulé est rangé tout de suite. null : le chantier n'est pas terminé
 * (un échec attend une décision, une fusion est en cours), il n'est jamais rangé.
 */
export function shelfOf(task: Pick<Task, 'run_state'> & Dated, now: number): 'merged' | 'history' | null {
  if (!isFinished(task.run_state)) return null;
  if (task.run_state !== 'merged') return 'history';
  const date = finishedDate(task);
  // Aucune date lisible : on ne cache pas le chantier. Horloge en retard (âge négatif) : il reste sur le mur.
  const age = date ? now - Date.parse(date) : 0;
  return age < WALL_MS ? 'merged' : 'history';
}

export function isArchived(task: Pick<Task, 'run_state'> & Dated, now: number): boolean {
  return shelfOf(task, now) === 'history';
}

/**
 * Ce que liste l'Historique, écrit pour la base (filtre « or » de PostgREST) : tous les chantiers terminés, dès leur
 * fin. Le mur ne montre que ce qui tient à l'écran : aucune fusion ne doit pouvoir manquer aux deux endroits.
 */
export function historyFilter(): string {
  return 'run_state.in.(merged,closed,cancelled)';
}

/** Motif « ilike » qui cherche ce texte tel quel dans un titre (« % » et « _ » ne sont pas des jokers). */
export function titlePattern(search: string): string {
  // « * » vaut « % » pour PostgREST et ne s'échappe pas : on le remplace par « un caractère quelconque ».
  return `%${search.trim().replace(/[\\%_]/g, '\\$&').replace(/\*/g, '_')}%`;
}

const MONTHS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];

/** Regroupe une liste déjà triée par mois de fin : « Décembre 2026 ». */
export function groupByMonth<T extends Dated>(list: readonly T[]): { label: string; items: T[] }[] {
  const groups: { label: string; items: T[] }[] = [];
  for (const item of list) {
    const date = finishedDate(item);
    const d = date ? new Date(date) : null;
    const month = d ? `${MONTHS[d.getMonth()]} ${d.getFullYear()}` : 'date inconnue';
    const label = month.charAt(0).toUpperCase() + month.slice(1);
    const last = groups.at(-1);
    if (last?.label === label) last.items.push(item);
    else groups.push({ label, items: [item] });
  }
  return groups;
}

/**
 * Colonne tasks.status qui correspond à l'état d'un chantier (elle sert à l'accueil Atelier et aux notifications) :
 * fini ou abandonné → « Fini » ; attend Antoine (attention) → « À relire » ; pas lancé → « À faire » ; sinon « En cours ».
 */
export function statusFor(state: RunState, attention: string): TaskStatus {
  if (isFinished(state)) return 'done';
  if (attention.trim() !== '') return 'review';
  return state === 'draft' ? 'todo' : 'in_progress';
}

// ---------------------------------------------------------------------------
// Affichage et actions d'Antoine (l'app et les notifications lisent les mêmes règles)
// ---------------------------------------------------------------------------

/**
 * Couleur de la pastille d'un chantier : attention (Antoine doit agir), active (ça travaille), waiting (en file ou en
 * attente), done (fusionné ou terminé), failed (échec), muted (abandonné).
 */
export type ChantierTone = 'attention' | 'active' | 'paused' | 'waiting' | 'done' | 'failed' | 'muted';

// ---------------------------------------------------------------------------
// Pause manuelle (migration 20261218100000_chantiers_pause.sql) : tasks.paused_at, seulement en file ou en cours
// ---------------------------------------------------------------------------

type PauseFields = { run_state: RunState; paused_at?: string | null };

/** Le chantier est en pause : Antoine l'a mis en pause à la main (le moteur ne le lance pas, ou l'a arrêté). */
export function isPaused(c: PauseFields): boolean {
  return !!c.paused_at && (c.run_state === 'queued' || c.run_state === 'running');
}

/** Antoine peut mettre en pause un chantier en file ou en cours qui ne l'est pas déjà. */
export function canPause(c: PauseFields): boolean {
  return (c.run_state === 'queued' || c.run_state === 'running') && !isPaused(c);
}

/** Antoine peut reprendre un chantier en pause. */
export function canResume(c: PauseFields): boolean {
  return isPaused(c);
}

export function chantierTone(c: Pick<Task, 'run_state' | 'attention'> & { paused_at?: string | null }): ChantierTone {
  switch (c.run_state) {
    case 'merged':
    case 'closed':
      return 'done';
    case 'cancelled':
      return 'muted';
    case 'failed':
      return 'failed';
    default:
      if (isPaused(c)) return 'paused';
      if (c.attention.trim() !== '') return 'attention';
      if (c.run_state === 'draft' || c.run_state === 'queued') return 'waiting';
      return 'active';
  }
}

const TONE_ORDER: Record<ChantierTone, number> = { attention: 0, failed: 1, active: 2, paused: 3, waiting: 4, done: 5, muted: 6 };

/** Ordre de la liste : ce qui attend Antoine, puis ce qui travaille, les pauses, l'attente ; les finis en dernier, du plus récent au plus ancien. */
export function sortChantiers<T extends Pick<Task, 'run_state' | 'attention' | 'created_at' | 'updated_at'> & { paused_at?: string | null }>(list: readonly T[]): T[] {
  return [...list].sort((a, b) => {
    const ta = TONE_ORDER[chantierTone(a)];
    const tb = TONE_ORDER[chantierTone(b)];
    if (ta !== tb) return ta - tb;
    // Finis : le plus récent d'abord. Ouverts : le plus ancien d'abord (l'ordre de la file).
    return ta >= TONE_ORDER.done ? b.updated_at.localeCompare(a.updated_at) : a.created_at.localeCompare(b.created_at);
  });
}

/**
 * Ce qu'Antoine peut faire à la main sur un chantier : fusionner la PR (même règles côté serveur que pour le Master,
 * mais « Fusion automatique » coupée ne le bloque pas), l'abandonner, le relancer après un échec, ou clore une
 * ancienne partie sans lancement.
 */
export type ChantierAction = 'merge' | 'abandon' | 'retry' | 'finish' | 'pause' | 'resume';
/** Les actions d'avant la pause : ce que renvoie chantierActions quand on ne lui donne pas paused_at. */
export type BaseChantierAction = Exclude<ChantierAction, 'pause' | 'resume'>;

/**
 * Sans `paused_at` (null ou date), la liste est celle d'avant la pause manuelle. Avec `paused_at` : « pause » (chantier
 * en file ou en cours) ou « reprendre » (chantier en pause) viennent en premier.
 */
export function chantierActions(c: Pick<Task, 'run_state' | 'pr_number' | 'paused_at'>): ChantierAction[];
export function chantierActions(c: Pick<Task, 'run_state' | 'pr_number'>): BaseChantierAction[];
export function chantierActions(c: Pick<Task, 'run_state' | 'pr_number'> & { paused_at?: string | null }): ChantierAction[] {
  switch (c.run_state) {
    case 'draft':
      return ['finish', 'abandon'];
    case 'queued':
    case 'running':
      if (c.paused_at === undefined) return ['abandon'];
      return [isPaused(c) ? 'resume' : 'pause', 'abandon'];
    case 'reported':
      return c.pr_number ? ['merge', 'abandon'] : ['abandon'];
    case 'failed':
      return ['retry', 'abandon'];
    default:
      // merging : la fusion se termine toute seule ; merged, cancelled, closed : terminés.
      return [];
  }
}

// ---------------------------------------------------------------------------
// Noms : identifiant court, branche
// ---------------------------------------------------------------------------

/** Identifiant court (8 caractères) que le Master et Antoine voient et que les blocs acceptent. */
export function shortId(id: string): string {
  return id.replace(/-/g, '').slice(0, 8).toLowerCase();
}

/** Titre → morceau de nom de branche : minuscules, sans accents, tirets, 40 caractères au plus. */
export function slugify(title: string, max = 40): string {
  const slug = title
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, max)
    .replace(/-+$/g, '');
  return slug || 'chantier';
}

export const BRANCH_PREFIX = 'ia-master/';
const BRANCH_RE = /^ia-master\/[0-9a-f]{8}-[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** « ia-master/<id court>-<titre> » : jamais d'autre forme de branche pour un chantier. */
export function chantierBranch(id: string, title: string): string {
  return `${BRANCH_PREFIX}${shortId(id)}-${slugify(title)}`;
}

export function isChantierBranch(branch: unknown): branch is string {
  return typeof branch === 'string' && branch.length <= 80 && BRANCH_RE.test(branch);
}

/**
 * Chantier désigné par le Master : identifiant complet, ou début (6 caractères au moins) de l'identifiant.
 * `null` si rien ne correspond, `'ambigu'` si plusieurs correspondent.
 */
export function findChantier<T extends { id: string }>(ref: string, chantiers: readonly T[]): T | null | 'ambigu' {
  const wanted = ref.trim().toLowerCase();
  if (!/^[0-9a-f-]{6,36}$/.test(wanted)) return null;
  const exact = chantiers.find((c) => c.id.toLowerCase() === wanted);
  if (exact) return exact;
  const plain = wanted.replace(/-/g, '');
  if (plain.length < 6) return null;
  const hits = chantiers.filter((c) => c.id.replace(/-/g, '').toLowerCase().startsWith(plain));
  return hits.length === 1 ? hits[0] : hits.length > 1 ? 'ambigu' : null;
}

// ---------------------------------------------------------------------------
// Places : combien de chantiers travaillent en même temps (les autres attendent en file)
// ---------------------------------------------------------------------------

/** Seuils de mémoire, en octets (comme MemTotal, un peu sous la taille annoncée de la machine). */
const SMALL_MACHINE_BYTES = 3_000_000 * 1024;
const BIG_MACHINE_BYTES = 15_000_000 * 1024;

const validSlots = (value: unknown): number | null =>
  typeof value === 'number' && Number.isInteger(value) && value >= 1 ? Math.min(value, PARALLEL_CHANTIERS_CEILING) : null;

/**
 * MAXIMUM de places d'une machine : 1 sous 3 Go, 8 à partir de 4 processeurs et environ 16 Go, 2 sinon (et si la
 * mesure échoue). `forced` (IA_MASTER_CHANTIERS) impose ce maximum ; `replies` (IA_MASTER_PARALLELE) à 1 garde une
 * seule place. Les places ouvertes à un instant donné dépendent ensuite des ressources libres (chantierSlots).
 */
export function parallelChantiers(input: {
  memoryBytes?: number | null;
  cpus?: number | null;
  forced?: string | null;
  replies?: string | null;
}): number {
  const forced = validSlots(Number(input.forced?.trim() || NaN));
  if (forced) return forced;
  if (input.replies?.trim() === '1') return 1;
  const memory = input.memoryBytes ?? 0;
  if (!(memory > 0)) return DEFAULT_PARALLEL_CHANTIERS;
  if (memory < SMALL_MACHINE_BYTES) return 1;
  return (input.cpus ?? 0) >= 4 && memory >= BIG_MACHINE_BYTES ? PARALLEL_CHANTIERS_CEILING : DEFAULT_PARALLEL_CHANTIERS;
}

/**
 * Seuils des places au-delà de la base. Ce sont des choix PRUDENTS, pas des mesures : le même serveur fait tourner
 * Supabase, et manquer de mémoire couperait toute l'appli.
 */
export const EXTRA_SLOT_LIMITS = {
  /** Mémoire qui doit rester disponible pour Supabase et le système. */
  reserveBytes: 4 * 1024 ** 3,
  /** Ce qu'une session de plus (Claude Code, ses commandes, ses tests) peut prendre par-dessus la réserve. */
  sessionBytes: 1.5 * 1024 ** 3,
  /** Charge moyenne sur une minute, rapportée au nombre de processeurs. */
  maxLoadPerCpu: 0.75,
  /** Attente depuis le dernier démarrage : la mémoire d'une session monte après son lancement. */
  delayMs: 60_000,
} as const;

/** Ce que le moteur mesure de sa machine : mémoire réellement disponible, charge sur une minute, processeurs. */
export interface MachineLoad {
  availableBytes: number;
  load: number;
  cpus: number;
}

/**
 * Places utilisables en ce moment. Jusqu'à 3 (ou le maximum s'il est plus petit) : toujours ouvertes. Ensuite une
 * seule de plus à la fois, si le délai depuis le dernier démarrage est passé, que la mémoire disponible couvre la
 * réserve et la nouvelle session, et que la charge reste raisonnable. Mesure impossible : la base. Jamais moins que
 * le nombre de chantiers en cours : une mesure qui baisse n'en coupe aucun, elle retient seulement les suivants.
 */
export function chantierSlots(input: {
  max: number;
  running: number;
  load: MachineLoad | null;
  /** Depuis le dernier démarrage sur ce moteur ; null : aucun depuis son lancement. */
  msSinceLastStart: number | null;
}): number {
  const { max, running, load, msSinceLastStart } = input;
  const base = Math.min(max, BASE_CHANTIERS);
  const floor = Math.max(base, running);
  if (running < base || running >= max || !load) return floor;
  const { availableBytes, load: average, cpus } = load;
  if (![availableBytes, average, cpus].every(Number.isFinite) || availableBytes <= 0 || average < 0 || cpus <= 0) return floor;
  if (msSinceLastStart !== null && msSinceLastStart < EXTRA_SLOT_LIMITS.delayMs) return floor;
  if (availableBytes < EXTRA_SLOT_LIMITS.reserveBytes + EXTRA_SLOT_LIMITS.sessionBytes) return floor;
  return average / cpus > EXTRA_SLOT_LIMITS.maxLoadPerCpu ? floor : running + 1;
}

/**
 * Places publiées par le moteur qui fait les chantiers : le serveur en ligne, sinon le moteur vu en dernier.
 * Colonne absente (base pas à jour) ou vide (ancien moteur) : la valeur par défaut.
 */
export function publishedChantierSlots(
  engines: readonly Pick<Engine, 'kind' | 'last_seen_at' | 'max_chantiers'>[],
  now: number = Date.now(),
): number {
  const recent = [...engines].sort((a, b) => (b.last_seen_at ?? '').localeCompare(a.last_seen_at ?? ''));
  const server = recent.find((e) => e.kind === 'server' && isEngineOnline(e, now));
  return validSlots((server ?? recent[0])?.max_chantiers) ?? DEFAULT_PARALLEL_CHANTIERS;
}

// ---------------------------------------------------------------------------
// File d'attente : autant de chantiers en même temps que de places
// ---------------------------------------------------------------------------

/**
 * Chantiers à démarrer maintenant : les plus anciens de la file, dans la limite des places libres.
 * `running` = chantiers déjà en cours sur ce moteur.
 */
export function pickToStart<T extends Pick<Task, 'id' | 'queued_at' | 'created_at'>>(
  queued: readonly T[],
  running: number,
  max = DEFAULT_PARALLEL_CHANTIERS,
): T[] {
  const free = Math.max(0, max - Math.max(0, running));
  return [...queued]
    .sort((a, b) => (a.queued_at ?? a.created_at).localeCompare(b.queued_at ?? b.created_at) || a.id.localeCompare(b.id))
    .slice(0, free);
}

/** Le chantier attendu par un autre (« après X »), tel que le moteur et l'app le lisent. */
export type Dependency = Pick<Task, 'title' | 'run_state'>;

/** Où en est ce qu'un chantier attend : prêt (fusionné/fermé, ou plus de dépendance), à attendre, ou abandonné/échoué. */
export type DependencyStatus = 'ready' | 'waiting' | 'abandoned';

export function dependencyStatus(dep: Dependency | null | undefined): DependencyStatus {
  if (!dep) return 'ready';
  if (dep.run_state === 'merged' || dep.run_state === 'closed') return 'ready';
  if (dep.run_state === 'cancelled' || dep.run_state === 'failed') return 'abandoned';
  return 'waiting';
}

/** Texte d'attention d'un chantier dont la dépendance a été abandonnée ou a échoué. */
export function abandonedDependencyMessage(title: string): string {
  return `Attend « ${title} », qui a été abandonné ou a échoué : le Master doit décider.`;
}

/**
 * Sépare la file selon les dépendances : `ready` peut démarrer, `waiting` attend (la dépendance est encore ouverte),
 * `abandoned` attend une décision (dépendance abandonnée ou échouée). Un chantier en attente ne bloque pas les suivants.
 * `deps` : dépendance de chaque chantier (clé = id du chantier attendu).
 */
export function splitByDependency<T extends Pick<Task, 'depends_on'>>(
  queued: readonly T[],
  deps: ReadonlyMap<string, Dependency | null>,
): { ready: T[]; waiting: T[]; abandoned: { task: T; dep: Dependency }[] } {
  const out = { ready: [] as T[], waiting: [] as T[], abandoned: [] as { task: T; dep: Dependency }[] };
  for (const task of queued) {
    const dep = task.depends_on ? (deps.get(task.depends_on) ?? null) : null;
    const status = dependencyStatus(dep);
    if (status === 'ready') out.ready.push(task);
    else if (status === 'waiting') out.waiting.push(task);
    else out.abandoned.push({ task, dep: dep! });
  }
  return out;
}

/**
 * Après une fusion, le Master a-t-il encore quelque chose à décider dans ce projet ? Oui s'il reste un chantier
 * « rapporté » ou « échoué », ou un chantier en file bloqué par une dépendance abandonnée. Sinon la fusion n'est qu'une
 * information : le Master n'est pas réveillé (aucun crédit dépensé). `tasks` = les chantiers du projet.
 */
export function hasPendingDecision(
  tasks: readonly Pick<Task, 'id' | 'run_state' | 'depends_on'>[],
  mergedId?: string,
): boolean {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  return tasks.some((t) => {
    if (t.id === mergedId) return false;
    if (t.run_state === 'reported' || t.run_state === 'failed') return true;
    if (t.run_state !== 'queued' || !t.depends_on) return false;
    const dep = byId.get(t.depends_on);
    return dependencyStatus(dep ? { title: '', run_state: dep.run_state } : null) === 'abandoned';
  });
}

/** Délai sans aucun mouvement au bout duquel une file qui attend un rapport sans décision est dite bloquée. */
export const STALL_MS = 15 * 60 * 1000;

/** Début du texte d'alerte de file bloquée : sert aussi à la reconnaître après un redémarrage du moteur. */
export const STALLED_QUEUE_PREFIX = 'La file est arrêtée';

/** « il y a 22 min », « il y a 2 h 05 ». */
function ago(ms: number): string {
  const min = Math.max(1, Math.round(ms / 60_000));
  return min < 60 ? `il y a ${min} min` : `il y a ${Math.floor(min / 60)} h ${String(min % 60).padStart(2, '0')}`;
}

/** Texte de l'alerte : le chantier en file, celui qu'il attend, depuis quand, et ce que le Master doit faire. */
export function stalledQueueMessage(blockedTitle: string, blockerTitle: string, idleMs: number): string {
  return `${STALLED_QUEUE_PREFIX} : « ${blockedTitle} » attend « ${blockerTitle} », qui a rendu son rapport ${ago(idleMs)} sans décision. Relis le rapport de « ${blockerTitle} » : fusionner, corriger ou fermer.`;
}

/**
 * File bloquée : un chantier en file attend (« après ») un chantier « rapporté » inchangé depuis `stallMs`. Renvoie le
 * couple (chantier rapporté, premier chantier qui l'attend), le plus ancien d'abord, ou null. Ne regarde que les
 * chantiers donnés : l'appelant vérifie le reste (rien ne tourne, aucune fusion, Master silencieux).
 */
export function findStalledQueue<T extends Pick<Task, 'id' | 'title' | 'run_state' | 'depends_on' | 'updated_at' | 'queued_at' | 'created_at'>>(
  tasks: readonly T[],
  now: number,
  stallMs: number,
): { blocker: T; blocked: T; idleMs: number } | null {
  const blockers = tasks
    .filter((t) => t.run_state === 'reported' && now - Date.parse(t.updated_at) >= stallMs)
    .sort((a, b) => a.updated_at.localeCompare(b.updated_at) || a.id.localeCompare(b.id));
  for (const blocker of blockers) {
    const blocked = tasks
      .filter((t) => t.run_state === 'queued' && t.depends_on === blocker.id)
      .sort((a, b) => (a.queued_at ?? a.created_at).localeCompare(b.queued_at ?? b.created_at) || a.id.localeCompare(b.id))[0];
    if (blocked) return { blocker, blocked, idleMs: now - Date.parse(blocker.updated_at) };
  }
  return null;
}

/**
 * Compte Claude pour un chantier : un compte prêt qui a déjà la session de ce chantier (pour la reprendre), sinon le
 * moins occupé. Jamais Gemini. `busy` = chantiers en cours par compte.
 */
export function pickWorkerProfile<P extends { id: string; tool: string; ready: boolean }>(
  profiles: readonly P[],
  sessions: Record<string, string>,
  busy: Readonly<Record<string, number>>,
): P | null {
  const claude = profiles.filter((p) => p.tool === 'claude' && p.ready);
  const resumable = claude.find((p) => sessions[p.id]);
  if (resumable) return resumable;
  return [...claude].sort((a, b) => (busy[a.id] ?? 0) - (busy[b.id] ?? 0) || a.id.localeCompare(b.id))[0] ?? null;
}

// ---------------------------------------------------------------------------
// Rapport d'un chantier (message envoyé au Master)
// ---------------------------------------------------------------------------

/** Garde le début et la fin d'un texte trop long, en le disant. */
export function truncateMiddle(text: string, max: number): string {
  if (text.length <= max) return text;
  const keep = Math.max(0, max - 60);
  const head = Math.ceil(keep * 0.7);
  const tail = keep - head;
  const cut = text.length - head - tail;
  return `${text.slice(0, head)}\n[… ${cut} caractères retirés …]\n${tail > 0 ? text.slice(text.length - tail) : ''}`;
}

export const REPORT_SUMMARY_MAX = 6000;
export const REPORT_DIFF_MAX = 14000;

export type ChantierReportInput = {
  title: string;
  id: string;
  attempt: number;
  /** Dernier message de Claude Code. */
  summary: string;
  /** Sortie de « git diff --stat » par rapport à la branche par défaut ; vide : aucun changement. */
  diffStat: string;
  diff: string;
  branch: string;
  pr: { number: number; url: string } | null;
  /** État des tests de la PR au moment du rapport, en une phrase, ou null si inconnu. */
  tests: string | null;
  /** Ce que le moteur n'a pas pu faire (poussée refusée, PR non créée…). */
  problems: string[];
};

/** Texte du rapport posté dans la conversation du Master (marqué « rapport » : l'app l'affiche comme une carte). */
export function buildChantierReport(r: ChantierReportInput): string {
  const lines = [
    `[Rapport automatique d’IA Master, ce n’est pas un message d’Antoine]`,
    `Rapport du chantier « ${r.title} » [${shortId(r.id)}], tentative ${r.attempt}.`,
    '',
    r.pr ? `PR : #${r.pr.number} ${r.pr.url}` : 'PR : aucune (rien n’a été poussé).',
    `Branche : ${r.branch}`,
    `Tests : ${r.tests ?? 'état inconnu (la CI de GitHub n’a pas encore répondu).'}`,
  ];
  for (const p of r.problems) lines.push(`Problème : ${p}`);
  lines.push('', 'Résumé de Claude Code :', truncateMiddle(r.summary.trim() || '(aucun résumé)', REPORT_SUMMARY_MAX));
  lines.push('', 'Fichiers modifiés (git diff --stat) :', r.diffStat.trim() || '(aucun changement)');
  if (r.diff.trim()) {
    lines.push('', 'Diff (tronqué si trop long) :', '````diff', truncateMiddle(r.diff.trim(), REPORT_DIFF_MAX), '````');
  }
  return lines.join('\n');
}

/** Taille d'un rapport ou d'un événement déjà traité, quand il est renvoyé à l'IA avec l'historique. */
export const HANDLED_AUTO_MAX = 3000;
export const HANDLED_DIFF_NOTE = '(diff retiré : déjà relu)';

/**
 * Message automatique déjà traité, allégé avant d'être renvoyé à l'IA : le diff d'un rapport est retiré et le reste coupé
 * (l'en-tête, la PR, les problèmes et le début du résumé restent). Rien ne change en base ni dans l'app.
 */
export function trimHandledAutoMessage(content: string): string {
  // Le diff est toujours la dernière partie du rapport (voir buildChantierReport).
  const at = content.lastIndexOf('\nDiff (tronqué si trop long) :\n````diff\n');
  const body = at < 0 ? content : `${content.slice(0, at)}\n${HANDLED_DIFF_NOTE}`;
  return truncateMiddle(body, HANDLED_AUTO_MAX);
}

/** Message automatique court pour le Master (échec, fusion refusée, fusion faite plus tard…). */
export function buildChantierEvent(c: { id: string; title: string }, text: string): string {
  return `[Événement automatique d’IA Master, ce n’est pas un message d’Antoine]\nChantier « ${c.title} » [${shortId(c.id)}] : ${text}`;
}

// ---------------------------------------------------------------------------
// Lecture d'un message automatique (l'app l'affiche comme une carte, jamais comme du texte brut)
// ---------------------------------------------------------------------------

export type AutoMessage = {
  /** Titre du chantier dont parle le message, ou null. */
  title: string | null;
  /** Identifiant court du chantier (« 3f9a1c2b »), ou null. */
  id: string | null;
  /** Numéro du passage de Claude Code (rapport), ou null. */
  attempt: number | null;
  pr: { number: number; url: string } | null;
  /** État des tests de la PR tel que le rapport le dit, ou null. */
  tests: string | null;
  problems: string[];
  /** Ce que dit l'événement (« la fusion est refusée… »), ou le message entier sans son en-tête. */
  text: string;
};

const AUTO_HEADER = /^\[[^\]\n]*(?:automatique d’IA Master)[^\]\n]*\]\n?/;

/** Le message sans sa première ligne d'en-tête « [Rapport automatique d’IA Master, ce n’est pas un message d’Antoine] ». */
export function autoMessageBody(content: string): string {
  return content.replace(AUTO_HEADER, '').trim();
}

/** Lit un rapport ou un événement posté par le moteur (voir buildChantierReport et buildChantierEvent). */
export function parseAutoMessage(content: string): AutoMessage {
  const body = autoMessageBody(content);
  const out: AutoMessage = { title: null, id: null, attempt: null, pr: null, tests: null, problems: [], text: body };
  const report = /^Rapport du chantier « (.+?) » \[([0-9a-f]{8})\], tentative (\d+)\./m.exec(body);
  if (report) {
    out.title = report[1];
    out.id = report[2];
    out.attempt = Number(report[3]);
    const pr = /^PR : #(\d+) (https:\/\/\S+)/m.exec(body);
    if (pr) out.pr = { number: Number(pr[1]), url: pr[2] };
    out.tests = /^Tests : (.+)$/m.exec(body)?.[1]?.trim() ?? null;
    out.problems = [...body.matchAll(/^Problème : (.+)$/gm)].map((m) => m[1].trim());
    return out;
  }
  const event = /^Chantier « (.+?) » \[([0-9a-f]{8})\] : ([\s\S]*)$/.exec(body);
  if (event) {
    out.title = event[1];
    out.id = event[2];
    out.text = event[3].trim();
  }
  return out;
}
