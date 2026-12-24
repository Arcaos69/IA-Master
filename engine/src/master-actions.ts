// Exécution des blocs d'action du Master (```chantier, ```corriger, ```fusionner, ```fermer, ```note, ```question, ```reagir).
//
// Le Master ÉCRIT ses actions, le moteur les EXÉCUTE une fois la réponse terminée, après les avoir analysées strictement
// (packages/core/src/master-blocks.ts). Chaque bloc a un résultat (fait, en file, refusé et pourquoi) écrit dans
// chat_messages.actions : l'app l'affiche comme une petite carte. Un refus ou une erreur est aussi renvoyé au Master
// (message automatique) pour qu'il corrige, avec un garde-fou contre les boucles.
import {
  type ActionResult,
  type BlockKind,
  chantierBranch,
  findChantier,
  isFinished,
  type MasterBlock,
  noteText,
  parseMasterBlocks,
  parseRepoUrl,
  PREVIOUS_CHANTIER,
  renfortIgnoredReason,
  RUN_STATE_LABELS,
  type RunState,
  savedChoice,
  shortId,
  type Task,
} from '@ia-master/core';

import type { ChantierStore } from './chantier-store.ts';
import type { ChantierManager } from './chantiers.ts';
import type { GithubCall } from './depot.ts';
import { safeError } from './redact.ts';

export type ActionDeps = {
  store: ChantierStore;
  manager: ChantierManager;
  github: GithubCall;
  engineId: string;
  log: (message: string) => void;
  now?: () => Date;
  newId?: () => string;
};

/** Chantiers ouverts : ceux qui travaillent, attendent ou ont besoin d'une décision (pas les anciennes parties). */
const ACTIVE: readonly RunState[] = ['queued', 'running', 'reported', 'merging', 'failed'];
/** Après autant de réponses de suite dont des actions échouent, le moteur n'en renvoie plus tout seul au Master. */
const MAX_FAILING_TURNS = 3;

const label = (t: Pick<Task, 'title' | 'id'>) => `« ${t.title} » [${shortId(t.id)}]`;
const refused = (kind: BlockKind, message: string, chantier_id?: string): ActionResult => ({ kind, status: 'refused', message, chantier_id });

function oneLine(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
}

// ---------------------------------------------------------------------------
// Un bloc
// ---------------------------------------------------------------------------

async function resolve(
  deps: ActionDeps,
  kind: BlockKind,
  projectId: string,
  ref: string,
): Promise<{ task: Task } | { result: ActionResult }> {
  const found = findChantier(ref, await deps.store.projectTasks(projectId));
  if (found === 'ambigu') return { result: refused(kind, `Plusieurs chantiers commencent par « ${ref} » : donne plus de caractères de l’identifiant.`) };
  if (!found) return { result: refused(kind, `Aucun chantier ne correspond à « ${ref} ». Relis l’état des chantiers (identifiants entre crochets).`) };
  return { task: found };
}

/** Suite d'une réponse : le dernier chantier créé (pour « apres »: « precedent »). */
type Run = { lastCreated: string | null; reacted?: boolean };

/** Le chantier visé par « apres » : refus clairs si introuvable, ambigu, d'un autre projet ou déjà abandonné. */
function resolveAfter(apres: string, tasks: readonly Task[], run: Run): { task: Task } | { message: string } {
  let found: Task | null | 'ambigu';
  if (apres === PREVIOUS_CHANTIER) {
    if (!run.lastCreated) return { message: '« apres »: « precedent » demande un chantier créé juste avant dans la même réponse, et il n’y en a pas : donne l’identifiant du chantier à attendre.' };
    found = tasks.find((t) => t.id === run.lastCreated) ?? null;
  } else {
    found = findChantier(apres, tasks);
  }
  if (found === 'ambigu') return { message: `Plusieurs chantiers commencent par « ${apres} » : donne plus de caractères de l’identifiant dans « apres ».` };
  if (!found) {
    return { message: `« apres » : aucun chantier de ce projet ne correspond à « ${apres} » (introuvable, ou il appartient à un autre projet : un chantier ne peut attendre que dans son projet). Relis l’état des chantiers.` };
  }
  if (found.run_state === 'cancelled') {
    return { message: `« apres » : le chantier ${label(found)} a été abandonné, il ne sera jamais fusionné : choisis un autre chantier à attendre, ou crée celui-ci sans « apres ».` };
  }
  return { task: found };
}

async function createChantier(deps: ActionDeps, projectId: string, block: Extract<MasterBlock, { kind: 'chantier' }>, run: Run): Promise<ActionResult> {
  const project = await deps.store.project(projectId);
  if (!project || !parseRepoUrl(project.repo_url)) {
    return refused('chantier', 'Ce projet n’a pas de dépôt GitHub : Antoine doit d’abord le choisir dans le panneau GitHub du projet.');
  }
  const tasks = await deps.store.projectTasks(projectId);
  let after: Task | null = null;
  if (block.apres) {
    const r = resolveAfter(block.apres, tasks, run);
    if ('message' in r) return refused('chantier', r.message);
    after = r.task;
  }
  const active = tasks.filter((t) => ACTIVE.includes(t.run_state));
  const twin = active.find((t) => t.title.trim().toLowerCase() === block.titre.trim().toLowerCase());
  if (twin) {
    return refused('chantier', `Un chantier ${label(twin)} est déjà ouvert (${RUN_STATE_LABELS[twin.run_state].toLowerCase()}) : utilise « corriger » pour le relancer, ou choisis un autre titre.`, twin.id);
  }
  const id = (deps.newId ?? crypto.randomUUID.bind(crypto))();
  const row = {
    id,
    project_id: projectId,
    title: block.titre,
    prompt: block.prompt,
    branch: chantierBranch(id, block.titre),
    queued_at: (deps.now?.() ?? new Date()).toISOString(),
    ...(after ? { depends_on: after.id } : {}),
  };
  let stored = !!block.renfort;
  let task: Task;
  try {
    task = await deps.store.createTask(stored ? { ...row, renfort: true } : row);
  } catch (e) {
    // Base sans la migration « renfort » : le chantier est créé quand même, sans le renfort.
    if (!stored || !/renfort/i.test(e instanceof Error ? e.message : String(e))) throw e;
    stored = false;
    task = await deps.store.createTask(row);
  }
  const renfort = block.renfort ? await renfortOutcome(deps, stored) : NO_RENFORT;
  run.lastCreated = task.id;
  const busy = deps.manager.runningIds().length + tasks.filter((t) => t.run_state === 'queued').length;
  deps.manager.kick();
  if (after) {
    const done = after.run_state === 'merged' || after.run_state === 'closed';
    if (!done) {
      return {
        kind: 'chantier',
        status: 'queued',
        chantier_id: task.id,
        message: `Chantier ${label(task)} créé et mis en file : il attend la fin de ${label(after)} (fusionné ou fermé) avant de démarrer.${renfort.note}`,
        ...renfort.mark,
      };
    }
  }
  const slots = await deps.manager.slots();
  const waits = busy >= slots;
  return {
    kind: 'chantier',
    status: waits ? 'queued' : 'done',
    chantier_id: task.id,
    message: (waits
      ? `Chantier ${label(task)} créé et mis en file : les ${slots} places sont prises, il démarre dès qu’une se libère.`
      : `Chantier ${label(task)} créé : Claude Code démarre.`) + renfort.note,
    ...renfort.mark,
  };
}

type RenfortOutcome = { note: string; mark: { renfort?: boolean } };

const NO_RENFORT: RenfortOutcome = { note: '', mark: {} };

/** Ce que le Master apprend de sa demande de renfort : accordé, ignoré (choix d'Antoine) ou impossible (base ancienne). */
async function renfortOutcome(deps: ActionDeps, stored: boolean): Promise<RenfortOutcome> {
  if (!stored) {
    return { note: ' Renfort Opus impossible : la base n’est pas à jour (migration « renfort » à appliquer), ce passage se fera sans.', mark: {} };
  }
  let ignored: string | null = null;
  try {
    ignored = renfortIgnoredReason(savedChoice(await deps.store.aiChoice?.(), 'worker'));
  } catch {
    // Choix illisible : le moteur tranchera au lancement.
  }
  if (ignored) return { note: ` Renfort Opus ignoré : ${ignored}, le choix d’Antoine passe devant.`, mark: {} };
  return { note: ' Renfort Opus pour ce passage.', mark: { renfort: true } };
}

/** Le chantier `taskId` attend-il (de proche en proche) le chantier `start` ? Alors lui faire attendre `taskId` ferait un cercle. */
function waitsFor(tasks: readonly Task[], start: Task, taskId: string): boolean {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  let cur: Task | undefined = start;
  for (let i = 0; cur && i < 60; i++) {
    if (cur.id === taskId) return true;
    cur = cur.depends_on ? byId.get(cur.depends_on) : undefined;
  }
  return false;
}

const CYCLE_MESSAGE = '« apres » créerait une attente en cercle entre chantiers (celui-là attend déjà, directement ou non, ce chantier) : choisis un autre chantier à attendre.';

async function correct(deps: ActionDeps, projectId: string, block: Extract<MasterBlock, { kind: 'corriger' }>, run: Run): Promise<ActionResult> {
  const r = await resolve(deps, 'corriger', projectId, block.chantier);
  if ('result' in r) return r.result;
  const task = r.task;
  // Un chantier mis en pause par Antoine (revenu en file, arrêté) accepte la correction : elle est enregistrée et partira à la reprise.
  const pausedByAntoine = task.run_state === 'queued' && !!task.paused_at;
  if (task.run_state !== 'reported' && task.run_state !== 'failed' && !pausedByAntoine) {
    return refused('corriger', `Le chantier ${label(task)} est « ${RUN_STATE_LABELS[task.run_state]} » : je ne peux le corriger que s’il a rendu son rapport ou échoué.`, task.id);
  }
  if (!task.worker_chat_id) return refused('corriger', `Le chantier ${label(task)} n’a pas de session Claude Code à reprendre.`, task.id);

  // « apres » : toutes les vérifications avant d'écrire quoi que ce soit.
  let after: Task | null = null;
  if (block.apres) {
    const tasks = await deps.store.projectTasks(projectId);
    const a = resolveAfter(block.apres, tasks, run);
    if ('message' in a) return refused('corriger', a.message, task.id);
    if (a.task.id === task.id) return refused('corriger', `« apres » : un chantier ne peut pas s’attendre lui-même (${label(task)}).`, task.id);
    if (waitsFor(tasks, a.task, task.id)) return refused('corriger', CYCLE_MESSAGE, task.id);
    after = a.task;
  }
  const ready = !after || after.run_state === 'merged' || after.run_state === 'closed';
  // Dépendance déjà fusionnée ou fermée = relance normale ; sans « apres », une ancienne dépendance est effacée.
  const dependsOn = ready ? null : after!.id;

  await deps.store.addMessage(task.worker_chat_id, { role: 'user', content: block.prompt });
  // Renfort : un passage pas encore parti (pause) garde sa demande ; sinon seule la nouvelle consigne compte.
  // Base sans la migration : la colonne est absente des lignes, on ne l'écrit pas.
  const known = task.renfort !== undefined;
  const wanted = !!block.renfort || (pausedByAntoine && !!task.renfort);
  let row: Task | null;
  try {
    row = await deps.store.moveTask(task.id, pausedByAntoine ? ['queued'] : ['reported', 'failed'], {
      run_state: 'queued',
      attention: '',
      depends_on: dependsOn,
      ...(known ? { renfort: wanted } : {}),
    });
  } catch (e) {
    // Garde de la base (code 23514) : dépendance refusée, dite en phrase simple.
    if (/cycle|d[ée]pend/i.test(e instanceof Error ? e.message : String(e))) return refused('corriger', CYCLE_MESSAGE, task.id);
    throw e;
  }
  if (!row) return refused('corriger', `Le chantier ${label(task)} a changé d’état entre-temps : relis l’état des chantiers.`, task.id);
  const renfort = wanted ? await renfortOutcome(deps, known) : NO_RENFORT;
  if (pausedByAntoine) {
    // Le chantier reste en pause : rien ne repart avant la reprise d'Antoine (c'est cette correction qui partira alors).
    return {
      kind: 'corriger',
      status: 'queued',
      chantier_id: task.id,
      message: `Correction enregistrée pour ${label(task)} : Antoine a mis ce chantier en pause, la correction partira à sa reprise (même session, même dossier).${renfort.note}`,
      ...renfort.mark,
    };
  }
  deps.manager.kick();
  return {
    kind: 'corriger',
    status: 'queued',
    chantier_id: task.id,
    message: (dependsOn
      ? `Correction envoyée à Claude Code pour ${label(task)} (même session, même dossier) : le chantier attend la fin de ${label(after!)} (fusionné ou fermé) avant de repartir.`
      : `Correction envoyée à Claude Code pour ${label(task)} (même session, même dossier) : nouveau passage en file.`) + renfort.note,
    ...renfort.mark,
  };
}

async function merge(deps: ActionDeps, projectId: string, block: Extract<MasterBlock, { kind: 'fusionner' }>): Promise<ActionResult> {
  const r = await resolve(deps, 'fusionner', projectId, block.chantier);
  if ('result' in r) return r.result;
  const task = r.task;
  if (task.run_state === 'merging') {
    return { kind: 'fusionner', status: 'queued', chantier_id: task.id, message: `La fusion de ${label(task)} est déjà en cours : elle attend la fin des tests.` };
  }
  if (task.run_state !== 'reported') {
    return refused('fusionner', `Le chantier ${label(task)} est « ${RUN_STATE_LABELS[task.run_state]} » : il n’a pas de rapport à valider, je ne fusionne pas.`, task.id);
  }
  const project = await deps.store.project(projectId);
  if (!project?.auto_merge) {
    return refused('fusionner', '« Fusion automatique » est coupée pour ce projet : Antoine doit fusionner lui-même (ou la réactiver).', task.id);
  }
  const result = await deps.manager.startMerge(task);
  switch (result.status) {
    case 'merged':
      return { kind: 'fusionner', status: 'done', chantier_id: task.id, message: `PR ${task.pr_number ? `n° ${task.pr_number} ` : ''}de ${label(task)} fusionnée. ${result.message}` };
    case 'waiting':
      return {
        kind: 'fusionner',
        status: 'queued',
        chantier_id: task.id,
        message: `${result.message} La fusion sera refaite toute seule dès que c’est prêt (une vérification par minute, 45 minutes au plus) et tu seras prévenu.`,
      };
    case 'refused':
      return refused('fusionner', result.message, task.id);
    case 'error':
      return { kind: 'fusionner', status: 'error', chantier_id: task.id, message: `Fusion impossible pour l’instant : ${result.message}` };
  }
}

async function close(deps: ActionDeps, projectId: string, block: Extract<MasterBlock, { kind: 'fermer' }>): Promise<ActionResult> {
  const r = await resolve(deps, 'fermer', projectId, block.chantier);
  if ('result' in r) return r.result;
  const task = r.task;
  const from: RunState[] = ['draft', 'queued', 'running', 'reported', 'failed'];
  if (task.run_state === 'merging') return refused('fermer', `La fusion de ${label(task)} est en cours : attends son résultat.`, task.id);
  if (isFinished(task.run_state) || !from.includes(task.run_state)) {
    return refused('fermer', `Le chantier ${label(task)} est déjà « ${RUN_STATE_LABELS[task.run_state]} ».`, task.id);
  }
  // La PR et la branche sont fermées sur GitHub ; si GitHub ne répond pas, le chantier est quand même abandonné.
  let github = '';
  if (task.branch && task.run_state !== 'draft' && task.run_state !== 'queued') {
    const closed = await deps.github({ action: 'close_pr', task_id: task.id });
    if (!closed.ok) github = ` (la PR n’a pas pu être fermée sur GitHub : ${closed.message})`;
    else if (closed.data.closed === true) github = ' La PR est fermée sur GitHub.';
  }
  const row = await deps.store.moveTask(task.id, from, { run_state: 'cancelled', attention: '' });
  if (!row) return refused('fermer', `Le chantier ${label(task)} a changé d’état entre-temps : relis l’état des chantiers.`, task.id);
  if (task.run_state === 'running') deps.manager.abort(task.id);
  else await deps.manager.cleanup(task.id);
  const why = block.raison ? ` Raison : ${oneLine(block.raison, 200)}` : '';
  return { kind: 'fermer', status: 'done', chantier_id: task.id, message: `Chantier ${label(task)} abandonné.${github}${why}` };
}

async function finishNote(deps: ActionDeps, projectId: string, block: Extract<MasterBlock, { kind: 'terminer' }>): Promise<ActionResult> {
  const prefix = block.etape.replace(/[\s[\]-]/g, '').toLowerCase();
  const notes = prefix ? await deps.store.notes(projectId) : [];
  const matches = notes.filter((n) => n.id.replace(/-/g, '').toLowerCase().startsWith(prefix));
  if (matches.length > 1) return refused('terminer', `Plusieurs prochaines étapes commencent par « ${block.etape} » : donne plus de caractères de l’identifiant.`);
  if (matches.length === 0) return refused('terminer', `Aucune prochaine étape ne correspond à « ${block.etape} ». Relis l’état des prochaines étapes (identifiants entre crochets).`);
  const note = matches[0];
  if (note.kind === 'idea') return refused('terminer', 'C’est une idée d’Antoine : tu ne peux pas la retirer.');
  await deps.store.deleteNote(projectId, note.id);
  return { kind: 'terminer', status: 'done', message: `Étape terminée : ${oneLine(noteText(note), 140)}` };
}

/** Exécute un bloc ; une exception devient une erreur lisible, jamais un plantage. */
async function execute(deps: ActionDeps, projectId: string, block: MasterBlock, run: Run): Promise<ActionResult> {
  try {
    switch (block.kind) {
      case 'chantier':
        return await createChantier(deps, projectId, block, run);
      case 'corriger':
        return await correct(deps, projectId, block, run);
      case 'fusionner':
        return await merge(deps, projectId, block);
      case 'fermer':
        return await close(deps, projectId, block);
      case 'note': {
        await deps.store.addNote(projectId, oneLine(block.texte, 120), block.texte.length > 120 ? block.texte : '');
        return { kind: 'note', status: 'done', message: `Prochaine étape ajoutée : ${oneLine(block.texte, 140)}` };
      }
      case 'terminer':
        return await finishNote(deps, projectId, block);
      case 'question':
        // Rien à exécuter : la carte et la notification demandent la décision à Antoine.
        return { kind: 'question', status: 'done', message: block.texte };
      case 'reagir':
        // Rien à écrire ailleurs : l'app pose l'emoji sur le message d'Antoine.
        if (run.reacted) return refused('reagir', 'Un seul bloc « reagir » par réponse : les suivants sont refusés.');
        run.reacted = true;
        return { kind: 'reagir', status: 'done', message: block.emoji };
    }
  } catch (e) {
    return { kind: block.kind, status: 'error', message: `Erreur technique : ${safeError(e, 200)}` };
  }
}

// ---------------------------------------------------------------------------
// Une réponse du Master
// ---------------------------------------------------------------------------

const FAILING = new Set(['refused', 'invalid', 'error']);

/** Combien de réponses du Master de suite (en comptant la dernière) ont eu des actions en échec, depuis le dernier message d'Antoine. */
async function failingStreak(store: ChantierStore, chatId: string): Promise<number> {
  let streak = 0;
  for (const m of await store.recentMessages(chatId, 12)) {
    if (m.role === 'user' && m.kind === 'text') break;
    if (m.role === 'assistant' && m.status === 'done') {
      if (m.actions.some((a) => FAILING.has(a.status))) streak++;
      else break;
    }
  }
  return streak;
}

/**
 * Exécute les blocs de la réponse `text` du Master et enregistre leurs résultats. Renvoie les résultats.
 * Les actions qui échouent sont renvoyées au Master (message automatique) sauf si cela tourne en boucle.
 */
export async function runMasterActions(
  deps: ActionDeps,
  o: { chatId: string; projectId: string; messageId: string; text: string },
): Promise<ActionResult[]> {
  const parsed = parseMasterBlocks(o.text);
  const results: ActionResult[] = [];
  const run: Run = { lastCreated: null };
  for (const p of parsed) {
    results.push(p.ok ? await execute(deps, o.projectId, p.block, run) : { kind: p.lang, status: 'invalid', message: `Bloc « ${p.lang} » refusé : ${p.error}` });
  }
  if (results.length > 0) {
    await deps.store.setActions(o.messageId, results);
    deps.log(`↳ Master : ${results.map((r) => `${r.kind} ${r.status}`).join(', ')}`);
  }

  const failing = results.filter((r) => FAILING.has(r.status));
  if (failing.length > 0) {
    if ((await failingStreak(deps.store, o.chatId)) <= MAX_FAILING_TURNS) {
      const lines = failing.map((r) => `- ${r.kind} : ${r.status === 'invalid' ? 'bloc invalide' : r.status === 'refused' ? 'refusé' : 'erreur'}. ${r.message}`);
      await deps.store.addMessage(o.chatId, {
        role: 'user',
        kind: 'event',
        content:
          '[Résultat automatique d’IA Master, ce n’est pas un message d’Antoine]\n' +
          `${failing.length} de tes actions n’ont pas été exécutées :\n${lines.join('\n')}\n` +
          'Corrige si c’est possible (bloc corrigé, autre action), sinon explique la situation à Antoine en deux phrases.',
      });
    } else {
      deps.log('↳ Master : actions en échec plusieurs fois de suite, je ne le relance plus tout seul.');
    }
  }
  // Réponse à tout message arrivé pendant qu'il répondait (rapport, résultat d'action) ; sans effet s'il n'y en a pas.
  await deps.manager.requestReply(o.projectId).catch((e) => deps.log(`↳ Réponse du Master non demandée : ${safeError(e, 160)}`));
  return results;
}
