// Écran « Agents » : comment le Master pilote ses chantiers. Fonctions pures (sans réseau ni base) qui transforment les
// tâches (chantiers) et les messages (sessions de travail, conversation du Master) en capacité, cartes, colonnes,
// totaux de tokens et frise chronologique. Rien n'est inventé : une information absente reste null.
import {
  MAX_OPEN_CHANTIERS,
  MAX_PARALLEL_CHANTIERS,
  RUN_STATE_LABELS,
  chantierTone,
  finishedDate,
  isFinished,
  parseAutoMessage,
  shelfOf,
  shortId,
  type ChantierTone,
  type RunState,
} from './chantiers.ts';
import type { Chat, ChatMessage, QuotaReading, Task } from './database.ts';
import { FREE_AI_CATALOG } from './free-ai.ts';
import { WORKER_CONTINUE_PROMPT } from './master.ts';
import { claudeFiveHourPct, formatDuration, viewQuota } from './quotas.ts';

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

// ---------------------------------------------------------------------------
// Capacité
// ---------------------------------------------------------------------------

/** Les mêmes états que le moteur compte pour le plafond de 12 (master-actions.ts, ACTIVE) : un brouillon n'est pas ouvert. */
const COUNTED_OPEN: readonly RunState[] = ['queued', 'running', 'reported', 'merging', 'failed'];

export type Capacity = {
  /** Places de travail occupées (chantiers en cours). */
  running: number;
  maxParallel: number;
  /** Chantiers lancés qui attendent une place (corrections comprises). */
  queued: number;
  /** Chantiers ouverts (en file, en cours, à relire, en fusion, en échec), tous projets confondus. */
  open: number;
  /** Plus grand nombre de chantiers ouverts dans un seul projet : c'est lui que le plafond de 12 limite. */
  busiestProject: number;
  maxOpen: number;
};

export function summarizeCapacity(tasks: readonly Pick<Task, 'run_state' | 'project_id'>[]): Capacity {
  const perProject = new Map<string, number>();
  let running = 0;
  let queued = 0;
  let open = 0;
  for (const t of tasks) {
    if (t.run_state === 'running') running += 1;
    if (t.run_state === 'queued') queued += 1;
    if (COUNTED_OPEN.includes(t.run_state)) {
      open += 1;
      perProject.set(t.project_id, (perProject.get(t.project_id) ?? 0) + 1);
    }
  }
  return {
    running,
    maxParallel: MAX_PARALLEL_CHANTIERS,
    queued,
    open,
    busiestProject: Math.max(0, ...perProject.values()),
    maxOpen: MAX_OPEN_CHANTIERS,
  };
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

const byDate = (a: AgentMessage, b: AgentMessage) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id);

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
  return worker.filter((m) => m.role === 'user').slice(1).filter((m) => m.content !== WORKER_CONTINUE_PROMPT);
}

// ---------------------------------------------------------------------------
// Colonnes et cartes
// ---------------------------------------------------------------------------

export const AGENT_COLUMNS = [
  { id: 'queued', label: 'En file' },
  { id: 'running', label: 'En cours' },
  { id: 'review', label: 'À relire' },
  { id: 'correction', label: 'En correction' },
  { id: 'merged', label: 'Fusionné' },
  { id: 'closed', label: 'Fermé / échec' },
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
 * Colonne d'un chantier. Les brouillons (jamais lancés) n'ont pas de colonne : le Master ne les pilote pas encore.
 * La fusion en cours reste dans « Fusionné » (la carte garde son état « Fusion en cours »).
 * Un chantier terminé change de colonne avec le temps, puis n'en a plus (Historique) : voir shelfOf.
 */
export function columnOf(
  task: Pick<Task, 'run_state' | 'attempt'> & Partial<Pick<Task, 'finished_at' | 'updated_at'>>,
  corrections: number | null = null,
  now: number = Date.now(),
): AgentColumnId | null {
  switch (task.run_state) {
    case 'draft':
      return null;
    case 'queued':
    case 'running':
      return isCorrection(task, corrections) ? 'correction' : task.run_state;
    case 'reported':
      return 'review';
    case 'merging':
      return 'merged';
    case 'failed':
      return 'closed';
    default: {
      const shelf = shelfOf(task, now);
      return shelf === 'history' ? null : shelf;
    }
  }
}

export type AgentCard = {
  id: string;
  shortId: string;
  title: string;
  projectId: string;
  state: RunState;
  stateLabel: string;
  column: AgentColumnId;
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
  /** Tokens consommés par la session de travail, ou null si aucune mesure. */
  tokens: number | null;
  elapsedMs: number;
  /** « travaille depuis 12 min », « attend depuis 3 h 02 », « a duré 1 h 20 ». */
  elapsedText: string;
  updatedAt: string;
  /** Date de fin d'un chantier terminé, sinon null. */
  finishedAt: string | null;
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

export type BuildOptions = { now?: number; finishedPerColumn?: number };

/** Une carte par chantier lancé (les brouillons sont laissés de côté), du plus urgent au plus récent. */
export function buildCards(input: AgentInput, opts: BuildOptions = {}): AgentCard[] {
  const now = opts.now ?? Date.now();
  const index = indexMessages(input);
  const cards: AgentCard[] = [];
  for (const task of input.tasks) {
    const worker = index.worker.get(task.id) ?? [];
    const passes = worker.filter(isPass);
    const known = input.chats.some((c) => c.kind === 'worker' && c.task_id === task.id);
    const column = columnOf(task, known ? correctionPrompts(worker).length : null, now);
    if (!column) continue;
    const last = [...passes].reverse().find((m) => m.profile_id || m.model) ?? null;
    const elapsed = elapsedFor(task, passes, now);
    cards.push({
      id: task.id,
      shortId: shortId(task.id),
      title: task.title,
      projectId: task.project_id,
      state: task.run_state,
      stateLabel: RUN_STATE_LABELS[task.run_state],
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
      tokens: sumTokens(passes),
      elapsedMs: elapsed.ms,
      elapsedText: elapsed.text,
      updatedAt: task.updated_at,
      finishedAt: isFinished(task.run_state) ? finishedDate(task) : null,
    });
  }
  return cards.sort((a, b) => a.updatedAt.localeCompare(b.updatedAt) * -1 || a.id.localeCompare(b.id));
}

export type AgentBoardColumn = { id: AgentColumnId; label: string; cards: AgentCard[]; hidden: number };

/**
 * Tableau en colonnes. Les files et le travail en cours : du plus ancien au plus récent (l'ordre de la file) ; les
 * colonnes terminées : les plus récents d'abord, `finishedPerColumn` au plus (le reste est compté dans `hidden`).
 */
export function buildBoard(cards: readonly AgentCard[], finishedPerColumn = 12): AgentBoardColumn[] {
  return AGENT_COLUMNS.map(({ id, label }) => {
    const own = cards.filter((c) => c.column === id);
    const done = id === 'merged' || id === 'closed';
    const date = (c: AgentCard) => c.finishedAt ?? c.updatedAt;
    const sorted = [...own].sort((a, b) => (done ? date(b).localeCompare(date(a)) : a.updatedAt.localeCompare(b.updatedAt)));
    // Une fusion en cours, ou un échec qui attend une décision, se voit toujours parmi les chantiers terminés.
    const shown = done ? sorted.filter((c, i) => i < finishedPerColumn || c.state === 'merging' || c.state === 'failed') : sorted;
    return { id, label, cards: shown, hidden: sorted.length - shown.length };
  });
}

/** Chantiers que le Master a en main (affichés sur le schéma) : lancés et pas terminés. */
export function isActiveCard(card: Pick<AgentCard, 'state'>): boolean {
  return card.state !== 'draft' && !isFinished(card.state);
}

/** Pose du personnage d'un chantier sur le schéma : travaille, attend, à relire, en correction, fusion, fini, échec. « idle » : le Master au repos (aucun chantier) ; agentPose() ne le renvoie jamais. « walk » : le personnage marche vers sa nouvelle station (le composant le choisit pendant un déplacement) ; agentPose() ne le renvoie pas non plus. */
export type AgentPoseId = 'working' | 'queued' | 'review' | 'fixing' | 'merging' | 'merged' | 'failed' | 'idle' | 'walk';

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

export type OrchestrationGroup = { projectId: string; name: string; color: string | null; nodes: AgentCard[] };

/** Un Master par projet, relié à ses chantiers actifs (les projets sans chantier actif ne sont pas dessinés). */
export function orchestrationGroups(
  cards: readonly AgentCard[],
  projects: readonly { id: string; name: string; color?: string | null }[],
): OrchestrationGroup[] {
  const groups: OrchestrationGroup[] = [];
  for (const p of projects) {
    const nodes = cards.filter((c) => c.projectId === p.id && isActiveCard(c));
    if (nodes.length === 0) continue;
    // Ceux qui travaillent d'abord, puis la file, puis ce qui attend une relecture.
    const order: Record<string, number> = { running: 0, merging: 1, queued: 2, reported: 3, failed: 4 };
    nodes.sort((a, b) => (order[a.state] ?? 9) - (order[b.state] ?? 9) || a.id.localeCompare(b.id));
    groups.push({ projectId: p.id, name: p.name, color: p.color ?? null, nodes });
  }
  return groups;
}

// ---------------------------------------------------------------------------
// Le Plateau : la scène (stations, mur des fusions, déplacements, bulle du Master, batteries)
// ---------------------------------------------------------------------------

/** Un chantier actif posé sur une des 6 stations de la ligne de production. */
export type StageCharacter = {
  id: string;
  card: AgentCard;
  station: AgentColumnId;
  /** Rang dans la file (1 = le plus ancien) pour la station « En file », sinon null. */
  rank: number | null;
  pose: AgentPoseId;
};

/** Une brique du mur : fusion (vermillon) ou fermeture / annulation (gris barré). */
export type StageBrick = { id: string; kind: 'fusion' | 'ferme'; card: AgentCard };

export type Stage = {
  characters: StageCharacter[];
  /** Les plus récentes d'abord. */
  bricks: { fusion: StageBrick[]; ferme: StageBrick[] };
  /** Briques non montrées (au-delà de la limite par type). */
  hidden: { fusion: number; ferme: number };
  /** Compte du chantier qui travaille à cet instant, ou null. */
  workingProfileId: string | null;
};

export const STAGE_WALL_LIMIT = 12;

const stageDate = (c: AgentCard) => c.finishedAt ?? c.updatedAt;

/** Pose chaque carte active sur sa station et range les chantiers terminés en briques. `capacity` : réservé à la mise en page. */
export function buildStage(cards: readonly AgentCard[], _capacity?: Capacity | null): Stage {
  const active = cards.filter(isActiveCard);
  const queue = active
    .filter((c) => c.column === 'queued')
    .sort((a, b) => a.updatedAt.localeCompare(b.updatedAt) || a.id.localeCompare(b.id));
  const characters: StageCharacter[] = active
    .map((card) => ({
      id: card.id,
      card,
      station: card.column,
      rank: card.column === 'queued' ? queue.findIndex((q) => q.id === card.id) + 1 : null,
      pose: agentPose(card),
    }))
    .sort((a, b) => a.card.updatedAt.localeCompare(b.card.updatedAt) || a.id.localeCompare(b.id));

  const bricksOf = (kind: 'fusion' | 'ferme') => {
    const own = cards
      .filter((c) => (kind === 'fusion' ? c.state === 'merged' : c.state === 'closed' || c.state === 'cancelled'))
      .sort((a, b) => stageDate(b).localeCompare(stageDate(a)) || a.id.localeCompare(b.id));
    return {
      shown: own.slice(0, STAGE_WALL_LIMIT).map((card): StageBrick => ({ id: card.id, kind, card })),
      hidden: Math.max(0, own.length - STAGE_WALL_LIMIT),
    };
  };
  const fusion = bricksOf('fusion');
  const ferme = bricksOf('ferme');
  const working = active.find((c) => c.state === 'running' && c.profileId);
  return {
    characters,
    bricks: { fusion: fusion.shown, ferme: ferme.shown },
    hidden: { fusion: fusion.hidden, ferme: ferme.hidden },
    workingProfileId: working?.profileId ?? null,
  };
}

export type StageMove = { id: string; from: AgentColumnId; to: AgentColumnId };
export type StageArrival = { id: string; station: AgentColumnId; at: number };
/** Un paquet sur un lien : vermillon Master → chantier (lancement, correction), crème chantier → Master (rapport reçu). */
export type StagePacket = {
  id: string;
  reason: 'launch' | 'fix' | 'report';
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

export type MasterLine = { text: string; idle: boolean };
export const MASTER_LAUNCH_MS = 8000;

/** La phrase de la bulle du Master, par priorité (fusion, relecture, lancement récent, attente, échec, repos). */
export function masterLine(
  cards: readonly AgentCard[],
  recent: readonly { id: string; at: number }[],
  now: number = Date.now(),
): MasterLine {
  const active = cards.filter(isActiveCard);
  const say = (text: string): MasterLine => ({ text, idle: false });
  const merging = active.find((c) => c.state === 'merging');
  if (merging) return say(merging.prNumber ? `Fusion de la PR n° ${merging.prNumber}` : 'Fusion en cours');
  const reported = active.find((c) => c.state === 'reported');
  if (reported) return say(`Je relis ${reported.shortId}`);
  const launched = active.find(
    (c) => c.state === 'queued' && recent.some((r) => r.id === c.id && now - r.at >= 0 && now - r.at < MASTER_LAUNCH_MS),
  );
  if (launched) return say(`Je lance ${launched.shortId}`);
  const running = active.find((c) => c.state === 'running');
  if (running) return say(`J'attends le rapport de ${running.shortId}`);
  const failed = active.filter((c) => c.state === 'failed');
  if (failed.length > 0 && failed.length === active.length) return say(`${failed[0].shortId} a échoué`);
  return { text: 'Rien en cours', idle: true };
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

// ---------------------------------------------------------------------------
// Rapport
// ---------------------------------------------------------------------------

/** Résumé de Claude Code dans le dernier rapport (la section « Résumé de Claude Code : »), sans le diff. Vide si pas de rapport. */
export function reportSummary(lastReport: string, max = 2500): string {
  const text = lastReport.trim();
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
export function buildTimeline(task: Task, input: AgentInput): TimelineEvent[] {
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
    if (m.content === WORKER_CONTINUE_PROMPT) {
      add({ id: `resume-${m.id}`, at: m.created_at, kind: 'resume', title: 'Reprise du travail (sans nouvelle consigne)', tone: 'waiting' });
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

  return events.sort((a, b) => a.at.localeCompare(b.at) || KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) || a.id.localeCompare(b.id));
}

/** Prompt d'origine : le champ du chantier, ou à défaut le premier message de sa session de travail. */
export function originalPrompt(task: Pick<Task, 'id' | 'prompt'>, input: AgentInput): string {
  if (task.prompt.trim()) return task.prompt;
  return indexMessages(input).worker.get(task.id)?.find((m) => m.role === 'user')?.content ?? '';
}
