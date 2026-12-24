// Un passage de Claude Code sur un chantier : récupérer le code, installer le kit, lancer la session de travail, puis
// committer, pousser la branche, ouvrir la PR et écrire le rapport. L'état du chantier (file, fusion…) est géré par
// chantiers.ts ; ici, tout ce qui se passe entre « Claude Code démarre » et « le rapport est prêt ».
//
// Sécurité du jeton GitHub (voir git.ts) : il est demandé à la fonction « github » au dernier moment, passé à git le temps
// d'une commande, puis oublié. La session Claude Code ne le voit jamais (environnement propre, aucun accès à git en réseau).
import {
  buildChantierReport,
  buildWorkerContext,
  CLAUDE_KIT_FILES,
  type EngineProfile,
  isChantierBranch,
  type KitFile,
  parseRepoUrl,
  pickWorkerProfile,
  type RepoRef,
  resolveAi,
  type SavedAi,
  savedChoice,
  shortId,
  steerClaudeAccount,
  type Task,
  truncateMiddle,
  WORKER_CONTINUE_PROMPT,
  WORKER_EFFORT,
  WORKER_MODEL,
  RENFORT_MODEL,
  renfortIgnoredReason,
} from '@ia-master/core';

import type { ChantierStore } from './chantier-store.ts';
import { join } from './config.ts';
import { type GithubCall, NOT_CONNECTED } from './depot.ts';
import {
  cloneForChantier,
  commitAll,
  commitsAhead,
  conflictLeftovers,
  currentBranch,
  defaultCommit,
  diffStat,
  diffText,
  fetchDefault,
  findSecrets,
  type GitRunner,
  mergeDefault,
  type MergeResult,
  pushBranch,
} from './git.ts';
import { type JobDeps, type JobStore, type MessagePatch, processJob, type ToolRunner } from './job.ts';
import { redact, safeError } from './redact.ts';

export type WorkerDeps = {
  store: ChantierStore;
  /** Accès aux messages de la session de travail (le même que celui des discussions). */
  jobStore: JobStore;
  engineId: string;
  profiles: () => EngineProfile[];
  runTool: ToolRunner;
  github: GithubCall;
  git: GitRunner;
  /** Adresse du dépôt pour git (HTTPS sans identifiants ; un dépôt local dans les tests). */
  remoteUrl: (repo: RepoRef) => string;
  chantierDir: (taskId: string) => string;
  /** Chantiers en cours par compte Claude (pour répartir la charge). */
  busyProfiles: () => Record<string, number>;
  /** Appelé dès que le compte Claude du chantier est choisi. */
  onProfile?: (taskId: string, profileId: string) => void;
  log: (message: string) => void;
  /** Horloge (ms) ; l'heure réelle par défaut, réglable dans les tests. */
  now?: () => number;
  /** Pause avant le second essai du fetch de la branche par défaut (ms ; 2000 par défaut, 0 dans les tests). */
  fetchRetryMs?: number;
  flushEveryMs?: number;
  watchEveryMs?: number;
  /** Mesures de quotas, relève avant lancement et programmation des reprises (voir JobDeps) : absents = pas de bascule anticipée. */
  quotas?: JobDeps['quotas'];
  refreshQuotas?: JobDeps['refreshQuotas'];
  switchSettings?: JobDeps['switchSettings'];
  scheduleResume?: JobDeps['scheduleResume'];
  /** Mode focus : lecture et fin (voir focus.ts). */
  focus?: JobDeps['focus'];
  endFocus?: JobDeps['endFocus'];
};

export type WorkerOutcome =
  | { kind: 'reported'; report: string; prNumber: number | null }
  | { kind: 'failed'; message: string }
  | { kind: 'cancelled' }
  /** Le compte était presque au bout : une reprise est programmée, le chantier attend. */
  | { kind: 'paused' }
  /** Aucune IA capable de modifier le code n'est prête : le chantier reste en file avec cette explication. */
  | { kind: 'blocked'; message: string }
  /** GitHub n'est plus connecté (not_connected / reconnect) : le chantier attend, sans échec ni tentative comptée. */
  | { kind: 'github_off'; message: string };

/** Texte donné au Master et posé sur le chantier tant que GitHub est déconnecté. */
export const GITHUB_OFF_MESSAGE = 'GitHub est déconnecté : reconnecte GitHub dans Réglages, le chantier repartira tout seul.';

const failed = (message: string): WorkerOutcome => ({ kind: 'failed', message });

// ---------------------------------------------------------------------------
// Kit et fichiers locaux
// ---------------------------------------------------------------------------

async function exists(path: string): Promise<boolean> {
  try {
    await Deno.stat(path);
    return true;
  } catch {
    return false;
  }
}

/** Fichiers que le moteur ou Claude Code créent dans le clone et qui n'ont rien à faire dans la PR. */
const ALWAYS_EXCLUDED = ['.claude/settings.local.json', '.ia-master-*', 'message-ia-master.md'];

/** Ajoute des chemins à .git/info/exclude (local au clone : jamais committé, jamais poussé). */
export async function excludeLocally(codeDir: string, paths: readonly string[]): Promise<void> {
  const file = join(codeDir, '.git', 'info', 'exclude');
  await Deno.mkdir(join(codeDir, '.git', 'info'), { recursive: true });
  const current = await Deno.readTextFile(file).catch(() => '');
  const known = new Set(current.split('\n').map((l) => l.trim()));
  const add = paths.filter((p) => !known.has(p));
  if (add.length) await Deno.writeTextFile(file, `${current}${current && !current.endsWith('\n') ? '\n' : ''}${add.join('\n')}\n`);
}

/**
 * Installe le kit Claude Code d'Antoine dans le clone : seulement les fichiers qui n'existent pas (ceux du projet
 * gagnent toujours), et ceux qui sont créés ici restent hors de la PR. Renvoie les fichiers créés.
 */
export async function installKit(codeDir: string, files: readonly KitFile[] = CLAUDE_KIT_FILES): Promise<string[]> {
  const created: string[] = [];
  for (const file of files) {
    const target = join(codeDir, ...file.path.split('/'));
    if (await exists(target)) continue;
    await Deno.mkdir(target.slice(0, Math.max(target.lastIndexOf('/'), target.lastIndexOf('\\'))), { recursive: true });
    await Deno.writeTextFile(target, file.content);
    created.push(file.path);
  }
  await excludeLocally(codeDir, created);
  return created;
}

// ---------------------------------------------------------------------------
// Session de travail (conversation « worker »)
// ---------------------------------------------------------------------------

/** La conversation du chantier : créée au premier lancement, avec le prompt du Master comme premier message. */
export async function ensureWorkerChat(
  deps: WorkerDeps,
  task: Task,
  project: { name: string; repo_url: string },
  model: string = WORKER_MODEL,
  ai?: string,
): Promise<string> {
  if (task.worker_chat_id) return task.worker_chat_id;
  const chatId = await deps.store.createWorkerChat({
    project_id: task.project_id,
    task_id: task.id,
    title: `Chantier · ${task.title}`.slice(0, 200),
    system_context: buildWorkerContext({ project, task, ai }),
    model,
    effort: WORKER_EFFORT,
    engine_id: deps.engineId,
  });
  await deps.store.addMessage(chatId, { role: 'user', content: task.prompt });
  await deps.store.patchTask(task.id, { worker_chat_id: chatId });
  return chatId;
}

function prBody(task: Task, summary: string): string {
  return [
    `Chantier IA Master [${shortId(task.id)}] : ${task.title}`,
    '',
    truncateMiddle(redact(summary.trim()), 6000) || '(pas de résumé)',
    '',
    '---',
    'PR ouverte automatiquement par IA Master après le travail de l’IA du chantier.',
  ].join('\n');
}

/** Ce que le moteur a fait de origin/<défaut> avant un passage qui n'est pas le premier. */
export type FetchState = { ok: true; commit: string | null } | { ok: false };

/** Nombre d'essais du fetch, et pause par défaut entre les deux (réglable : `fetchRetryMs`). */
const FETCH_RETRY_MS = 2000;

/** Consigne placée en tête du prompt : état de origin/<défaut> (mis à jour ou non par le moteur) et fusion éventuelle. */
export function mergeNote(merge: MergeResult | null, defaultBranch: string, fetch: FetchState | null = null): string {
  const origin = `origin/${defaultBranch}`;
  const noFetch = 'Ne lance pas git fetch : c’est refusé et inutile.';
  const at = fetch?.ok && fetch.commit ? ` (commit ${fetch.commit})` : '';
  const lines: string[] = [];
  if (fetch && !fetch.ok) {
    lines.push(
      `Note d’IA Master : le moteur n’a pas pu mettre à jour ${origin} : ta base date peut-être de ton passage précédent. Signale-le dans ton rapport.`,
    );
  }
  if (merge?.status === 'merged') {
    lines.push(`Note d’IA Master : ${origin} vient d’être fusionnée dans ta branche, sans conflit.`);
    if (fetch?.ok) lines.push(`${origin} a été mis à jour par le moteur${at}. ${noFetch}`);
  } else if (merge?.status === 'conflict') {
    const what = merge.files.length
      ? [`Fichiers en conflit :`, ...merge.files.map((f) => `- ${f}`)]
      : ['Aucun fichier n’est signalé en conflit : vérifie qu’il ne reste aucun marqueur.'];
    lines.push(
      `Note d’IA Master : la fusion de ${origin} dans ta branche est en cours, à terminer avant le reste.`,
      ...what,
      'Résous les conflits en gardant les deux intentions, retire tous les marqueurs, puis fais « git add » des fichiers résolus.',
      'Ne committe pas : le moteur termine la fusion.',
    );
    if (fetch?.ok) lines.push(`${origin} a été mis à jour par le moteur${at}. ${noFetch}`);
  } else if (fetch?.ok) {
    const contained = merge?.status === 'up_to_date' ? ' Ta branche le contient déjà.' : '';
    lines.push(`Note d’IA Master : ${origin} vient d’être mis à jour par le moteur${at}.${contained} ${noFetch}`);
  }
  return lines.join('\n');
}

/** Fetch de la branche par défaut avec un nouvel essai après une courte pause. Vrai si l'un des deux a réussi. */
async function fetchWithRetry(deps: WorkerDeps, code: string, defaultBranch: string, token: string): Promise<boolean> {
  if (await fetchDefault(deps.git, code, defaultBranch, token)) return true;
  await new Promise((resolve) => setTimeout(resolve, deps.fetchRetryMs ?? FETCH_RETRY_MS));
  return await fetchDefault(deps.git, code, defaultBranch, token);
}

// ---------------------------------------------------------------------------
// Un passage complet
// ---------------------------------------------------------------------------

export async function runChantier(
  deps: WorkerDeps,
  task: Task,
  signal: AbortSignal,
  opts: { afterGithubOff?: boolean } = {},
): Promise<WorkerOutcome> {
  const { store, git, github } = deps;
  const project = await store.project(task.project_id);
  const repo = project ? parseRepoUrl(project.repo_url) : null;
  if (!project || !repo) return failed('Ce projet n’a pas de dépôt GitHub : relie-le dans le projet, puis relance le chantier.');
  if (!isChantierBranch(task.branch)) return failed('Ce chantier n’a pas de branche « ia-master/… » valide.');

  const dir = deps.chantierDir(task.id);
  const code = join(dir, 'code');

  // 1. Le code : cloné au premier passage, remis à jour ensuite (le jeton ne sert que le temps de ces commandes).
  let defaultBranch = '';
  let merge: MergeResult | null = null;
  let fetchState: FetchState | null = null;
  {
    const credentials = await github({ action: 'push_token', task_id: task.id });
    if (!credentials.ok) {
      if (NOT_CONNECTED.has(credentials.code)) return { kind: 'github_off', message: GITHUB_OFF_MESSAGE };
      return failed(`GitHub : ${credentials.message}`);
    }
    const token = String(credentials.data.token ?? '');
    defaultBranch = String(credentials.data.default_branch ?? '');
    if (!token || !defaultBranch) return failed('GitHub n’a pas donné les accès nécessaires au chantier.');
    try {
      if (await exists(join(code, '.git'))) {
        // Claude Code n'a pas le droit de lancer git fetch : c'est au moteur de garder origin/<défaut> à jour.
        if (await fetchWithRetry(deps, code, defaultBranch, token)) {
          fetchState = { ok: true, commit: await defaultCommit(git, code, defaultBranch) };
        } else {
          fetchState = { ok: false };
          deps.log(`↳ origin/${defaultBranch} n’a pas pu être mis à jour (2 essais) : le passage continue sur l’ancienne version.`);
        }
        if ((await currentBranch(git, code)) !== task.branch) {
          const r = await git(['checkout', task.branch], { cwd: code });
          if (r.code !== 0) throw new Error('la branche du chantier est introuvable dans le dossier de travail');
        }
        // Reprise ou correction : la branche par défaut a pu avancer. Une PR en conflit n'aurait même pas sa CI.
        merge = await mergeDefault(git, code, defaultBranch);
        if (merge.status === 'skipped') deps.log(`↳ Branche par défaut non fusionnée : ${redact(merge.reason)}`);
      } else {
        await Deno.remove(code, { recursive: true }).catch(() => {});
        await Deno.mkdir(dir, { recursive: true });
        await cloneForChantier(git, { remote: deps.remoteUrl(repo), dir: code, defaultBranch, branch: task.branch, token, parent: dir });
      }
    } catch (e) {
      return failed(`Le code du dépôt n’a pas pu être récupéré : ${safeError(e)}`);
    }
  }
  if (signal.aborted) return { kind: 'cancelled' };

  // Reprise après une poussée finale refusée faute de GitHub : le travail de Claude Code est fini (et committé),
  // inutile de le relancer : on repart de son dernier résumé.
  const knownProject = project;
  let summary = '';
  let resumed = false;
  if (opts.afterGithubOff && task.worker_chat_id) {
    const prev = await store.lastMessage(task.worker_chat_id);
    if (prev?.role === 'assistant' && prev.status === 'done') {
      summary = redact(prev.content ?? '');
      resumed = true;
    }
  }
  /** Nom de l'IA du chantier, pour les messages (Claude Code tant que le choix n'est pas résolu). */
  let aiLabel = 'Claude Code';
  let renfortNote = '';
  if (!resumed) {
    const outcome = await claudePass();
    if (outcome) return outcome;
  }

  async function claudePass(): Promise<WorkerOutcome | null> {
  // 2. Les fichiers qui ne partent jamais dans la PR.
  try {
    await excludeLocally(code, ALWAYS_EXCLUDED);
  } catch (e) {
    deps.log(`↳ Fichiers exclus non configurés : ${safeError(e, 160)}`);
  }

  // 3. La session de travail : le prompt est le dernier message d'Antoine (ou du Master) dans la conversation du chantier.
  // L'IA des chantiers choisie par l'utilisateur (sans choix : Claude Sonnet). Seule une IA qui modifie le code est possible.
  let saved: SavedAi | null = null;
  try {
    saved = savedChoice(await store.aiChoice?.(), 'worker');
  } catch {
    // Choix illisible : réglage par défaut.
  }
  const chosen = resolveAi('worker', deps.profiles(), saved);
  if (!chosen.ok) return { kind: 'blocked', message: chosen.message };
  if (chosen.notice) deps.log(`↳ ${chosen.notice}`);
  // Le kit Claude Code d'Antoine (s'il est activé pour ce projet) ne concerne que Claude Code.
  const isClaude = chosen.profile.tool === 'claude';
  if (isClaude && knownProject.claude_kit) {
    try {
      await installKit(code);
    } catch (e) {
      deps.log(`↳ Kit non installé : ${safeError(e, 160)}`);
    }
  }
  aiLabel = isClaude ? 'Claude Code' : 'Gemini';
  const chatId = await ensureWorkerChat(deps, task, knownProject, chosen.model, isClaude ? undefined : 'Gemini (Antigravity)');
  // Renfort demandé par le Master : ce passage sur Opus (même session, --model change à la reprise). Le choix d'Antoine
  // (Gemini, modèle précis) passe devant.
  const ignored = task.renfort ? renfortIgnoredReason(saved, chosen.profile.tool) : null;
  const model = task.renfort && !ignored ? RENFORT_MODEL : chosen.model;
  const last = await store.lastMessage(chatId);
  if (!last || last.role !== 'user') await store.addMessage(chatId, { role: 'user', content: WORKER_CONTINUE_PROMPT });
  const chat = await deps.jobStore.loadChat(chatId);
  // Compte choisi par l'utilisateur s'il est prêt ; sinon le compte le moins chargé (celui de la session déjà commencée d'abord).
  const pinned = saved?.profileId && chosen.profile.id === saved.profileId ? chosen.profile : null;
  // Gemini : toujours le profil choisi, sans la bascule des comptes Claude (quotas, focus).
  let profile = !isClaude ? chosen.profile : pinned ?? pickWorkerProfile(deps.profiles(), chat.sessions, deps.busyProfiles()) ?? chosen.profile;
  // Retenu tout de suite, avant toute attente : un chantier lancé dans le même passage doit voir ce compte pris.
  if (isClaude) deps.onProfile?.(task.id, profile.id);
  if (isClaude && profile && deps.quotas) {
    // Le compte choisi est presque au bout (5 h ou semaine) et un autre est libre : on prend l'autre dès le départ.
    try {
      await deps.refreshQuotas?.(profile.id);
      profile = steerClaudeAccount(deps.profiles(), profile, await deps.quotas(), (deps.now ?? Date.now)(), deps.switchSettings?.(), (await deps.focus?.()) ?? null) ?? profile;
    } catch {
      // Sans mesure lisible, le compte choisi par la charge reste le bon.
    }
  }
  deps.onProfile?.(task.id, profile.id);
  const job = await store.addMessage(chatId, {
    role: 'assistant',
    status: 'running',
    profile_id: profile.id,
    model,
    engine_id: deps.engineId,
  });

  const seen: { status?: string; content: string; error?: string } = { content: '' };
  const watched: JobStore = {
    ...deps.jobStore,
    updateMessage: (id: string, patch: MessagePatch) => {
      if (id === job.id) {
        if (patch.status) seen.status = patch.status;
        if (patch.content !== undefined) seen.content = patch.content;
        if ('error' in patch) seen.error = patch.error ?? undefined;
      }
      return deps.jobStore.updateMessage(id, patch);
    },
  };
  const outcome = await processJob(
    job,
    {
      store: watched,
      profiles: deps.profiles,
      runTool: deps.runTool,
      workspace: () => code,
      promptPrefix: mergeNote(merge, defaultBranch, fetchState),
      flushEveryMs: deps.flushEveryMs,
      watchEveryMs: deps.watchEveryMs,
      quotas: deps.quotas,
      refreshQuotas: deps.refreshQuotas,
      switchSettings: deps.switchSettings,
      scheduleResume: deps.scheduleResume,
      focus: deps.focus,
      endFocus: deps.endFocus,
      now: deps.now,
    },
    signal,
  ).catch(async (e) => {
    // Panne hors de la réponse elle-même (base injoignable…) : sans cela le message reste « en cours » jusqu'au
    // redémarrage du moteur, et la mise à jour automatique l'attend.
    await deps.jobStore
      .updateMessage(job.id, { status: 'error', error: e instanceof Error ? e.message : String(e) })
      .catch(() => {});
    throw e;
  });
  // Compte presque au bout : rien n'est committé ni poussé, le dossier et les modifications restent tels quels pour la reprise.
  if (outcome === 'scheduled' && !signal.aborted) return { kind: 'paused' };
  if (signal.aborted || seen.status === 'cancelled') return { kind: 'cancelled' };
  if (seen.status !== 'done') return failed(`${aiLabel} s’est arrêté :${redact(seen.error ?? 'raison inconnue')}`);
  summary = redact(seen.content);
  // Passage abouti : la demande est consommée, la correction suivante revient au modèle normal. Une pause de quota ou un
  // échec sortent plus haut et la gardent.
  if (task.renfort) {
    renfortNote = ignored
      ? `Renfort Opus ignoré : ${ignored}, le choix d’Antoine passe devant.`
      : 'Renfort Opus : ce passage a été fait avec Claude Opus.';
    try {
      await store.patchTask(task.id, { renfort: false });
    } catch (e) {
      deps.log(`↳ Renfort non retiré : ${safeError(e, 160)}`);
    }
  }
  return null;
  }

  // 4. Committer, vérifier, pousser, ouvrir la PR.
  const problems: string[] = [];
  if (fetchState && !fetchState.ok) {
    problems.push(`origin/${defaultBranch} n’a pas pu être mis à jour avant ce passage : le diff peut être faux.`);
  }
  let stat = '';
  let diff = '';
  let prNumber: number | null = null;
  let prUrl = '';
  try {
    // Garde-fou : ni fusion à moitié résolue, ni marqueur de conflit ne sont committés ou poussés.
    const leftovers = await conflictLeftovers(git, code, defaultBranch);
    if (leftovers.length) {
      return failed(
        `Conflits non résolus (fichiers en conflit ou marqueurs) dans : ${leftovers.slice(0, 20).join(', ')}` +
          `${leftovers.length > 20 ? ` et ${leftovers.length - 20} autres` : ''}. Rien n’a été committé ni poussé.`,
      );
    }
    await commitAll(git, code, `${task.title}\n\nChantier IA Master ${shortId(task.id)}`, (m) => deps.log(`↳ ${redact(m)}`));
    const ahead = await commitsAhead(git, code, defaultBranch);
    if (ahead === 0) {
      problems.push(`${aiLabel} n’a rien changé dans le dépôt : aucune branche poussée, aucune PR.`);
    } else {
      stat = await diffStat(git, code, defaultBranch);
      diff = await diffText(git, code, defaultBranch);
      const secrets = findSecrets(diff);
      if (secrets.length) {
        problems.push(
          `Le diff contient ${secrets.join(', ')} : rien n’a été poussé (IA Master ne pousse jamais de secret). ` +
            `Demande à ${aiLabel} de le retirer (corriger).`,
        );
        diff = '';
      } else {
        diff = redact(diff);
        const pushed = await pushAndOpenPr(deps, task, code, summary);
        if (pushed.githubOff) return { kind: 'github_off', message: GITHUB_OFF_MESSAGE };
        problems.push(...pushed.problems);
        prNumber = pushed.number;
        prUrl = pushed.url;
      }
    }
  } catch (e) {
    return failed(`Le travail est fait mais l’envoi sur GitHub a échoué : ${safeError(e)}`);
  }

  const report = buildChantierReport({
    title: task.title,
    id: task.id,
    attempt: task.attempt,
    summary,
    diffStat: stat,
    diff,
    branch: task.branch,
    pr: prNumber && prUrl ? { number: prNumber, url: prUrl } : null,
    tests: null,
    problems,
    ...(renfortNote ? { note: renfortNote } : {}),
  });
  return { kind: 'reported', report, prNumber };
}

/** push_token (frais) → git push → action « pr ». Les échecs deviennent des « problèmes » du rapport. */
async function pushAndOpenPr(
  deps: WorkerDeps,
  task: Task,
  code: string,
  summary: string,
): Promise<{ problems: string[]; number: number | null; url: string; githubOff?: boolean }> {
  const out = { problems: [] as string[], number: null as number | null, url: '', githubOff: false };
  const credentials = await deps.github({ action: 'push_token', task_id: task.id });
  if (!credentials.ok) {
    if (NOT_CONNECTED.has(credentials.code)) {
      out.githubOff = true;
      return out;
    }
    out.problems.push(`Poussée impossible : ${credentials.message}`);
    return out;
  }
  try {
    await pushBranch(deps.git, code, task.branch, String(credentials.data.token ?? ''));
  } catch (e) {
    out.problems.push(`Poussée refusée : ${safeError(e)}`);
    return out;
  }
  const pr = await deps.github({ action: 'pr', task_id: task.id, title: task.title, body: prBody(task, summary) });
  if (!pr.ok) {
    out.problems.push(`La branche est poussée mais la PR n’a pas pu être ouverte : ${pr.message}`);
    return out;
  }
  out.number = Number(pr.data.pr_number) || null;
  out.url = String(pr.data.pr_url ?? '');
  return out;
}
