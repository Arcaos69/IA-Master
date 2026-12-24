// Les chantiers vus du moteur : la file d'attente (autant à la fois que de places), le lancement de chaque session de
// travail, les rapports envoyés au Master, la fusion (avec attente des tests) et la reprise après un redémarrage.
//
// Rien n'est mémorisé uniquement en mémoire : l'état de chaque chantier est dans la base (tasks.run_state), les passages
// se font par « compare-and-set » (store.moveTask) et la base refuse les passages interdits. Un redémarrage du serveur
// remet les chantiers en cours dans la file (même session Claude Code, même dossier) et reprend les fusions en attente.
import {
  abandonedDependencyMessage,
  buildChantierEvent,
  findStalledQueue,
  hasPendingDecision,
  STALL_MS,
  STALLED_QUEUE_PREFIX,
  stalledQueueMessage,
  type EngineProfile,
  masterAutoModelFor,
  DEFAULT_PARALLEL_CHANTIERS,
  chantierSlots,
  type MachineLoad,
  pickToStart,
  type QuotaReading,
  resolveAi,
  savedChoice,
  splitByDependency,
  steerClaudeAccount,
  type ClaudeFocus,
  type ClaudeSwitchSettings,
  type Task,
  WORKER_PAUSE_RESUME_PROMPT,
} from '@ia-master/core';

import type { ChantierStore, MasterChat, TaskSummary } from './chantier-store.ts';
import { safeError } from './redact.ts';
import { runChantier, type WorkerDeps, type WorkerOutcome } from './worker.ts';

export type ManagerDeps = Omit<WorkerDeps, 'busyProfiles' | 'onProfile'> & {
  engineKind: 'pc' | 'server';
  /** Maximum de chantiers en même temps sur ce moteur (parallelChantiers : selon la machine). */
  maxParallel?: number;
  /** Ressources libres de la machine, pour ouvrir des places au-delà de 3 (chantierSlots). Sans elle : 3 au plus. */
  machineLoad?: () => MachineLoad | null;
  /** Appelé quand le nombre de places ouvertes change. */
  onSlots?: (slots: number) => void;
  /** Délai entre deux essais de fusion quand les tests tournent encore. */
  mergeRetryMs?: number;
  /** Au bout de ce délai sans tests terminés, la fusion est abandonnée (le Master est prévenu). */
  mergeGiveUpMs?: number;
  /** Délai entre deux vérifications de GitHub pour un chantier qui l'attend (5 min par défaut). */
  githubRetryMs?: number;
  pollMs?: number;
  now?: () => number;
  /** Délai sans aucun mouvement au bout duquel une file qui attend une décision est dite bloquée (15 min par défaut). */
  stallMs?: number;
};

/** Résultat d'une demande de fusion. */
export type MergeAttempt =
  | { status: 'merged'; message: string }
  /** Tests en cours (ou calcul de GitHub) : la fusion sera refaite toute seule. */
  | { status: 'waiting'; message: string }
  | { status: 'refused'; code: string; message: string }
  | { status: 'error'; message: string };

export type ChantierManager = {
  /** Cherche tout de suite des chantiers à lancer (après un lancement ou une correction). */
  kick(): void;
  start(): void;
  stop(): Promise<void>;
  /** Remet en file les chantiers interrompus par un redémarrage, reprend les fusions en attente. */
  recover(): Promise<void>;
  /** Un passage de la file (aussi lancé toutes les `pollMs`). */
  tick(): Promise<void>;
  /** Fusion demandée par le Master pour un chantier « rapporté » : une première tentative, puis l'attente des tests. */
  startMerge(task: Task): Promise<MergeAttempt>;
  /** Arrête la session d'un chantier en cours (abandon). */
  abort(taskId: string): void;
  /** Supprime le dossier de travail d'un chantier terminé. */
  cleanup(taskId: string): Promise<void>;
  /** Poste un message automatique dans la conversation du Master puis lui demande de répondre. */
  announce(task: Pick<Task, 'id' | 'title' | 'project_id'>, text: string, kind: 'report' | 'event', wake?: boolean): Promise<void>;
  /** Demande au Master de répondre s'il reste un message sans réponse (rapport arrivé pendant qu'il répondait). */
  requestReply(projectId: string): Promise<string | null>;
  runningIds(): string[];
  /** Places ouvertes en ce moment sur ce moteur (mesure la machine). */
  openSlots(): number;
  /** Places du moteur qui fait les chantiers : celui-ci, ou le serveur en ligne quand ce PC lui laisse la main. */
  slots(): Promise<number>;
  /** Attend la fin des chantiers en cours (tests). */
  idle(): Promise<void>;
};

/**
 * Compte Claude du Master : celui de sa dernière réponse s'il est prêt, sinon un autre compte Claude prêt (jamais Gemini).
 * Avec des mesures de quotas : si ce compte est presque au bout (5 h ou semaine) et qu'un autre est libre, l'autre.
 */
export function pickMasterProfile(
  profiles: readonly EngineProfile[],
  preferred: string | null,
  readings?: QuotaReading[] | null,
  now: number = Date.now(),
  settings?: ClaudeSwitchSettings,
  focus?: ClaudeFocus | null,
): EngineProfile | null {
  const ready = profiles.filter((p) => p.tool === 'claude' && p.ready);
  const picked = ready.find((p) => p.id === preferred) ?? ready[0] ?? null;
  return steerClaudeAccount(ready, picked, readings, now, settings, focus);
}

const RETRY_MS = 60_000;
const GITHUB_RETRY_MS = 5 * 60_000;
const GIVE_UP_MS = 45 * 60_000;
const MERGED_RECENT_MS = 3 * 24 * 3_600_000;
const POLL_MS = 10_000;
const MAX_ATTEMPTS = 50;

export function createChantierManager(deps: ManagerDeps): ChantierManager {
  const { store, log } = deps;
  const now = deps.now ?? Date.now;
  const max = Math.max(1, deps.maxParallel ?? DEFAULT_PARALLEL_CHANTIERS);
  const running = new Map<string, AbortController>();
  let lastStart: number | null = null;
  let told: number | null = null;
  const profileOf = new Map<string, string>();
  const runs = new Set<Promise<void>>();
  const watches = new Map<string, { since: number; next: number }>();
  /** Fusions en train de démarrer : pas encore surveillées, mais pas abandonnées. */
  const starting = new Set<string>();
  let timers: ReturnType<typeof setInterval>[] = [];
  let kickTimer: ReturnType<typeof setTimeout> | undefined;
  let ticking = false;
  let stopped = false;

  const worker: WorkerDeps = {
    ...deps,
    busyProfiles: () => {
      const busy: Record<string, number> = {};
      for (const profile of profileOf.values()) busy[profile] = (busy[profile] ?? 0) + 1;
      return busy;
    },
    onProfile: (taskId, profileId) => void profileOf.set(taskId, profileId),
  };

  // -------------------------------------------------------------------------
  // Le Master reçoit les rapports et les événements
  // -------------------------------------------------------------------------

  /** Choix des IA de l'utilisateur ; une lecture impossible = réglage par défaut (jamais un blocage). */
  async function savedAi(role: 'master' | 'worker') {
    try {
      return savedChoice(await store.aiChoice?.(), role);
    } catch {
      return null;
    }
  }

  /**
   * Plus jamais de silence : le Master ne peut répondre à personne, la conversation le dit (une seule fois tant que rien
   * ne change : la dernière réponse en erreur identique n'est pas répétée).
   */
  async function tellMasterNoAi(master: MasterChat, message: string): Promise<void> {
    try {
      const recent = await store.recentMessages(master.id, 10);
      const lastAssistant = recent.find((m) => m.role === 'assistant');
      if (lastAssistant?.status === 'error' && lastAssistant.error === message) return;
      await store.addMessage(master.id, { role: 'assistant', status: 'error', content: '', error: message });
    } catch (e) {
      log(`↳ Message d’erreur du Master non écrit : ${safeError(e)}`);
    }
  }

  async function requestReply(projectId: string, known?: MasterChat | null): Promise<string | null> {
    const master = known ?? (await store.masterChat(projectId));
    if (!master) return null;
    // Garde : le dernier message reçu a déjà une réponse terminée du Master, rien de nouveau depuis. On compare la POSITION
    // dans la conversation (du plus récent au plus ancien), pas les dates : un message daté dans le futur resterait sinon
    // « le dernier » après chaque réponse et le Master relirait le même rapport en boucle.
    const recent = await store.recentMessages(master.id, 30);
    const lastUser = recent.findIndex((m) => m.role === 'user');
    if (lastUser > 0 && recent.slice(0, lastUser).some((m) => m.role === 'assistant' && m.status === 'done')) {
      log('↳ Le Master a déjà répondu au dernier message : pas de nouvelle réponse demandée.');
      return null;
    }
    let readings: QuotaReading[] | null = null;
    if (deps.quotas) {
      try {
        readings = await deps.quotas();
      } catch {
        // Sans mesure, le compte habituel du Master reste choisi.
      }
    }
    // L'IA choisie par l'utilisateur pour son Master (sans choix : Claude Opus, comme toujours).
    const saved = await savedAi('master');
    const profiles = deps.profiles();
    const chosen = resolveAi('master', profiles, saved);
    if (!chosen.ok) {
      log('↳ Le Master ne peut pas répondre : aucune IA prête sur ce moteur.');
      await tellMasterNoAi(master, chosen.message);
      return null;
    }
    // Claude : on garde la bascule entre comptes (compte habituel, sinon un autre prêt, sinon celui qui a le plus de marge).
    const profile =
      chosen.profile.tool === 'claude'
        ? (pickMasterProfile(profiles, saved?.tool === 'claude' ? (saved.profileId ?? master.profile_id) : master.profile_id, readings, Date.now(), deps.switchSettings?.(), (await deps.focus?.()) ?? null) ?? chosen.profile)
        : chosen.profile;
    // Réaction sans message d'Antoine : Sonnet si le choix est Claude Opus (économie de crédits), sinon la même IA.
    const replyId = await store.requestMasterReply(master.id, deps.engineId, profile.id, masterAutoModelFor(profile.tool, chosen.model));
    if (replyId && chosen.notice && store.setNotice) await store.setNotice(replyId, chosen.notice).catch(() => {});
    return replyId;
  }

  /** wake = false : simple information (PR fusionnée), écrite dans la conversation sans faire répondre le Master. */
  async function announce(task: Pick<Task, 'id' | 'title' | 'project_id'>, text: string, kind: 'report' | 'event', wake = true) {
    const master = await store.masterChat(task.project_id);
    if (!master) {
      log(`↳ Pas de conversation Master pour ce projet : ${kind === 'report' ? 'rapport' : 'événement'} non transmis.`);
      return;
    }
    await store.addMessage(master.id, {
      role: 'user',
      content: kind === 'event' ? buildChantierEvent(task, text) : text,
      kind,
      chantier_id: task.id,
    });
    if (wake) await requestReply(task.project_id, master);
  }

  // -------------------------------------------------------------------------
  // Fin d'un passage de Claude Code
  // -------------------------------------------------------------------------

  async function cleanup(taskId: string): Promise<void> {
    await Deno.remove(deps.chantierDir(taskId), { recursive: true }).catch(() => {});
  }

  /**
   * Pause manuelle d'Antoine : la session a été arrêtée, rien n'est perdu. Le chantier repart en file (il y reste tant que
   * `paused_at` est posé), le dossier et la session Claude Code sont gardés, ni rapport ni échec, et le passage ne compte
   * pas comme une tentative. Le message de reprise est posé dans la conversation du chantier : s'il reste le dernier, c'est
   * lui qui part à la reprise ; une correction du Master arrivée pendant la pause passe après lui et c'est elle qui part.
   */
  async function settlePause(task: Task, current: Task): Promise<void> {
    if (current.worker_chat_id) {
      await store.abandonRunning(current.worker_chat_id);
      await store.addMessage(current.worker_chat_id, { role: 'user', content: WORKER_PAUSE_RESUME_PROMPT, kind: 'text' });
    }
    const row = await store.moveTask(task.id, ['running'], { run_state: 'queued', attention: '', attempt: Math.max(0, current.attempt - 1) });
    if (row) log(`⏸ Chantier « ${task.title} » arrêté : travail gardé, il reprendra quand Antoine le reprendra.`);
  }

  /** Chantiers qui attendent GitHub : id → heure (ms) de la prochaine vérification (push_token au lancement). */
  const githubWait = new Map<string, number>();
  /** Ceux dont la poussée finale a été refusée : à la reprise, Claude Code n'est pas relancé. */
  const githubResume = new Set<string>();
  /** Chantiers déjà signalés au Master faute de GitHub (une seule fois tant que cela dure). */
  const githubTold = new Set<string>();

  async function finish(task: Task, outcome: WorkerOutcome): Promise<void> {
    if (outcome.kind === 'cancelled') {
      // Abandonné par Antoine ou le Master : le dossier ne sert plus. Arrêt du moteur : rien à faire, le chantier repartira.
      const current = await store.task(task.id);
      if (current?.run_state === 'cancelled') await cleanup(task.id);
      else if (!stopped && current?.run_state === 'running') await settlePause(task, current);
      return;
    }
    if (outcome.kind === 'paused') {
      // Reprise programmée : le chantier retourne dans la file mais n'en sort pas avant l'heure prévue (voir heldTaskIds).
      // La pause ne compte pas comme un passage : sinon un quota souvent plein finirait par faire échouer le chantier.
      const current = await store.task(task.id);
      if (current?.run_state !== 'running') return;
      log(`⏸ Chantier « ${task.title} » en pause : reprise programmée.`);
      await store.moveTask(task.id, ['running'], { run_state: 'queued', attention: '', attempt: Math.max(0, current.attempt - 1) });
      return;
    }
    if (outcome.kind === 'github_off') {
      // GitHub déconnecté : comme une pause, le dossier, la session et le commit restent, et le passage ne compte pas.
      // Le chantier ne réessaie qu'après GITHUB_RETRY_MS (voir tick) ; le Master est prévenu une seule fois, sans réveil.
      const current = await store.task(task.id);
      if (current?.run_state !== 'running') return;
      githubWait.set(task.id, now() + (deps.githubRetryMs ?? GITHUB_RETRY_MS));
      githubResume.add(task.id);
      await store.moveTask(task.id, ['running'], { run_state: 'queued', attention: outcome.message, attempt: Math.max(0, current.attempt - 1) });
      if (!githubTold.has(task.id)) {
        githubTold.add(task.id);
        log(`⏸ Chantier « ${task.title} » en attente : ${outcome.message}`);
        const master = await store.masterChat(task.project_id);
        const known = master
          ? (await store.recentMessages(master.id, 30)).some((m) => m.kind === 'event' && m.chantier_id === task.id && m.content.includes(outcome.message))
          : false;
        if (!known) await announce(task, outcome.message, 'event', false);
      }
      return;
    }
    githubTold.delete(task.id);
    githubResume.delete(task.id);
    if (outcome.kind === 'blocked') {
      // Plus d'IA capable de faire des chantiers (elle a disparu entre le tick et le lancement) : retour en file, expliqué.
      await store.moveTask(task.id, ['running'], { run_state: 'queued', attention: outcome.message });
      await holdQueued([{ ...task, attention: outcome.message }], outcome.message);
      return;
    }
    if (outcome.kind === 'failed') {
      log(`✗ Chantier « ${task.title} » en échec : ${outcome.message}`);
      const row = await store.moveTask(task.id, ['running'], { run_state: 'failed', attention: outcome.message.slice(0, 1000) });
      if (row) await announce(row, `le travail a échoué. ${outcome.message}`, 'event');
      return;
    }
    log(`✓ Chantier « ${task.title} » : rapport prêt.`);
    const row = await store.moveTask(task.id, ['running'], {
      run_state: 'reported',
      last_report: outcome.report.slice(0, 100_000),
      attention: '',
    });
    if (row) await announce(row, outcome.report, 'report');
  }

  function openSlots(): number {
    let load: MachineLoad | null = null;
    try {
      load = deps.machineLoad?.() ?? null;
    } catch {
      // Mesure impossible : les places de base.
    }
    const msSinceLastStart = lastStart === null ? null : now() - lastStart;
    const slots = chantierSlots({ max, running: running.size, load, msSinceLastStart });
    if (slots !== told) {
      told = slots;
      deps.onSlots?.(slots);
    }
    return slots;
  }

  function launch(task: Task): void {
    const ctrl = new AbortController();
    running.set(task.id, ctrl);
    lastStart = now();
    log(`→ Chantier « ${task.title} » lancé (tentative ${task.attempt}).`);
    const afterGithubOff = githubResume.has(task.id);
    githubWait.delete(task.id);
    const run = (async () => {
      let outcome: WorkerOutcome;
      try {
        outcome = await runChantier(worker, task, ctrl.signal, { afterGithubOff });
      } catch (e) {
        outcome = { kind: 'failed', message: `Erreur inattendue : ${safeError(e)}` };
      }
      try {
        await finish(task, outcome);
      } catch (e) {
        log(`✗ Chantier « ${task.title} » : fin de passage impossible : ${safeError(e)}`);
      }
    })().finally(() => {
      running.delete(task.id);
      profileOf.delete(task.id);
      runs.delete(run);
      if (!stopped) kick();
    });
    runs.add(run);
  }

  // -------------------------------------------------------------------------
  // La file
  // -------------------------------------------------------------------------

  /** Un chantier annulé (ou supprimé) pendant qu'il tourne : sa session est arrêtée. */
  async function stopCancelled(): Promise<void> {
    const ids = [...running.keys()];
    if (ids.length === 0) return;
    const states = await store.taskStates(ids);
    const paused = await store.pausedTaskIds(ids.filter((id) => states[id] === 'running'));
    for (const id of ids) if (states[id] !== 'running' || paused.has(id)) running.get(id)?.abort();
  }

  /** Pauses déjà vues par ce moteur (id → date de pause) : sert à prévenir le Master une fois, sans le réveiller. */
  const pauseSeen = new Map<string, string>();

  async function trackPauses(visible: readonly Pick<Task, 'id' | 'title' | 'project_id' | 'paused_at'>[]): Promise<void> {
    for (const t of visible) {
      if (t.paused_at && pauseSeen.get(t.id) !== t.paused_at) {
        pauseSeen.set(t.id, t.paused_at);
        const text = 'Antoine a mis ce chantier en pause.';
        // Après un redémarrage du moteur, l'information est peut-être déjà dans la conversation du Master.
        const master = await store.masterChat(t.project_id);
        const known = master
          ? (await store.recentMessages(master.id, 30)).some((m) => m.kind === 'event' && m.chantier_id === t.id && m.content.includes(text) && m.created_at >= t.paused_at!)
          : false;
        if (!known) await announce(t, text, 'event', false);
      } else if (!t.paused_at && pauseSeen.has(t.id)) {
        pauseSeen.delete(t.id);
        await announce(t, 'Antoine a repris ce chantier.', 'event', false);
      }
    }
  }

  /** Chantiers en attente d'une reprise programmée. Une panne de lecture ne bloque pas la file. */
  async function heldTaskIds(): Promise<Set<string>> {
    try {
      return (await store.heldTaskIds?.()) ?? new Set();
    } catch {
      return new Set();
    }
  }

  /** Chantiers déjà signalés au Master faute d'IA (une seule fois par chantier tant que rien ne change). */
  const blockedTold = new Set<string>();

  /** Écrit l'explication dans le chantier resté en file et prévient le Master, une seule fois. */
  async function holdQueued(tasks: readonly Pick<Task, 'id' | 'title' | 'project_id' | 'attention'>[], message: string): Promise<void> {
    for (const t of tasks) {
      if (t.attention !== message) await store.moveTask(t.id, ['queued'], { attention: message });
      if (blockedTold.has(t.id)) continue;
      blockedTold.add(t.id);
      log(`⏸ Chantier « ${t.title} » en file : ${message}`);
      await announce(t, message, 'event');
    }
  }

  /** Chantiers déjà signalés au Master parce que leur dépendance est abandonnée ou a échoué (une seule fois, tant que cela dure). */
  const dependencyTold = new Set<string>();

  /**
   * Écarte de la file les chantiers qui attendent un autre chantier (« après X ») : ils ne démarrent qu'une fois X fusionné
   * ou fermé, et ne bloquent pas les suivants. Si X est abandonné ou a échoué, le chantier reste en file avec l'explication
   * et le Master est prévenu une seule fois. Renvoie les chantiers qui peuvent démarrer.
   */
  async function withoutWaiting(queued: readonly TaskSummary[]): Promise<{ ready: TaskSummary[]; waiting: TaskSummary[]; deps: ReadonlyMap<string, TaskSummary | null> }> {
    const ids = [...new Set(queued.map((t) => t.depends_on).filter((id): id is string => !!id))];
    // Lecture groupée et légère : la file peut être longue, et elle est relue toutes les 10 s.
    const found = new Map((await store.taskSummaries(ids)).map((t) => [t.id, t]));
    const deps = new Map<string, TaskSummary | null>(ids.map((id) => [id, found.get(id) ?? null]));
    const { ready, waiting, abandoned } = splitByDependency(queued, deps);
    const stuck = new Set(abandoned.map((a) => a.task.id));
    for (const id of [...dependencyTold]) if (!stuck.has(id)) dependencyTold.delete(id);
    // La situation est redevenue normale : l'explication ne doit pas rester.
    for (const t of [...ready, ...waiting]) {
      if (t.attention.startsWith('Attend « ') && t.attention.endsWith('le Master doit décider.')) {
        await store.moveTask(t.id, ['queued'], { attention: '' });
      }
    }
    for (const { task, dep } of abandoned) {
      const message = abandonedDependencyMessage(dep.title);
      if (task.attention !== message) await store.moveTask(task.id, ['queued'], { attention: message });
      if (dependencyTold.has(task.id)) continue;
      dependencyTold.add(task.id);
      log(`⏸ Chantier « ${task.title} » en file : ${message}`);
      await announce(task, message, 'event');
    }
    return { ready, waiting, deps };
  }

  /** Alertes de file bloquée déjà faites : « id du chantier rapporté | updated_at ». Une seule par couple. */
  const stallAlerted = new Set<string>();
  const stallKey = (t: Pick<Task, 'id' | 'updated_at'>) => `${t.id}|${t.updated_at}`;
  const BUSY_MESSAGE = ['pending', 'running', 'cancel_requested'];

  /**
   * File bloquée : rien ne tourne ni ne fusionne, un chantier en file attend (« après ») un chantier « rapporté » que
   * personne n'a décidé depuis `stallMs`, et le Master est silencieux depuis autant de temps. Une seule alerte par
   * rapport : Antoine est prévenu (le texte est posé en « attention » du chantier rapporté, ce qui déclenche la
   * notification « À toi de jouer » existante) et le Master est réveillé une fois. Zéro appel d'IA tant que rien n'est bloqué.
   */
  async function stalledQueueTick(waiting: readonly TaskSummary[], waited: ReadonlyMap<string, TaskSummary | null>): Promise<void> {
    if (waiting.length === 0 || running.size > 0 || watches.size > 0) return;
    const stallMs = deps.stallMs ?? STALL_MS;
    const pool = [...waiting, ...[...waited.values()].filter((t): t is TaskSummary => !!t)].filter(
      (t) => !(t.run_state === 'reported' && (stallAlerted.has(stallKey(t)) || t.attention.startsWith(STALLED_QUEUE_PREFIX))),
    );
    const found = findStalledQueue(pool, now(), stallMs);
    if (!found) return;
    const { blocker, blocked, idleMs } = found;
    const project = await store.projectTasks(blocker.project_id);
    if (project.some((t) => t.run_state === 'running' || t.run_state === 'merging')) return;
    const master = await store.masterChat(blocker.project_id);
    if (!master) return;
    const last = await store.lastMessage(master.id);
    if (last && (BUSY_MESSAGE.includes(last.status) || now() - Date.parse(last.created_at) < stallMs)) return;
    // Après un redémarrage du moteur : l'alerte est déjà dans la conversation du Master.
    const told = (await store.recentMessages(master.id, 30)).some(
      (m) => m.kind === 'event' && m.chantier_id === blocker.id && m.content.includes(STALLED_QUEUE_PREFIX) && Date.parse(m.created_at) >= Date.parse(blocker.updated_at),
    );
    stallAlerted.add(stallKey(blocker));
    if (told) return;
    const text = stalledQueueMessage(blocked.title, blocker.title, idleMs);
    const row = await store.moveTask(blocker.id, ['reported'], { attention: text.slice(0, 1000) });
    if (!row) return;
    stallAlerted.add(stallKey(row));
    log(`⚠ File bloquée : « ${blocked.title} » attend « ${blocker.title} » (rapport sans décision).`);
    await announce(blocker, text, 'event', true);
  }

  /** Après une fusion : le Master n'est réveillé que s'il reste une décision à prendre dans le projet. */
  async function wakeAfterMerge(task: Pick<Task, 'id' | 'project_id'>): Promise<boolean> {
    try {
      return hasPendingDecision(await store.projectTasks(task.project_id), task.id);
    } catch (e) {
      log(`Décision en attente non vérifiée : ${safeError(e)}`);
      return false;
    }
  }

  /** Vrai si une IA capable de faire des chantiers est prête ; sinon les chantiers en file sont expliqués et on s'arrête. */
  async function workerAvailable(queued: readonly TaskSummary[]): Promise<boolean> {
    const chosen = resolveAi('worker', deps.profiles(), await savedAi('worker'));
    if (chosen.ok) {
      blockedTold.clear();
      return true;
    }
    await holdQueued(queued, chosen.message);
    return false;
  }

  async function tick(): Promise<void> {
    if (stopped || ticking) return;
    ticking = true;
    try {
      await stopCancelled();
      await mergeTick();
      await adoptMerging(deps.mergeRetryMs ?? RETRY_MS).catch((e) => log(`Fusions non vérifiées : ${safeError(e)}`));
      await announceMerged().catch((e) => log(`Fusions non annoncées : ${safeError(e)}`));
      const slots = openSlots();
      if (running.size >= slots) return;
      // Un serveur toujours allumé prend les chantiers ; un PC ne les prend que si aucun serveur n'est en ligne.
      if (deps.engineKind !== 'server' && (await store.serverOnline())) return;
      // Les chantiers dont la reprise est programmée attendent l'heure prévue (le moteur de reprises les libère).
      const held = await heldTaskIds();
      const inQueue = await store.queuedTasks();
      await trackPauses(inQueue).catch((e) => log(`Pauses non annoncées : ${safeError(e)}`));
      // Un chantier en pause (Antoine) ne démarre jamais ; il peut l'être en même temps qu'une reprise programmée : il faut les deux levées.
      const { ready: queued, waiting, deps: waited } = await withoutWaiting(inQueue.filter((t) => !held.has(t.id) && !t.paused_at && (githubWait.get(t.id) ?? 0) <= now()));
      await stalledQueueTick(waiting, waited).catch((e) => log(`File bloquée non vérifiée : ${safeError(e)}`));
      // Aucune IA capable de modifier le code : les chantiers restent en file, avec l'explication (une seule fois pour le Master).
      if (queued.length > 0 && !(await workerAvailable(queued))) return;
      // Au-delà de 3, les places s'ouvrent une par une : `slots` ne dépasse alors que d'un les chantiers en cours.
      for (const next of pickToStart(queued, running.size, slots)) {
        if (next.attempt >= MAX_ATTEMPTS) {
          await store.moveTask(next.id, ['queued'], {
            run_state: 'failed',
            attention: `Ce chantier a déjà eu ${MAX_ATTEMPTS} passages : il faut le refaire autrement.`,
          });
          continue;
        }
        const row = await store.moveTask(next.id, ['queued'], {
          run_state: 'running',
          engine_id: deps.engineId,
          attempt: next.attempt + 1,
          attention: '',
        });
        if (row) launch(row);
      }
      openSlots();
    } catch (e) {
      log(`Erreur dans la file des chantiers : ${safeError(e)}`);
    } finally {
      ticking = false;
    }
  }

  function kick(): void {
    if (stopped) return;
    clearTimeout(kickTimer);
    kickTimer = setTimeout(() => void tick(), 200);
  }

  // -------------------------------------------------------------------------
  // Fusion
  // -------------------------------------------------------------------------

  async function attemptMerge(taskId: string): Promise<MergeAttempt> {
    // Une erreur levée (réseau…) compte comme une panne ordinaire : sinon le chantier resterait « fusion ».
    let reply: Awaited<ReturnType<typeof deps.github>>;
    try {
      reply = await deps.github({ action: 'merge', task_id: taskId, by: 'master' });
    } catch (e) {
      return { status: 'error', message: safeError(e) };
    }
    if (!reply.ok) return { status: 'error', message: reply.message };
    const data = reply.data;
    const message = String(data.message ?? '');
    if (data.merged === true) return { status: 'merged', message: message || 'PR fusionnée.' };
    if (data.retry === true) return { status: 'waiting', message };
    return { status: 'refused', code: String(data.code ?? 'refused'), message: message || 'Fusion refusée.' };
  }

  async function startMerge(task: Task): Promise<MergeAttempt> {
    const claimed = await store.moveTask(task.id, ['reported'], { run_state: 'merging' });
    if (!claimed) return { status: 'refused', code: 'busy', message: 'Ce chantier n’est plus en attente de fusion.' };
    starting.add(claimed.id);
    try {
      return await finishStartMerge(claimed);
    } finally {
      starting.delete(claimed.id);
    }
  }

  async function finishStartMerge(claimed: Task): Promise<MergeAttempt> {
    const result = await attemptMerge(claimed.id);
    if (result.status === 'waiting') {
      watches.set(claimed.id, { since: now(), next: now() + (deps.mergeRetryMs ?? RETRY_MS) });
    } else if (result.status === 'merged') {
      // La fonction « github » a déjà noté la fusion ; on s'en assure (sans effet si c'est fait).
      await store.moveTask(claimed.id, ['merging', 'reported'], { run_state: 'merged', attention: '' });
      await cleanup(claimed.id);
    } else {
      // Refus ou panne : le chantier redevient « rapporté » (la fonction l'a déjà fait pour un refus).
      await store.moveTask(claimed.id, ['merging'], { run_state: 'reported' });
    }
    return result;
  }

  /** Reprend les fusions qui attendent les tests. La panne d'un chantier ne bloque pas les autres. */
  async function mergeTick(): Promise<void> {
    for (const [id, watch] of [...watches]) {
      if (now() < watch.next) continue;
      watch.next = now() + (deps.mergeRetryMs ?? RETRY_MS);
      await checkMerge(id, watch.since).catch((e) => log(`Fusion non vérifiée : ${safeError(e)}`));
    }
  }

  async function checkMerge(id: string, since: number): Promise<void> {
    const task = await store.task(id);
    if (!task || task.run_state !== 'merging') {
      watches.delete(id);
      if (task?.run_state === 'merged') await cleanup(id);
      return;
    }
    const result = await attemptMerge(id);
    // La surveillance n'est levée qu'une fois l'état écrit : si l'écriture échoue, on réessaiera.
    if (result.status === 'merged') {
      await store.moveTask(id, ['merging', 'reported'], { run_state: 'merged', attention: '' });
      watches.delete(id);
      await cleanup(id);
      await announce(task, `la PR est fusionnée (les tests sont terminés). ${result.message}`, 'event', await wakeAfterMerge(task));
    } else if (result.status === 'refused') {
      await store.moveTask(id, ['merging'], { run_state: 'reported' });
      watches.delete(id);
      await announce(task, `fusion refusée. ${result.message}`, 'event');
    } else if (now() - since > (deps.mergeGiveUpMs ?? GIVE_UP_MS)) {
      await store.moveTask(id, ['merging'], { run_state: 'reported' });
      watches.delete(id);
      await announce(
        task,
        `la fusion est abandonnée : les tests ne se sont pas terminés après ${Math.round((deps.mergeGiveUpMs ?? GIVE_UP_MS) / 60_000)} minutes. ${result.message}`,
        'event',
      );
    }
  }

  /**
   * Un chantier « fusion » que personne ne surveille (moteur ou fonction « github » interrompus en pleine fusion) est repris
   * après le même délai qu'une fusion en attente, sans attendre un redémarrage.
   */
  async function adoptMerging(delayMs: number): Promise<void> {
    for (const task of await store.myTasks(['merging'])) {
      if (!watches.has(task.id) && !starting.has(task.id)) watches.set(task.id, { since: now(), next: now() + delayMs });
    }
  }

  /** Chantiers dont la fusion a déjà été vue (annoncée ou déjà dans la conversation) : une seule vérification chacun. */
  const mergeSeen = new Set<string>();

  /**
   * Un chantier passé à « fusionné » sans passer par la boucle de fusion (Antoine a fusionné depuis l'app ou GitHub) :
   * l'événement « la PR est fusionnée » est écrit une seule fois, sans réveiller le Master.
   */
  async function announceMerged(): Promise<void> {
    // Seulement les fusions récentes : les vieux chantiers fusionnés n'ont pas besoin d'un événement tardif.
    const since = now() - MERGED_RECENT_MS;
    for (const task of await store.myTasks(['merged'], new Date(since).toISOString())) {
      if (mergeSeen.has(task.id) || Date.parse(task.updated_at) < since) continue;
      const master = await store.masterChat(task.project_id);
      if (!master) continue;
      const known = (await store.recentMessages(master.id, 100)).some(
        (m) => m.chantier_id === task.id && m.kind === 'event' && m.content.includes('fusionnée'),
      );
      mergeSeen.add(task.id);
      if (!known) await announce(task, 'la PR est fusionnée.', 'event', await wakeAfterMerge(task));
    }
  }

  // -------------------------------------------------------------------------
  // Démarrage, arrêt, reprise
  // -------------------------------------------------------------------------

  async function recover(): Promise<void> {
    for (const task of await store.myTasks(['running'])) {
      if (running.has(task.id)) continue;
      if (task.worker_chat_id) await store.abandonRunning(task.worker_chat_id);
      await store.moveTask(task.id, ['running'], { run_state: 'queued', attention: '' });
      log(`↻ Chantier « ${task.title} » remis en file après un redémarrage.`);
    }
    await adoptMerging(0);
  }

  return {
    kick,
    tick,
    recover,
    startMerge,
    cleanup,
    announce,
    requestReply: (projectId) => requestReply(projectId),
    start() {
      stopped = false;
      void recover().then(() => tick()).catch((e) => log(`Reprise des chantiers impossible : ${safeError(e)}`));
      timers = [setInterval(() => void tick(), deps.pollMs ?? POLL_MS)];
    },
    async stop() {
      stopped = true;
      timers.forEach(clearInterval);
      timers = [];
      clearTimeout(kickTimer);
      // Arrêt propre : les sessions s'interrompent, les chantiers restent « en cours » et repartiront au prochain démarrage.
      for (const ctrl of running.values()) ctrl.abort();
      let giveUp: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([Promise.allSettled([...runs]), new Promise((r) => (giveUp = setTimeout(r, 5000)))]);
      clearTimeout(giveUp);
    },
    abort: (taskId) => running.get(taskId)?.abort(),
    runningIds: () => [...running.keys()],
    openSlots,
    slots: async () => (deps.engineKind === 'server' ? openSlots() : ((await store.serverSlots()) ?? openSlots())),
    idle: async () => {
      while (runs.size > 0) await Promise.allSettled([...runs]);
    },
  };
}
