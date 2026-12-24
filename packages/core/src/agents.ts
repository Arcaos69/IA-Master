// Écran « Agents » : comment le Master pilote ses chantiers. Fonctions pures (sans réseau ni base) qui transforment les
// tâches (chantiers) et les messages (sessions de travail, conversation du Master) en capacité, cartes, colonnes,
// totaux de tokens et frise chronologique. Rien n'est inventé : une information absente reste null.
import {
  DEFAULT_PARALLEL_CHANTIERS,
  RUN_STATE_LABELS,
  abandonedDependencyMessage,
  chantierTone,
  dependencyStatus,
  finishedDate,
  isFinished,
  isPaused,
  parseAutoMessage,
  shelfOf,
  shortId,
  type ChantierTone,
  type RunState,
} from './chantiers.ts';
import { isEngineOnline, shortProfileLabel } from './chat.ts';
import type { Chat, ChatMessage, Engine, QuotaReading, ScheduledResume, Task } from './database.ts';
import { FREE_AI_CATALOG } from './free-ai.ts';
import { isWorkerResumePrompt, WORKER_PAUSE_RESUME_PROMPT } from './master.ts';
import {
  activeClaudeFocus,
  claudeFiveHourPct,
  decideClaudeAccount,
  formatDuration,
  formatParisClock,
  viewQuota,
  type ClaudeFocus, type ClaudeUrgence, effectiveSwitchSettings,
} from './quotas.ts';

// ---------------------------------------------------------------------------
// Entrées
// ---------------------------------------------------------------------------

/** Un message tel que l'écran le lit. `content` peut être vide pour les réponses de Claude Code (non chargées). */
export type AgentMessage = Pick<
  ChatMessage,
  'id' | 'chat_id' | 'role' | 'status' | 'profile_id' | 'model' | 'usage' | 'notice' | 'kind' | 'chantier_id' | 'actions' | 'created_at' | 'updated_at'
> & { content: string };

/** Les conversations utiles : le Master de chaque projet et la session de travail de chaque chantier. */
export type AgentChat = Pick<Chat, 'id' | 'kind' | 'task_id' | 'project_id'>;

export type AgentInput = { tasks: readonly Task[]; chats: readonly AgentChat[]; messages: readonly AgentMessage[] };

// ---------------------------------------------------------------------------
// Petits formats
// ---------------------------------------------------------------------------

/** « Claude 1 », « Gemini » : nom court d'un compte à partir de son identifiant de profil. */
export function accountLabel(profileId: string | null | undefined): string | null {
  if (!profileId) return null;
  const claude = /^claude-(\d+)$/.exec(profileId);
  if (claude) return `Claude ${claude[1]}`;
  if (profileId === 'antigravity') return 'Gemini';
  return FREE_AI_CATALOG.find((a) => a.id === profileId)?.name ?? profileId;
}

/** « Sonnet », « Opus », « Haiku » ; un modèle inconnu reste tel quel. */
export function modelLabel(model: string | null | undefined): string | null {
  if (!model) return null;
  const m = model.toLowerCase();
  if (m.includes('opus')) return 'Opus';
  if (m.includes('sonnet')) return 'Sonnet';
  if (m.includes('haiku')) return 'Haiku';
  return model;
}

/** « 45 s », « 12 min », « 2 h 05 », « 3 j 4 h ». */
export function formatSpan(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s} s`;
  const min = Math.floor(s / 60);
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h} h ${String(min % 60).padStart(2, '0')}`;
  return `${Math.floor(h / 24)} j ${h % 24} h`;
}

/** « 12 340 » ou « 1,2 M » : tokens lisibles. */
export function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace('.', ',')} M`;
  if (n >= 10_000) return `${Math.round(n / 1000)} k`;
  return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
}

const STOP_WORDS = new Set(['de', 'du', 'des', 'la', 'le', 'les', 'un', 'une', 'et', 'à', 'a', 'au', 'aux', 'en', 'pour', 'sur', 'dans', 'd', 'l']);
const NAME_MAX = 24;

/**
 * Nom court lisible d'un chantier : retire le préfixe « Domaine : », ignore ce qui suit une parenthèse, garde 2 à 3 mots
 * significatifs (sans « de », « du », « la »…), première lettre en capitale, coupé proprement. Jamais vide.
 */
export function shortName(title: string): string {
  let text = title.replace(/\s+/g, ' ').trim();
  const colon = text.indexOf(':');
  if (colon > 0 && colon <= 30 && text.slice(colon + 1).trim().length > 0) text = text.slice(colon + 1).trim();
  text = text.replace(/\(.*$/, '').replace(/[«»"“”,;.!?]/g, ' ').trim();
  const words = text.split(/[\s’']+/).filter(Boolean);
  const significant = words.filter((w) => !STOP_WORDS.has(w.toLowerCase()));
  const picked = (significant.length > 0 ? significant : words).slice(0, 3);
  let name = '';
  for (const w of picked) {
    const next = name ? `${name} ${w}` : w;
    if (next.length > NAME_MAX) break;
    name = next;
  }
  if (!name) name = (picked[0] ?? '').slice(0, NAME_MAX - 1) + (picked[0] && picked[0].length > NAME_MAX - 1 ? '…' : '');
  if (!name) return 'Chantier';
  return name.charAt(0).toUpperCase() + name.slice(1);
}

/** Crans de la jauge de tokens : 0 sans mesure, sinon 1 à 5 sur une échelle logarithmique (`max` = le plus gros du moment). */
export function tokenTier(tokens: number | null, max: number): number {
  if (tokens === null || !(tokens > 0)) return 0;
  if (!(max > 1) || tokens >= max) return 5;
  return Math.min(5, Math.max(1, Math.ceil((Math.log(1 + tokens) / Math.log(1 + max)) * 5)));
}

/** Le plus gros consommateur parmi les chantiers qui travaillent (pas « En file »), tokens > 0 ; égalité : le plus ancien. */
export function topSmoker(cards: readonly AgentCard[]): string | null {
  let best: AgentCard | null = null;
  for (const c of cards) {
    if (!c.column || c.column === 'queued' || !c.tokens || c.tokens <= 0) continue;
    if (!best || c.tokens > (best.tokens ?? 0) || (c.tokens === best.tokens && (c.elapsedMs > best.elapsedMs || (c.elapsedMs === best.elapsedMs && c.id < best.id)))) best = c;
  }
  return best?.id ?? null;
}

/** La brique la plus gourmande de tout le mur (tokens > 0), une seule ; égalité : la fusion la plus ancienne. */
export function wallTopBrick(rows: readonly WallRow[]): string | null {
  let best: AgentCard | null = null;
  const at = (c: AgentCard) => Date.parse(c.finishedAt ?? c.updatedAt) || 0;
  for (const row of rows)
    for (const c of row.bricks) {
      if (!c.tokens || c.tokens <= 0) continue;
      if (!best || c.tokens > (best.tokens ?? 0) || (c.tokens === best.tokens && (at(c) < at(best) || (at(c) === at(best) && c.id < best.id)))) best = c;
    }
  return best?.id ?? null;
}

// ---------------------------------------------------------------------------
// Capacité
// ---------------------------------------------------------------------------

/** Les mêmes états que le moteur tient pour ouverts (master-actions.ts, ACTIVE) : un brouillon n'est pas ouvert. */
const COUNTED_OPEN: readonly RunState[] = ['queued', 'running', 'reported', 'merging', 'failed'];

export type Capacity = {
  /** Places de travail occupées (chantiers en cours). */
  running: number;
  maxParallel: number;
  /** Chantiers lancés qui attendent une place (corrections comprises). */
  queued: number;
  /** Chantiers ouverts (en file, en cours, à relire, en fusion, en échec), tous projets confondus. */
  open: number;
};

export function summarizeCapacity(
  tasks: readonly Pick<Task, 'run_state'>[],
  maxParallel: number = DEFAULT_PARALLEL_CHANTIERS,
): Capacity {
  let running = 0;
  let queued = 0;
  let open = 0;
  for (const t of tasks) {
    if (t.run_state === 'running') running += 1;
    if (t.run_state === 'queued') queued += 1;
    if (COUNTED_OPEN.includes(t.run_state)) open += 1;
  }
  return { running, maxParallel, queued, open };
}

// ---------------------------------------------------------------------------
// Index des messages
// ---------------------------------------------------------------------------

type Index = {
  /** Messages de la session de travail de chaque chantier, du plus ancien au plus récent. */
  worker: Map<string, AgentMessage[]>;
  /** Messages de la conversation du Master de chaque projet, du plus ancien au plus récent. */
  master: Map<string, AgentMessage[]>;
};

const byDate = (a: AgentMessage, b: AgentMessage) => (a.created_at ?? '').localeCompare(b.created_at ?? '') || a.id.localeCompare(b.id);

function indexMessages(input: AgentInput): Index {
  const workerChat = new Map<string, string>();
  const masterChat = new Map<string, string>();
  for (const c of input.chats) {
    if (c.kind === 'worker' && c.task_id) workerChat.set(c.id, c.task_id);
    if (c.kind === 'master' && c.project_id) masterChat.set(c.id, c.project_id);
  }
  const worker = new Map<string, AgentMessage[]>();
  const master = new Map<string, AgentMessage[]>();
  for (const m of input.messages) {
    const taskId = workerChat.get(m.chat_id);
    const projectId = masterChat.get(m.chat_id);
    if (taskId) worker.set(taskId, [...(worker.get(taskId) ?? []), m]);
    else if (projectId) master.set(projectId, [...(master.get(projectId) ?? []), m]);
  }
  for (const list of worker.values()) list.sort(byDate);
  for (const list of master.values()) list.sort(byDate);
  return { worker, master };
}

const isPass = (m: AgentMessage) => m.role === 'assistant' && m.status !== 'pending';

/** Total de tokens (entrée + sortie) des réponses données ; null si aucune n'a de mesure. */
export function sumTokens(messages: readonly Pick<AgentMessage, 'usage'>[]): number | null {
  let total = 0;
  let any = false;
  for (const m of messages) {
    const u = m.usage;
    if (!u) continue;
    const n = (Number(u.input_tokens) || 0) + (Number(u.output_tokens) || 0);
    if (n > 0) {
      total += n;
      any = true;
    }
  }
  return any ? total : null;
}

/** Corrections demandées à Claude Code : les messages de la session après le prompt d'origine (hors reprise automatique). */
function correctionPrompts(worker: readonly AgentMessage[]): AgentMessage[] {
  return worker.filter((m) => m.role === 'user').slice(1).filter((m) => !isWorkerResumePrompt(m.content));
}

// ---------------------------------------------------------------------------
// Colonnes et cartes
// ---------------------------------------------------------------------------

export const AGENT_COLUMNS = [
  { id: 'queued', label: 'En file' },
  { id: 'running', label: 'En cours' },
  { id: 'review', label: 'À relire' },
  { id: 'correction', label: 'En correction' },
  { id: 'merging', label: 'En cours de fusion' },
] as const;
export type AgentColumnId = (typeof AGENT_COLUMNS)[number]['id'];

/**
 * Le chantier est-il repris pour une correction du Master ? `attempt` monte quand un passage démarre : un chantier en
 * file a fini `attempt` passages, un chantier en cours en est à son n°`attempt`. Il y a correction quand le passage à
 * venir (ou en cours) est au moins le 2e ET que le Master a écrit un prompt de correction pour lui (un redémarrage du
 * serveur remet aussi un chantier en file, sans correction). `corrections` = null : messages inconnus, on se fie à `attempt`.
 */
export function isCorrection(task: Pick<Task, 'run_state' | 'attempt'>, corrections: number | null): boolean {
  if (task.run_state !== 'queued' && task.run_state !== 'running') return false;
  const pass = task.run_state === 'running' ? task.attempt : task.attempt + 1;
  return pass >= 2 && (corrections === null || corrections >= pass - 1);
}

/**
 * Station d'un chantier sur le Plateau (5 étapes). Un échec attend une décision : il est « À relire ».
 * Les brouillons (jamais lancés) et les chantiers terminés (fusionnés : brique du mur ; fermés, annulés : Historique)
 * n'ont pas de station : null.
 */
export function columnOf(
  task: Pick<Task, 'run_state' | 'attempt'>,
  corrections: number | null = null,
): AgentColumnId | null {
  switch (task.run_state) {
    case 'draft':
      return null;
    case 'queued':
    case 'running':
      return isCorrection(task, corrections) ? 'correction' : task.run_state;
    case 'reported':
    case 'failed':
      return 'review';
    case 'merging':
      return 'merging';
    default:
      return null;
  }
}

export type AgentCard = {
  id: string;
  shortId: string;
  /** Nom court lisible, tiré du titre (voir shortName) : c'est lui qu'on affiche sous un personnage et dans la bulle. */
  name: string;
  title: string;
  projectId: string;
  state: RunState;
  stateLabel: string;
  /** Station sur le Plateau ; null pour une fusion terminée (brique du mur). */
  column: AgentColumnId | null;
  tone: ChantierTone;
  attention: string;
  attempt: number;
  prNumber: number | null;
  prUrl: string;
  /** Compte et modèle qui travaillent (ou ont travaillé) : lus sur la dernière réponse de Claude Code ; null si inconnus. */
  profileId: string | null;
  account: string | null;
  model: string | null;
  /** Vrai quand Claude Code travaille à cet instant (point animé). */
  working: boolean;
  /** Compte du passage de travail en cours (message au statut « running »), pas celui d'un ancien passage ; null si inconnu. */
  workingProfileId: string | null;
  /** Tokens consommés par la session de travail, ou null si aucune mesure. */
  tokens: number | null;
  elapsedMs: number;
  /** « travaille depuis 12 min », « attend depuis 3 h 02 », « a duré 1 h 20 ». */
  elapsedText: string;
  updatedAt: string;
  /** Date de mise en file (celle que le moteur trie : `queued_at`, sinon la création). */
  queuedAt: string;
  /** Chantier « après » lequel celui-ci doit démarrer, ou null. */
  dependsOn: string | null;
  /** Date de fin d'un chantier terminé, sinon null. */
  finishedAt: string | null;
  /** Antoine l'a mis en pause : il ne démarre pas. */
  paused: boolean;
  /** Renfort Opus demandé pour le passage en attente ou en cours : les estimations comptent avec Opus. */
  renfort?: boolean;
};

function elapsedFor(task: Task, passes: readonly AgentMessage[], now: number): { ms: number; text: string } {
  const at = (iso: string) => {
    const t = Date.parse(iso);
    return Number.isFinite(t) ? t : now;
  };
  if (isFinished(task.run_state) || task.run_state === 'failed') {
    const end = isFinished(task.run_state) ? (finishedDate(task) ?? task.updated_at) : task.updated_at;
    const ms = Math.max(0, at(end) - at(task.created_at));
    return { ms, text: `a duré ${formatSpan(ms)}` };
  }
  if (task.run_state === 'running') {
    const live = [...passes].reverse().find((m) => m.status === 'running');
    const ms = Math.max(0, now - at(live?.created_at ?? task.updated_at));
    return { ms, text: `travaille depuis ${formatSpan(ms)}` };
  }
  const since = task.run_state === 'queued' ? (task.queued_at ?? task.updated_at) : task.updated_at;
  const ms = Math.max(0, now - at(since));
  return { ms, text: `attend depuis ${formatSpan(ms)}` };
}

/**
 * La durée d'une carte, à l'heure `now`, pour une carte construite à `builtAt` : la même phrase que `buildCards`, sans
 * reconstruire les cartes chaque seconde. Un chantier terminé ou en échec garde sa durée.
 */
export function elapsedTextAt(card: Pick<AgentCard, 'state' | 'elapsedMs' | 'elapsedText'>, builtAt: number, now: number): string {
  if (isFinished(card.state) || card.state === 'failed') return card.elapsedText;
  const ms = card.elapsedMs + Math.max(0, now - builtAt);
  return `${card.state === 'running' ? 'travaille' : 'attend'} depuis ${formatSpan(ms)}`;
}

export type BuildOptions = { now?: number; finishedPerColumn?: number };

/** Un chantier reçu incomplet (date, texte ou tentative manquants) est complété par du vide : l'écran ne plante pas. */
function completeTask(task: Task): Task {
  return {
    ...task,
    title: task.title ?? '',
    attention: task.attention ?? '',
    prompt: task.prompt ?? '',
    pr_url: task.pr_url ?? '',
    last_report: task.last_report ?? '',
    attempt: Number.isFinite(task.attempt) ? task.attempt : 0,
    created_at: task.created_at ?? '',
    updated_at: task.updated_at ?? '',
  };
}

/** Une carte par chantier lancé (les brouillons sont laissés de côté), du plus urgent au plus récent. */
export function buildCards(input: AgentInput, opts: BuildOptions = {}): AgentCard[] {
  const now = opts.now ?? Date.now();
  const index = indexMessages(input);
  const cards: AgentCard[] = [];
  for (const raw of input.tasks) {
    const task = completeTask(raw);
    const worker = index.worker.get(task.id) ?? [];
    const passes = worker.filter(isPass);
    const known = input.chats.some((c) => c.kind === 'worker' && c.task_id === task.id);
    const column = columnOf(task, known ? correctionPrompts(worker).length : null);
    // Brouillon, ou terminé et rangé (fermé, annulé, fusion de plus de 7 jours) : hors du Plateau.
    if (task.run_state === 'draft' || shelfOf(task, now) === 'history') continue;
    const last = [...passes].reverse().find((m) => m.profile_id || m.model) ?? null;
    const elapsed = elapsedFor(task, passes, now);
    cards.push({
      id: task.id,
      shortId: shortId(task.id),
      name: shortName(task.title),
      title: task.title,
      projectId: task.project_id,
      state: task.run_state,
      stateLabel: isPaused(task) ? 'En pause' : RUN_STATE_LABELS[task.run_state],
      column,
      tone: chantierTone(task),
      attention: task.attention.trim(),
      attempt: task.attempt,
      prNumber: task.pr_number,
      prUrl: task.pr_url,
      profileId: last?.profile_id ?? null,
      account: accountLabel(last?.profile_id),
      model: modelLabel(last?.model),
      working: task.run_state === 'running',
      workingProfileId:
        task.run_state === 'running' ? ([...passes].reverse().find((m) => m.status === 'running')?.profile_id ?? null) : null,
      tokens: sumTokens(passes),
      elapsedMs: elapsed.ms,
      elapsedText: elapsed.text,
      updatedAt: task.updated_at,
      queuedAt: task.queued_at ?? task.created_at,
      dependsOn: task.depends_on,
      finishedAt: isFinished(task.run_state) ? finishedDate(task) : null,
      paused: isPaused(task),
      ...(task.renfort ? { renfort: true } : {}),
    });
  }
  return cards.sort((a, b) => a.updatedAt.localeCompare(b.updatedAt) * -1 || a.id.localeCompare(b.id));
}

/** Chantiers que le Master a en main (affichés sur le schéma) : lancés et pas terminés. */
export function isActiveCard(card: Pick<AgentCard, 'state'>): boolean {
  return card.state !== 'draft' && !isFinished(card.state);
}

/** Pose du personnage d'un chantier sur le schéma : travaille, attend, à relire, en correction, fusion, fini, échec. « idle » : le Master au repos (aucun chantier) ; agentPose() ne le renvoie jamais. « walk » : le personnage marche vers sa nouvelle station (le composant le choisit pendant un déplacement) ; agentPose() ne le renvoie pas non plus. */
export type AgentPoseId = 'working' | 'queued' | 'review' | 'fixing' | 'merging' | 'merged' | 'failed' | 'idle' | 'walk';

/**
 * Le Master tient-il son fouet (clin d'œil sur le Plateau) ? Seulement quand sa bulle parle de travail (pose « working »,
 * jamais « idle », « merging » ou « review ») ET qu'au moins un chantier est réellement en cours.
 */
export function showMasterWhip(input: { pose: AgentPoseId; running: number; workers: number }): boolean {
  return input.pose === 'working' && (input.running > 0 || input.workers > 0);
}

/** Pose du personnage selon l'état de la carte (cohérente avec les colonnes : la correction passe avant « en file » / « en cours »). */
export function agentPose(card: Pick<AgentCard, 'state' | 'column'>): AgentPoseId {
  switch (card.state) {
    case 'failed':
      return 'failed';
    case 'merging':
      return 'merging';
    case 'reported':
      return 'review';
    case 'merged':
    case 'closed':
    case 'cancelled':
      return 'merged';
    case 'running':
      return card.column === 'correction' ? 'fixing' : 'working';
    default:
      // En file (ou brouillon) : il attend, sauf s'il est repris pour une correction du Master.
      return card.column === 'correction' ? 'fixing' : 'queued';
  }
}

// ---------------------------------------------------------------------------
// Le Plateau : la scène (stations, mur des fusions, déplacements, bulle du Master, batteries)
// ---------------------------------------------------------------------------

/** Un chantier actif posé sur une des 5 stations de la ligne de production. */
export type StageCharacter = {
  id: string;
  card: AgentCard;
  station: AgentColumnId;
  /** Rang dans la file (1 = le plus ancien) pour la station « En file », sinon null. */
  rank: number | null;
  pose: AgentPoseId;
};

/** Un chantier qui travaille à cet instant avec un compte connu : le câble de ce compte va à sa station. */
export type StageWorker = { id: string; profileId: string; station: 'running' | 'correction' };

export type Stage = {
  characters: StageCharacter[];
  /** Chantiers « running » dont le compte du passage en cours est connu (aucun câble sans eux). */
  workers: StageWorker[];
  /** Compte du premier chantier qui travaille à cet instant (passage en cours), ou null. */
  workingProfileId: string | null;
};

/**
 * Ordre réel de passage des chantiers en file : le plus ancien en file d'abord (comme le moteur), mais un chantier qui
 * attend un autre (« après X ») passe toujours après lui quand X est lui aussi dans la liste. Fonction pure, sans mutation.
 */
export function queueOrder<T extends Pick<AgentCard, 'id' | 'dependsOn' | 'queuedAt'>>(items: readonly T[]): T[] {
  const base = [...items].sort((a, b) => a.queuedAt.localeCompare(b.queuedAt) || a.id.localeCompare(b.id));
  const byId = new Map(base.map((t) => [t.id, t]));
  const out: T[] = [];
  const placed = new Set<string>();
  const place = (t: T, trail: Set<string>) => {
    if (placed.has(t.id) || trail.has(t.id)) return; // `trail` : garde-fou contre un cycle
    trail.add(t.id);
    const dep = t.dependsOn ? byId.get(t.dependsOn) : undefined;
    if (dep) place(dep, trail);
    placed.add(t.id);
    out.push(t);
  };
  for (const t of base) place(t, new Set());
  return out;
}

/** Les cartes « en file » (état « queued »), dans l'ordre réel de passage. */
export function waitingCards(cards: readonly AgentCard[]): AgentCard[] {
  return queueOrder(cards.filter((c) => c.state === 'queued'));
}

/** « Après : titre (état) » pour la fiche d'un chantier qui en attend un autre ; null sans dépendance. Dépendance introuvable : son identifiant court. */
export function afterLine(task: Pick<Task, 'depends_on'>, tasks: readonly Pick<Task, 'id' | 'title' | 'run_state'>[]): string | null {
  if (!task.depends_on) return null;
  const dep = tasks.find((t) => t.id === task.depends_on);
  return dep ? `Après : ${dep.title} (${RUN_STATE_LABELS[dep.run_state]})` : `Après : chantier ${shortId(task.depends_on)}`;
}

// ---------------------------------------------------------------------------
// Pourquoi un chantier en file ne démarre pas
// ---------------------------------------------------------------------------

export type WaitCause = 'paused' | 'offline' | 'attention' | 'abandoned' | 'dependency' | 'resume' | 'full' | 'unknown';

export type WaitInfo = {
  cause: WaitCause;
  /** Phrase courte affichée sous le chantier. */
  text: string;
  /** Cause « resume » : compte et heure de la reprise programmée. */
  profileId?: string;
  at?: string;
  /** La reprise attend le compte du mode focus. */
  focus?: boolean;
  /** Cause « dependency » : titre du chantier attendu. */
  title?: string;
  /** Cause « offline » : « Serveur » ou « PC ». */
  machine?: string;
};

export type WaitContext = {
  now: number;
  /** Reprises programmées encore à faire. */
  resumes: readonly Pick<ScheduledResume, 'task_id' | 'profile_id' | 'prevue_a'>[];
  maxParallel: number;
  /** Chantiers en cours, tous projets confondus. */
  running: number;
  /** Liste vide : inconnue, on ne déclare aucun moteur hors ligne. */
  engines: readonly Pick<Engine, 'id' | 'kind' | 'last_seen_at'>[];
  /** Compte du mode focus actif, sinon null. */
  focusProfileId: string | null;
};

type WaitTask = Pick<Task, 'id' | 'title' | 'run_state' | 'engine_id'>;

/** « à 23 h 50 » (heure de Paris), précédé du jour quand ce n'est pas aujourd'hui : « le 25/12 à 8 h 00 ». */
export function parisWhen(at: Date, now: number): string {
  const day = (ms: number) => new Intl.DateTimeFormat('fr-FR', { timeZone: 'Europe/Paris', day: '2-digit', month: '2-digit' }).format(ms);
  const date = day(at.getTime());
  return `${date === day(now) ? '' : `le ${date} `}à ${formatParisClock(at)}`;
}

/** Nom du moteur qui manque à ce chantier (« Serveur » ou « PC »), ou null s'il peut le prendre. */
function offlineMachine(engineId: string | null, ctx: Pick<WaitContext, 'engines' | 'now'>): string | null {
  // Un chantier déjà lié à un moteur n'est repris que par lui.
  const able = engineId ? ctx.engines.filter((e) => e.id === engineId) : ctx.engines;
  if (able.length === 0 || able.some((e) => isEngineOnline(e, ctx.now))) return null;
  return able.every((e) => e.kind === 'pc') ? 'PC' : 'Serveur';
}

/**
 * La raison de chaque chantier en file (clé = id) : sa pause, le moteur, son texte d'attention, sa dépendance, sa reprise
 * programmée, puis les places. Faute de cause connue : « unknown », sans rien inventer.
 */
export function queueReasons(cards: readonly AgentCard[], tasks: readonly WaitTask[], ctx: WaitContext): Map<string, WaitInfo> {
  const out = new Map<string, WaitInfo>();
  const byId = new Map(tasks.map((t) => [t.id, t]));
  let places = Math.max(0, ctx.maxParallel - ctx.running);
  for (const card of waitingCards(cards)) {
    const dep = card.dependsOn ? byId.get(card.dependsOn) : undefined;
    const status = dependencyStatus(dep);
    const resume = ctx.resumes.find((r) => r.task_id === card.id);
    const machine = offlineMachine(byId.get(card.id)?.engine_id ?? null, ctx);
    let info: WaitInfo;
    if (card.paused) info = { cause: 'paused', text: 'En pause : tu l’as mis en pause.' };
    else if (machine) info = { cause: 'offline', machine, text: `${machine} hors ligne : il démarrera à son retour.` };
    else if (card.attention) info = { cause: 'attention', text: card.attention };
    else if (dep && status === 'abandoned') info = { cause: 'abandoned', text: abandonedDependencyMessage(dep.title) };
    else if (dep && status === 'waiting') info = { cause: 'dependency', title: dep.title, text: `Attend la fusion de « ${dep.title} »` };
    else if (resume) {
      const focus = resume.profile_id === ctx.focusProfileId;
      const at = new Date(resume.prevue_a);
      const when = at.getTime() > ctx.now ? parisWhen(at, ctx.now) : 'dans un instant';
      info = {
        cause: 'resume',
        profileId: resume.profile_id,
        at: resume.prevue_a,
        focus,
        text: `Reprise prévue ${when} sur ${accountLabel(resume.profile_id)}${focus ? ' (mode focus)' : ''}`,
      };
    } else if (places > 0) {
      places -= 1;
      info = { cause: 'unknown', text: 'En file, pas encore démarré.' };
    } else {
      const taken = ctx.running >= ctx.maxParallel;
      info = {
        cause: 'full',
        text: taken ? `Aucune place libre (${ctx.running} sur ${ctx.maxParallel} occupées)` : 'Aucune place libre : d’autres passent avant lui.',
      };
    }
    out.set(card.id, info);
  }
  return out;
}

const chantiers = (n: number, one: string, many: string) => (n > 1 ? `${n} chantiers ${many}` : `${n} chantier ${one}`);

/** La raison principale de la file en une phrase : celle qui retient le plus de chantiers (à égalité, le premier de la file). */
export function queueSummary(cards: readonly AgentCard[], reasons: ReadonlyMap<string, WaitInfo>, now: number): string | null {
  const groups = new Map<string, WaitInfo[]>();
  for (const card of waitingCards(cards)) {
    const info = reasons.get(card.id);
    if (!info) continue;
    const key = info.cause === 'resume' ? `resume:${info.profileId}` : info.cause === 'attention' ? `attention:${info.text}` : info.cause;
    groups.set(key, [...(groups.get(key) ?? []), info]);
  }
  // Le tri est stable : à égalité, le groupe du chantier le plus ancien reste devant.
  const main = [...groups.values()].sort((a, b) => b.length - a.length)[0];
  if (!main) return null;
  const n = main.length;
  const first = main[0];
  switch (first.cause) {
    case 'paused':
      return chantiers(n, 'est en pause (par toi)', 'sont en pause (par toi)');
    case 'offline':
      return `${first.machine} hors ligne : ${chantiers(n, 'attend', 'attendent')}`;
    case 'attention':
      return n > 1 ? `${n} chantiers : ${first.text}` : first.text;
    case 'abandoned':
      return chantiers(n, 'attend une décision du Master', 'attendent une décision du Master');
    case 'dependency':
      return chantiers(n, `attend la fusion de « ${first.title} »`, 'attendent un autre chantier');
    case 'resume': {
      const times = main.map((i) => Date.parse(i.at as string)).sort((a, b) => a - b);
      let when = times[0] > now ? parisWhen(new Date(times[0]), now) : 'dans un instant';
      // Des heures différentes : la première, annoncée comme telle.
      if (times[0] > now && times[0] !== times[n - 1]) when = when.startsWith('le ') ? `à partir du ${when.slice(3)}` : `à partir de ${when.slice(2)}`;
      return `${chantiers(n, 'reprend', 'reprennent')} ${when} sur ${accountLabel(first.profileId)}${first.focus ? ' : mode focus' : ''}`;
    }
    case 'full':
      return chantiers(n, 'attend une place', 'attendent une place');
    default:
      return chantiers(n, 'en file', 'en file');
  }
}

export type ResumeNow = { ok: true } | { ok: false; reason: string };

/**
 * « Reprendre maintenant » aurait-il un effet ? Annuler la reprise rend le chantier à la file ; le moteur choisit alors le
 * compte avec decideClaudeAccount. S'il reprogrammerait aussitôt, on l'explique au lieu de proposer le bouton.
 */
export function resumeNowCheck(input: {
  readings: QuotaReading[];
  /** Comptes Claude prêts. */
  claudeIds: string[];
  resumeProfileId: string;
  now: number;
  focus: ClaudeFocus | null;
  /** Mode Urgence : seuils à 100 %. */
  urgence?: ClaudeUrgence | null;
  paused?: boolean;
  /** Aucun moteur en ligne pour le reprendre. */
  offline?: boolean;
}): ResumeNow {
  const { readings, claudeIds, resumeProfileId, now, focus } = input;
  if (input.paused) return { ok: false, reason: 'Ce chantier est en pause : relance-le d’abord.' };
  if (input.offline) return { ok: false, reason: 'Serveur hors ligne : il ne peut pas reprendre maintenant.' };
  if (claudeIds.length === 0) return { ok: true };
  const on = activeClaudeFocus(focus, readings, claudeIds, now);
  const decision = decideClaudeAccount(readings, claudeIds, on?.profileId ?? resumeProfileId, now, effectiveSwitchSettings(input.urgence, now), focus);
  if (decision.action !== 'programmer') return { ok: true };
  const account = accountLabel(decision.compte);
  const when = parisWhen(decision.a, now);
  return {
    ok: false,
    reason: on
      ? `Mode focus : seul ${account} est autorisé, et il n’est pas libre. Reprise possible ${when}.`
      : `Aucun compte Claude n’est libre. ${account} le sera ${when}.`,
  };
}

/** Pose chaque carte active sur sa station. `capacity` : réservé à la mise en page. */
export function buildStage(cards: readonly AgentCard[], _capacity?: Capacity | null): Stage {
  const active = cards.filter((c) => isActiveCard(c) && c.column !== null);
  const queue = waitingCards(active);
  const characters: StageCharacter[] = active
    .map((card) => ({
      id: card.id,
      card,
      station: card.column as AgentColumnId,
      rank: card.column === 'queued' ? queue.findIndex((q) => q.id === card.id) + 1 : null,
      pose: agentPose(card),
    }))
    .sort((a, b) => a.card.updatedAt.localeCompare(b.card.updatedAt) || a.id.localeCompare(b.id));
  const workers: StageWorker[] = characters
    .filter((c) => c.card.state === 'running' && c.card.working && c.card.workingProfileId && (c.station === 'running' || c.station === 'correction'))
    .map((c) => ({ id: c.id, profileId: c.card.workingProfileId as string, station: c.station as 'running' | 'correction' }));
  return { characters, workers, workingProfileId: workers[0]?.profileId ?? null };
}

// ---------------------------------------------------------------------------
// Le mur des fusions : 7 derniers jours, une rangée par projet
// ---------------------------------------------------------------------------

export type WallRow = {
  projectId: string;
  /** Date de la fusion la plus récente de ce projet (ISO). */
  lastAt: string;
  /** Les fusions du projet, la plus récente à gauche. */
  bricks: AgentCard[];
};

/**
 * Les fusions des 7 derniers jours (pas de limite de nombre), groupées par projet : une rangée par projet, briques par
 * date de fusion (la plus récente d'abord), rangées du projet qui a fusionné le plus récemment au plus ancien.
 */
export function fusionWall(cards: readonly AgentCard[], now: number = Date.now()): WallRow[] {
  const date = (c: AgentCard) => c.finishedAt ?? c.updatedAt;
  const ms = (c: AgentCard) => Date.parse(date(c)) || 0;
  const merged = cards.filter((c) => c.state === 'merged' && shelfOf({ run_state: 'merged', finished_at: c.finishedAt, updated_at: c.updatedAt }, now) === 'merged');
  const rows = new Map<string, AgentCard[]>();
  for (const c of merged) rows.set(c.projectId, [...(rows.get(c.projectId) ?? []), c]);
  return [...rows.entries()]
    .map(([projectId, bricks]): WallRow => {
      bricks.sort((a, b) => ms(b) - ms(a) || a.id.localeCompare(b.id));
      return { projectId, lastAt: date(bricks[0]), bricks };
    })
    .sort((a, b) => Date.parse(b.lastAt) - Date.parse(a.lastAt) || a.projectId.localeCompare(b.projectId));
}

/**
 * Combien de briques tiennent entièrement dans `width` (la rangée mesurée, sans le nom du projet). Au moins une ;
 * null (pas encore mesuré) : une seule, pour ne rien couper.
 */
export function wallCapacity(width: number | null, brickWidth: number): number {
  if (width === null || !Number.isFinite(width) || brickWidth <= 0) return 1;
  return Math.max(1, Math.floor((width + 0.01) / brickWidth)); // marge pour les arrondis de mesure
}

/** `hidden` : fusions de moins de 7 jours qui ne tiennent pas sur la rangée (elles sont dans l'Historique). */
export type FittedWallRow = WallRow & { hidden: number };

/** Garde les `capacity` briques les plus récentes de chaque rangée (fusionWall les range de la plus récente à la plus ancienne). */
export function fitWall(rows: readonly WallRow[], capacity: number): FittedWallRow[] {
  return rows.map((row) => {
    const bricks = row.bricks.slice(0, capacity);
    return { ...row, bricks, hidden: row.bricks.length - bricks.length };
  });
}

export type StageMove = { id: string; from: AgentColumnId; to: AgentColumnId };
export type StageArrival = { id: string; station: AgentColumnId; at: number };
/** Un paquet sur un lien : vermillon Master → chantier (lancement, correction), crème chantier → Master (rapport reçu). */
export type StagePacket = {
  id: string;
  reason: 'launch' | 'fix' | 'report' | 'merge';
  color: 'vermillon' | 'creme';
  direction: 'to-chantier' | 'to-master';
};
export type StageDiff = {
  moves: StageMove[];
  arrivals: StageArrival[];
  departures: string[];
  packets: StagePacket[];
};

/** Ce qui change entre deux états de la scène. Liste vide partout si rien ne change. */
export function diffStations(prev: Pick<Stage, 'characters'>, next: Pick<Stage, 'characters'>, now: number = Date.now()): StageDiff {
  const before = new Map(prev.characters.map((c) => [c.id, c]));
  const after = new Map(next.characters.map((c) => [c.id, c]));
  const diff: StageDiff = { moves: [], arrivals: [], departures: [], packets: [] };
  for (const c of next.characters) {
    const old = before.get(c.id);
    if (!old) {
      diff.arrivals.push({ id: c.id, station: c.station, at: now });
      if (c.station === 'queued') diff.packets.push({ id: c.id, reason: 'launch', color: 'vermillon', direction: 'to-chantier' });
      continue;
    }
    if (old.station === c.station) continue;
    diff.moves.push({ id: c.id, from: old.station, to: c.station });
    if (c.station === 'correction') diff.packets.push({ id: c.id, reason: 'fix', color: 'vermillon', direction: 'to-chantier' });
    else if (c.station === 'review') diff.packets.push({ id: c.id, reason: 'report', color: 'creme', direction: 'to-master' });
    else if (c.station === 'merging') diff.packets.push({ id: c.id, reason: 'merge', color: 'vermillon', direction: 'to-chantier' });
  }
  for (const c of prev.characters) if (!after.has(c.id)) diff.departures.push(c.id);
  return diff;
}

/** Badge du tablier : le n° du compte Claude (« 1 », « 2 ») et l'initiale du modèle (O, S, H). null si inconnu. */
export function badgeOf(
  card: Pick<AgentCard, 'account' | 'model'>,
): { digit: '1' | '2' | null; letter: 'O' | 'S' | 'H' | null } {
  const digit = /^Claude ([12])$/.exec(card.account ?? '')?.[1] as '1' | '2' | undefined;
  const letter = ({ Opus: 'O', Sonnet: 'S', Haiku: 'H' } as const)[card.model as 'Opus'] ?? null;
  return { digit: digit ?? null, letter };
}

/** `focus` : le chantier dont parle la bulle (il est toujours posé sur la station qui correspond), null au repos. */
export type MasterLine = { text: string; idle: boolean; focus: string | null };
export const MASTER_LAUNCH_MS = 8000;

/** La phrase de la bulle du Master, par priorité (fusion, relecture, lancement récent, attente, échec, repos). */
export function masterLine(
  cards: readonly AgentCard[],
  recent: readonly { id: string; at: number }[],
  now: number = Date.now(),
  reasons?: ReadonlyMap<string, WaitInfo>,
): MasterLine {
  const active = cards.filter(isActiveCard);
  const say = (text: string, c: AgentCard): MasterLine => ({ text, idle: false, focus: c.id });
  const merging = active.find((c) => c.state === 'merging');
  if (merging) return say(merging.prNumber ? `Fusion de la PR n° ${merging.prNumber}` : 'Fusion en cours', merging);
  const reported = active.find((c) => c.state === 'reported');
  if (reported) return say(`Je relis « ${reported.name} »`, reported);
  const launched = active.find(
    (c) => c.state === 'queued' && recent.some((r) => r.id === c.id && now - r.at >= 0 && now - r.at < MASTER_LAUNCH_MS),
  );
  if (launched) return say(`Je lance « ${launched.name} »`, launched);
  const running = active.find((c) => c.state === 'running');
  if (running) return say(`J'attends le rapport de « ${running.name} »`, running);
  // Un échec attend une décision à « À relire » : le Master le dit.
  const failed = active.find((c) => c.state === 'failed');
  if (failed) return say(`« ${failed.name} » a échoué`, failed);
  const waiting = reasons ? queueSummary(active, reasons, now) : null;
  return { text: waiting ?? 'Rien en cours', idle: true, focus: null };
}

export type BatteryTone = 'normal' | 'warning' | 'danger';
export type BatteryView = {
  /** Segments allumés sur 10 (fenêtre de 5 h), ou null sans mesure. */
  segments: number | null;
  fivePct: number | null;
  weekPct: number | null;
  tone: BatteryTone;
  /** « remise à zéro dans 2 h 14 » ou « inconnu ». */
  resetText: string;
};

export const BATTERY_SEGMENTS = 10;

/** Batterie d'un compte Claude : jauge 5 h, trait de la semaine, ton et remise à zéro. Rien n'est inventé. */
export function batteryView(readings: QuotaReading[], profileId: string, now: number = Date.now()): BatteryView {
  const find = (window: string) =>
    readings.find((x) => x.profile_id === profileId && x.tool === 'claude' && x.window === window) ?? null;
  const five = find('five_hour');
  const week = find('seven_day');
  const fiveView = five ? viewQuota(five, now) : null;
  const fivePct = claudeFiveHourPct(readings, profileId, now);
  const weekPct = week ? viewQuota(week, now).usedPct : null;
  if (fivePct === null) {
    return { segments: null, fivePct: null, weekPct, tone: 'normal', resetText: 'inconnu' };
  }
  const tone: BatteryTone = fivePct >= 100 || fiveView?.state === 'full' ? 'danger' : fivePct > 80 ? 'warning' : 'normal';
  const resetText =
    fiveView?.resetsInMs !== null && fiveView?.resetsInMs !== undefined
      ? `remise à zéro dans ${formatDuration(fiveView.resetsInMs)}`
      : 'inconnu';
  return {
    segments: Math.min(BATTERY_SEGMENTS, Math.ceil(fivePct / (100 / BATTERY_SEGMENTS))),
    fivePct,
    weekPct,
    tone,
    resetText,
  };
}

/** Les deux batteries Claude de la scène : `profileId` null = compte pas encore connu (batterie « inconnu »). */
export type BatterySlot = { profileId: string | null; label: string };

/**
 * Les comptes Claude connus (réglages d'abord, puis mesures), dans l'ordre de leur numéro, sur deux emplacements.
 * Un emplacement sans compte garde son libellé « Claude 1 » / « Claude 2 » : on n'invente aucune mesure.
 */
export function batterySlots(
  targets: readonly { id: string; label: string }[],
  readings: readonly Pick<QuotaReading, 'profile_id' | 'tool'>[],
): [BatterySlot, BatterySlot] {
  const known = new Map<string, string>();
  for (const t of targets) {
    const label = shortProfileLabel(t.label);
    if (/^Claude \d+$/.test(label)) known.set(t.id, label);
  }
  for (const r of readings) {
    if (r.tool === 'claude' && !known.has(r.profile_id)) known.set(r.profile_id, `Claude ${known.size + 1}`);
  }
  const sorted = [...known.entries()].sort((a, b) => a[1].localeCompare(b[1], 'fr', { numeric: true }));
  const slot = (n: number): BatterySlot => {
    const wanted = `Claude ${n}`;
    const own = sorted.find(([, label]) => label === wanted);
    return { profileId: own?.[0] ?? null, label: wanted };
  };
  return [slot(1), slot(2)];
}

/** Les personnages rangés par station (ordre : rang de file, sinon plus ancien d'abord). Toutes les stations sont présentes. */
export function stationGroups(characters: readonly StageCharacter[]): Record<AgentColumnId, StageCharacter[]> {
  const groups = Object.fromEntries(AGENT_COLUMNS.map((c) => [c.id, [] as StageCharacter[]])) as Record<AgentColumnId, StageCharacter[]>;
  for (const c of characters) groups[c.station].push(c);
  groups.queued.sort((a, b) => (a.rank ?? 0) - (b.rank ?? 0));
  return groups;
}

// ---------------------------------------------------------------------------
// Rapport
// ---------------------------------------------------------------------------

/** Résumé de Claude Code dans le dernier rapport (la section « Résumé de Claude Code : »), sans le diff. Vide si pas de rapport. */
export function reportSummary(lastReport: string, max = 2500): string {
  const text = (lastReport ?? '').trim();
  if (!text) return '';
  const start = /^Résumé de Claude Code :\s*\n/m.exec(text);
  let body = text;
  if (start) {
    body = text.slice(start.index + start[0].length);
    const end = /\n\s*\nFichiers modifiés \(git diff --stat\) :/.exec(body);
    if (end) body = body.slice(0, end.index);
  }
  body = body.trim();
  return body.length > max ? `${body.slice(0, max - 1).trimEnd()}…` : body;
}

// ---------------------------------------------------------------------------
// Frise chronologique
// ---------------------------------------------------------------------------

export type TimelineKind =
  | 'created'
  | 'queued'
  | 'started'
  | 'switch'
  | 'report'
  | 'verdict'
  | 'correction'
  | 'resume'
  | 'merge'
  | 'merged'
  | 'failed'
  | 'refused'
  | 'closed';

/** Ordre à égalité de date (un lancement vient avant sa bascule de compte, un rapport avant son verdict). */
const KIND_ORDER: readonly TimelineKind[] = [
  'created', 'queued', 'started', 'switch', 'report', 'verdict', 'correction', 'resume', 'merge', 'refused', 'merged', 'failed', 'closed',
];

export type TimelineEvent = {
  id: string;
  /** Date ISO. */
  at: string;
  kind: TimelineKind;
  title: string;
  detail: string | null;
  /** Prompt complet (correction demandée). */
  prompt: string | null;
  tone: ChantierTone;
};

const oneLine = (s: string, max: number) => {
  const flat = s.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
};

/** « OK », « à corriger »… : la ligne « Verdict : … » de la réponse du Master, ou null. */
export function parseVerdict(content: string): string | null {
  const m = /verdict\s*:\s*[*_`]*\s*([^\n*_`]+)/i.exec(content);
  const v = m?.[1]?.trim().replace(/[.\s]+$/, '');
  return v ? v : null;
}

const verdictTone = (v: string): ChantierTone => (/^(ok|bon|valid|approuv|good)/i.test(v) ? 'done' : 'attention');

function reasonOf(message: string): string | null {
  const m = /Raison : (.+)$/s.exec(message);
  return m ? m[1].trim() : null;
}

/** Frise d'un chantier, du plus ancien au plus récent, construite sur les champs du chantier et sur ses messages. */
export function buildTimeline(raw: Task, input: AgentInput): TimelineEvent[] {
  const task = completeTask(raw);
  const index = indexMessages(input);
  const worker = index.worker.get(task.id) ?? [];
  const master = index.master.get(task.project_id) ?? [];
  const events: TimelineEvent[] = [];
  const add = (e: Omit<TimelineEvent, 'detail' | 'prompt' | 'tone'> & Partial<Pick<TimelineEvent, 'detail' | 'prompt' | 'tone'>>) =>
    events.push({ detail: null, prompt: null, tone: 'muted', ...e });

  add({ id: 'created', at: task.created_at, kind: 'created', title: 'Chantier créé par le Master', tone: 'waiting' });

  // Passages de Claude Code : lancement, nouveaux passages, bascules de compte.
  const passes = worker.filter((m) => m.role === 'assistant');
  if (passes.length === 0 && task.queued_at && task.run_state !== 'draft') {
    add({ id: 'queued', at: task.queued_at, kind: 'queued', title: 'Mis en file : attend une place de travail', tone: 'waiting' });
  }
  let previous: string | null = null;
  passes.forEach((m, i) => {
    const who = [accountLabel(m.profile_id), modelLabel(m.model)].filter(Boolean).join(' · ') || null;
    add({
      id: `start-${m.id}`,
      at: m.created_at,
      kind: 'started',
      title: i === 0 ? 'Claude Code a démarré' : `Passage n° ${i + 1} démarré`,
      detail: who,
      tone: 'active',
    });
    if (m.notice) {
      add({ id: `switch-${m.id}`, at: m.created_at, kind: 'switch', title: 'Bascule de compte', detail: m.notice, tone: 'attention' });
    } else if (previous && m.profile_id && previous !== m.profile_id) {
      add({
        id: `switch-${m.id}`,
        at: m.created_at,
        kind: 'switch',
        title: 'Changement de compte',
        detail: `${accountLabel(previous)} → ${accountLabel(m.profile_id)}`,
        tone: 'attention',
      });
    }
    if (m.profile_id) previous = m.profile_id;
  });

  // Corrections et reprises : les messages de la session après le prompt d'origine.
  for (const m of worker.filter((x) => x.role === 'user').slice(1)) {
    if (isWorkerResumePrompt(m.content)) {
      add({
        id: `resume-${m.id}`,
        at: m.created_at,
        kind: 'resume',
        title: m.content === WORKER_PAUSE_RESUME_PROMPT ? 'Pause manuelle : le travail est gardé' : 'Reprise du travail (sans nouvelle consigne)',
        tone: 'waiting',
      });
    } else {
      add({ id: `fix-${m.id}`, at: m.created_at, kind: 'correction', title: 'Correction demandée par le Master', prompt: m.content, tone: 'attention' });
    }
  }

  // Rapports, événements automatiques et verdicts (conversation du Master).
  const mine = master.filter((m) => m.chantier_id === task.id && (m.kind === 'report' || m.kind === 'event'));
  const reports = mine.filter((m) => m.kind === 'report');
  let sawMerged = false;
  let sawFailed = false;
  for (const m of mine) {
    const parsed = parseAutoMessage(m.content);
    if (m.kind === 'report') {
      const bits = [parsed.tests, parsed.pr ? `PR n° ${parsed.pr.number}` : null, ...parsed.problems.map((p) => `Problème : ${p}`)].filter(Boolean);
      add({
        id: `report-${m.id}`,
        at: m.created_at,
        kind: 'report',
        title: parsed.attempt ? `Rapport reçu (passage n° ${parsed.attempt})` : 'Rapport reçu',
        detail: bits.length ? oneLine(bits.join(' · '), 300) : null,
        tone: 'attention',
      });
      continue;
    }
    const text = parsed.text;
    if (/^la PR est fusionnée/i.test(text)) {
      sawMerged = true;
      add({ id: `ev-${m.id}`, at: m.created_at, kind: 'merged', title: 'PR fusionnée', detail: oneLine(text, 300), tone: 'done' });
    } else if (/^le travail a échoué/i.test(text)) {
      sawFailed = true;
      add({ id: `ev-${m.id}`, at: m.created_at, kind: 'failed', title: 'Le travail a échoué', detail: oneLine(text.replace(/^le travail a échoué\.?\s*/i, ''), 300) || null, tone: 'failed' });
    } else {
      add({ id: `ev-${m.id}`, at: m.created_at, kind: 'refused', title: /abandonnée/i.test(text) ? 'Fusion abandonnée' : 'Fusion refusée', detail: oneLine(text.replace(/^(fusion refusée|la fusion est abandonnée)\.?\s*/i, ''), 300) || null, tone: 'attention' });
    }
  }

  // Verdict : la première réponse du Master qui suit un rapport (avant le rapport suivant) et contient « Verdict : … ».
  const reportTimes = reports.map((r) => r.created_at);
  reports.forEach((r, i) => {
    const end = reportTimes[i + 1] ?? '￿';
    const reply = master.find((m) => {
      if (m.role !== 'assistant' || m.created_at <= r.created_at || m.created_at >= end || !m.content) return false;
      if (parseVerdict(m.content) === null) return false;
      // Une réponse qui parle d'un autre chantier (identifiant entre crochets) sans citer celui-ci n'est pas pour lui.
      const ids = [...m.content.matchAll(/\[([0-9a-f]{8})\]/g)].map((x) => x[1]);
      return ids.length === 0 || ids.includes(shortId(task.id));
    });
    const verdict = reply ? parseVerdict(reply.content) : null;
    if (reply && verdict) {
      add({ id: `verdict-${reply.id}`, at: reply.updated_at, kind: 'verdict', title: `Verdict du Master : ${verdict}`, tone: verdictTone(verdict) });
    }
  });

  // Actions du Master sur ce chantier (écrites à la fin de sa réponse : on date avec updated_at).
  let closedByMaster = false;
  for (const m of master) {
    if (m.role !== 'assistant') continue;
    for (const [i, a] of (m.actions ?? []).entries()) {
      if (a.chantier_id !== task.id) continue;
      if (a.kind === 'fusionner') {
        if (a.status === 'done') {
          add({ id: `merge-${m.id}-${i}`, at: m.updated_at, kind: 'merge', title: 'Le Master a fusionné la PR', detail: oneLine(a.message, 300), tone: 'done' });
        } else if (a.status === 'queued') {
          add({ id: `merge-${m.id}-${i}`, at: m.updated_at, kind: 'merge', title: 'Fusion demandée : attend la fin des tests', detail: null, tone: 'active' });
        } else {
          add({ id: `merge-${m.id}-${i}`, at: m.updated_at, kind: 'refused', title: 'Fusion non faite', detail: oneLine(a.message, 300), tone: 'attention' });
        }
      } else if (a.kind === 'fermer' && a.status === 'done') {
        closedByMaster = true;
        add({ id: `close-${m.id}-${i}`, at: m.updated_at, kind: 'closed', title: 'Chantier fermé par le Master', detail: reasonOf(a.message), tone: 'muted' });
      }
    }
  }

  // États finaux que les messages n'ont pas racontés.
  if (task.run_state === 'merged' && !sawMerged) {
    add({ id: 'final-merged', at: task.updated_at, kind: 'merged', title: 'PR fusionnée', tone: 'done' });
  }
  if (task.run_state === 'failed' && !sawFailed) {
    add({ id: 'final-failed', at: task.updated_at, kind: 'failed', title: 'En échec', detail: task.attention.trim() || null, tone: 'failed' });
  }
  if ((task.run_state === 'cancelled' || task.run_state === 'closed') && !closedByMaster) {
    add({ id: 'final-closed', at: task.updated_at, kind: 'closed', title: task.run_state === 'cancelled' ? 'Chantier abandonné' : 'Chantier terminé', tone: 'muted' });
  }

  return events.sort((a, b) => (a.at ?? '').localeCompare(b.at ?? '') || KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) || a.id.localeCompare(b.id));
}

/** Prompt d'origine : le champ du chantier, ou à défaut le premier message de sa session de travail. */
export function originalPrompt(task: Pick<Task, 'id' | 'prompt'>, input: AgentInput): string {
  if (task.prompt?.trim()) return task.prompt;
  return indexMessages(input).worker.get(task.id)?.find((m) => m.role === 'user')?.content ?? '';
}
