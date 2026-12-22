// Git pour les chantiers : cloner, committer, pousser la branche d'un chantier.
//
// Le jeton GitHub d'Antoine (donné le temps d'un chantier par la fonction « github », action push_token) :
//   - n'est JAMAIS écrit sur le disque : ni dans .git/config, ni dans un fichier d'identifiants. Il part seulement
//     dans l'en-tête `-c http.extraheader=Authorization: Basic …` placé AVANT la sous-commande (avec `git clone -c`,
//     à l'inverse, git le copierait dans la configuration du dépôt) ;
//   - n'est JAMAIS donné à Claude Code : git est lancé par le moteur, dans un environnement propre, et la session de
//     travail n'a ni jeton, ni accès réseau git (elle n'a pas non plus le droit de lancer `git push`) ;
//   - n'est JAMAIS journalisé : toute sortie de git passe par redactSecrets avant d'être renvoyée ou affichée.
// Seul inconvénient connu : pendant la durée d'une commande git, les arguments (donc l'en-tête) sont visibles dans la
// liste des processus de la machine par un autre utilisateur du même serveur.
import { isChantierBranch } from '@ia-master/core';

import { join } from './config.ts';
import { passthroughEnv, resolveCommand, runTool } from './process.ts';
import { maskSecrets, redactSecrets, safeError } from './redact.ts';

export type GitResult = { code: number; stdout: string; stderr: string };

export type GitOptions = {
  cwd?: string;
  /** Jeton GitHub pour cette seule commande (réseau : clone, fetch, push). */
  token?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  /**
   * Sorties sans masquage des motifs de secrets (seuls le jeton donné et sa forme en base64 restent masqués). Pour lire
   * un diff afin de DÉTECTER des secrets : le résultat doit passer par `redact` avant d'être écrit ou journalisé.
   */
  raw?: boolean;
};

/** Exécute une commande git. Les sorties sont déjà débarrassées du jeton. */
export type GitRunner = (args: string[], options?: GitOptions) => Promise<GitResult>;

export const GIT_USER = 'IA Master';
export const GIT_EMAIL = 'ia-master@users.noreply.github.com';
const NETWORK_TIMEOUT_MS = 10 * 60_000;
const LOCAL_TIMEOUT_MS = 2 * 60_000;
/** Au-delà, la sortie d'une commande est coupée (un diff énorme ne doit pas remplir la mémoire du moteur). */
const MAX_OUTPUT = 4 * 1024 * 1024;

/** En-tête d'autorisation de GitHub pour git en HTTPS : « Basic base64(x-access-token:<jeton>) ». */
export function authHeader(token: string): string {
  return `Authorization: Basic ${btoa(`x-access-token:${token}`)}`;
}

/** Arguments qui passent le jeton à UNE commande git (à placer avant la sous-commande). */
export function authArgs(token: string): string[] {
  // credential.helper vide : aucun gestionnaire d'identifiants ne peut mémoriser ce jeton.
  return ['-c', 'credential.helper=', '-c', `http.extraheader=${authHeader(token)}`];
}

/** Valeurs à masquer dans toute sortie quand un jeton a servi. */
export function secretsOf(token: string | undefined): string[] {
  return token ? [token, btoa(`x-access-token:${token}`)] : [];
}

/** Dossier « personnel » de git : vide, pour qu'aucune configuration de l'utilisateur (assistant d'identifiants…) s'applique. */
function gitHome(home: string): string {
  return join(home, 'git-home');
}

export function gitEnv(home: string): Record<string, string> {
  const dir = gitHome(home);
  return passthroughEnv({
    HOME: dir,
    USERPROFILE: dir,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_TERMINAL_PROMPT: '0',
    GCM_INTERACTIVE: 'never',
    GIT_ASKPASS: '',
    LC_ALL: 'C',
  });
}

/** Le vrai git, dans un environnement propre. `home` : dossier de données du moteur. */
export function createGit(home: string): GitRunner {
  return async (args, o = {}) => {
    const tool = resolveCommand('git');
    if (!tool) throw new Error('Git n’est pas installé sur cette machine (Ubuntu : sudo apt-get install -y git ; Windows : git-scm.com). Installe-le, puis relance le chantier.');
    Deno.mkdirSync(gitHome(home), { recursive: true });
    const secrets = secretsOf(o.token);
    const r = await runTool({
      tool,
      args: [...(o.token ? authArgs(o.token) : []), ...args],
      env: gitEnv(home),
      cleanEnv: true,
      cwd: o.cwd,
      signal: o.signal,
      timeoutMs: o.timeoutMs ?? (o.token ? NETWORK_TIMEOUT_MS : LOCAL_TIMEOUT_MS),
    });
    if (r.timedOut) throw new Error('git ne répond plus (délai dépassé).');
    const clean = o.raw ? maskSecrets : redactSecrets;
    return {
      code: r.code,
      stdout: clean(r.stdout.slice(0, MAX_OUTPUT), secrets),
      stderr: redactSecrets(r.stderr.slice(0, MAX_OUTPUT), secrets),
    };
  };
}

/** Erreur lisible (jamais le jeton) d'une commande git qui a échoué. */
export function gitError(what: string, r: GitResult): Error {
  const detail = (r.stderr || r.stdout).trim().split(/\r?\n/).slice(-3).join(' ').slice(0, 300);
  return new Error(`${what} a échoué${detail ? ` : ${detail}` : ` (code ${r.code})`}.`);
}

async function ok(git: GitRunner, what: string, args: string[], o?: GitOptions): Promise<GitResult> {
  const r = await git(args, o);
  if (r.code !== 0) throw gitError(what, r);
  return r;
}

const COMMIT_ARGS = ['-c', `user.name=${GIT_USER}`, '-c', `user.email=${GIT_EMAIL}`, '-c', 'commit.gpgsign=false'];

// ---------------------------------------------------------------------------
// Opérations
// ---------------------------------------------------------------------------

/** Clone la branche par défaut (une seule branche, historique complet) dans `dir`, puis crée la branche du chantier. */
export async function cloneForChantier(
  git: GitRunner,
  o: { remote: string; dir: string; defaultBranch: string; branch: string; token: string; parent: string },
): Promise<void> {
  if (!isChantierBranch(o.branch)) throw new Error('Nom de branche de chantier invalide.');
  await ok(
    git,
    'Le clonage du dépôt',
    ['clone', '--single-branch', '--branch', o.defaultBranch, '--no-tags', o.remote, o.dir],
    { cwd: o.parent, token: o.token },
  );
  await ok(git, 'La création de la branche', ['checkout', '-b', o.branch], { cwd: o.dir });
}

/** Met à jour `origin/<défaut>` (pour que le chantier puisse fusionner la branche par défaut en local). Échec toléré. */
export async function fetchDefault(git: GitRunner, dir: string, defaultBranch: string, token: string): Promise<boolean> {
  const r = await git(['fetch', '--no-tags', 'origin', defaultBranch], { cwd: dir, token }).catch(() => null);
  return r?.code === 0;
}

/** Commit (forme courte) de `origin/<défaut>` tel qu'il est dans le dossier, ou null s'il n'existe pas. */
export async function defaultCommit(git: GitRunner, dir: string, defaultBranch: string): Promise<string | null> {
  const r = await git(['rev-parse', '--short', '--verify', '-q', `origin/${defaultBranch}`], { cwd: dir }).catch(() => null);
  const sha = r?.code === 0 ? r.stdout.trim() : '';
  return /^[0-9a-f]{4,40}$/.test(sha) ? sha : null;
}

/** Résultat de la fusion de la branche par défaut dans la branche du chantier. */
export type MergeResult =
  | { status: 'up_to_date' }
  | { status: 'merged' }
  /** La fusion reste en cours : `files` sont les fichiers à résoudre (vide s'ils sont résolus mais pas committés). */
  | { status: 'conflict'; files: string[] }
  /** Pas de fusion : le chantier continue sur sa branche telle quelle. */
  | { status: 'skipped'; reason: string };

async function mergeInProgress(git: GitRunner, dir: string): Promise<boolean> {
  return (await git(['rev-parse', '-q', '--verify', 'MERGE_HEAD'], { cwd: dir })).code === 0;
}

async function unmergedFiles(git: GitRunner, dir: string): Promise<string[]> {
  const r = await ok(git, 'La liste des conflits', ['diff', '--name-only', '-z', '--diff-filter=U'], { cwd: dir });
  return [...new Set(r.stdout.split('\0').filter(Boolean))];
}

async function head(git: GitRunner, dir: string): Promise<string> {
  return (await ok(git, 'La lecture du dernier commit', ['rev-parse', 'HEAD'], { cwd: dir })).stdout.trim();
}

/**
 * Fusionne `origin/<défaut>` dans la branche extraite, avec l'identité du moteur. En cas de conflit, la fusion reste en
 * cours (marqueurs dans les fichiers) pour que Claude Code la résolve. Ne lève jamais d'erreur : voir « skipped ».
 */
export async function mergeDefault(git: GitRunner, dir: string, defaultBranch: string): Promise<MergeResult> {
  try {
    // Fusion laissée en cours par un passage précédent : on la garde telle quelle.
    if (await mergeInProgress(git, dir)) return { status: 'conflict', files: await unmergedFiles(git, dir) };
    const before = await head(git, dir);
    const r = await git([...COMMIT_ARGS, 'merge', '--no-edit', '--no-verify', `origin/${defaultBranch}`], { cwd: dir });
    if (r.code === 0) return { status: (await head(git, dir)) === before ? 'up_to_date' : 'merged' };
    if (await mergeInProgress(git, dir)) {
      const files = await unmergedFiles(git, dir);
      if (files.length) return { status: 'conflict', files };
      await git(['merge', '--abort'], { cwd: dir });
    }
    return { status: 'skipped', reason: gitError('La fusion de la branche par défaut', r).message };
  } catch (e) {
    return { status: 'skipped', reason: safeError(e) };
  }
}

/**
 * Dossiers de construction ou temporaires qu'un chantier peut laisser derrière lui. « dist » et ses variantes
 * (dist-analyse, dist_web…), pas « distance » ni « distribution » : ce sont de vrais dossiers de code.
 */
const JUNK_DIR = /^(dist([-_.].*)?|build|coverage|node_modules)$/;

/**
 * Indexe tout ce qui a changé, sauf les dossiers de construction ou temporaires NON SUIVIS : un dossier qui contient
 * déjà un fichier suivi (même nommé « build ») est un vrai dossier du projet, rien n'y est écarté.
 */
async function addAll(git: GitRunner, dir: string, log?: (message: string) => void): Promise<void> {
  const untracked = await ok(git, 'La liste des nouveaux fichiers', ['ls-files', '--others', '--exclude-standard', '-z'], { cwd: dir });
  const tracked = new Map<string, boolean>();
  const junk = new Map<string, number>();
  for (const file of untracked.stdout.split('\0').filter(Boolean)) {
    const parts = file.split('/');
    for (let i = 0; i < parts.length; i++) {
      // Le dernier élément est un fichier, sauf « node_modules » (qui peut être un lien vers un dossier).
      if (!JUNK_DIR.test(parts[i]) || (i === parts.length - 1 && parts[i] !== 'node_modules')) continue;
      const prefix = parts.slice(0, i + 1).join('/');
      let known = tracked.get(prefix);
      if (known === undefined) {
        const r = await ok(git, 'La liste des fichiers suivis', ['ls-files', '-z', '--', `:(top,literal)${prefix}`], { cwd: dir });
        tracked.set(prefix, (known = r.stdout.length > 0));
      }
      if (known) continue;
      junk.set(prefix, (junk.get(prefix) ?? 0) + 1);
      break;
    }
  }
  await ok(git, 'L’ajout des fichiers', ['add', '-A', '--', '.', ...[...junk.keys()].map((p) => `:(exclude,top,literal)${p}`)], { cwd: dir });
  if (junk.size) {
    const list = [...junk].map(([p, n]) => `${p} (${n} fichier${n > 1 ? 's' : ''})`);
    log?.(
      `Écartés du commit (dossiers de construction ou temporaires non suivis) : ${list.slice(0, 10).join(', ')}` +
        `${list.length > 10 ? ` et ${list.length - 10} autres` : ''}.`,
    );
  }
}

/**
 * Ce qui empêche de committer après une fusion : les fichiers encore en conflit, sinon ceux où une ligne ajoutée par
 * rapport à `origin/<défaut>` est un marqueur de conflit (<<<<<<<, ======= ou >>>>>>>). Indexe tout quand il n'y a plus
 * de conflit (comme le fait ensuite commitAll).
 */
export async function conflictLeftovers(git: GitRunner, dir: string, defaultBranch: string): Promise<string[]> {
  const unmerged = await unmergedFiles(git, dir);
  if (unmerged.length) return unmerged;
  await addAll(git, dir);
  // « diff --check » repère les marqueurs ; les erreurs d'espaces, qu'il signale aussi, sont coupées.
  const r = await git(
    ['-c', 'core.quotePath=false', '-c', 'core.whitespace=-trailing-space,-space-before-tab', 'diff','--cached', '--check', '--no-color', `origin/${defaultBranch}`],
    { cwd: dir },
  );
  // 0 : rien à signaler ; 2 : des lignes signalées ; autre : la commande elle-même a échoué.
  if (r.code !== 0 && r.code !== 2) throw gitError('La recherche des marqueurs de conflit', r);
  const files = [...r.stdout.matchAll(/^(.+):\d+: leftover conflict marker\r?$/gm)].map((m) => m[1]);
  return [...new Set(files)];
}

/**
 * Commit de tout ce qui a changé (nouveaux fichiers compris, voir addAll) ; termine aussi une fusion en cours. Renvoie
 * faux s'il n'y avait rien à committer.
 */
export async function commitAll(git: GitRunner, dir: string, message: string, log?: (message: string) => void): Promise<boolean> {
  const status = await ok(git, 'La lecture de l’état du dépôt', ['status', '--porcelain'], { cwd: dir });
  // Une fusion résolue entièrement « de notre côté » ne montre aucun changement, mais reste à committer.
  if (!status.stdout.trim() && !(await mergeInProgress(git, dir))) return false;
  await addAll(git, dir, log);
  // Seuls des fichiers écartés avaient changé : « git commit » échouerait faute de contenu.
  if ((await git(['diff', '--cached', '--quiet'], { cwd: dir })).code === 0 && !(await mergeInProgress(git, dir))) return false;
  await ok(git, 'Le commit', [...COMMIT_ARGS, 'commit', '--no-verify', '-m', message], { cwd: dir });
  return true;
}

/** Nombre de commits du chantier par rapport à la branche par défaut. */
export async function commitsAhead(git: GitRunner, dir: string, defaultBranch: string): Promise<number> {
  const r = await ok(git, 'Le décompte des commits', ['rev-list', '--count', `origin/${defaultBranch}..HEAD`], { cwd: dir });
  return Number(r.stdout.trim()) || 0;
}

export async function diffStat(git: GitRunner, dir: string, defaultBranch: string): Promise<string> {
  return (await ok(git, 'Le résumé des changements', ['diff', '--stat', `origin/${defaultBranch}...HEAD`], { cwd: dir })).stdout;
}

/**
 * Diff complet du chantier, SANS masquage : c'est ce que lit findSecrets. À passer par `redact` avant tout affichage
 * (le rapport, le journal).
 */
export async function diffText(git: GitRunner, dir: string, defaultBranch: string): Promise<string> {
  return (await ok(git, 'Le diff', ['diff', '--no-color', `origin/${defaultBranch}...HEAD`], { cwd: dir, raw: true })).stdout;
}

/**
 * Pousse la branche du chantier, jamais une autre et jamais en force. `token` : jeton donné pour cette seule commande.
 */
export async function pushBranch(git: GitRunner, dir: string, branch: string, token: string): Promise<void> {
  if (!isChantierBranch(branch)) throw new Error('Seules les branches « ia-master/… » des chantiers sont poussées.');
  await ok(git, 'L’envoi de la branche sur GitHub', ['push', '--no-verify', 'origin', `HEAD:refs/heads/${branch}`], {
    cwd: dir,
    token,
  });
}

/** Branche actuellement extraite. */
export async function currentBranch(git: GitRunner, dir: string): Promise<string> {
  return (await ok(git, 'La lecture de la branche', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: dir })).stdout.trim();
}

// ---------------------------------------------------------------------------
// Secrets : rien de secret ne part dans le dépôt
// ---------------------------------------------------------------------------

const SECRET_PATTERNS: [string, RegExp][] = [
  ['un jeton GitHub', /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,})\b/],
  ['une clé Anthropic', /\bsk-ant-[A-Za-z0-9_-]{20,}/],
  ['une clé secrète Supabase', /\bsb_secret_[A-Za-z0-9_-]{16,}/],
  ['une clé AWS', /\bAKIA[0-9A-Z]{16}\b/],
  ['une clé privée', /-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----/],
  ['une clé API OpenAI ou équivalente', /\bsk-[A-Za-z0-9]{40,}\b/],
];

/**
 * Secrets qui se trouvent dans les lignes AJOUTÉES d'un diff (« + … »). Renvoie la liste des genres trouvés, jamais les
 * valeurs. Un chantier qui en contient n'est pas poussé : Antoine n'a rien à nettoyer sur GitHub.
 */
export function findSecrets(diff: string): string[] {
  const found = new Set<string>();
  for (const line of diff.split('\n')) {
    if (!line.startsWith('+') || line.startsWith('+++')) continue;
    for (const [name, re] of SECRET_PATTERNS) if (re.test(line)) found.add(name);
  }
  return [...found];
}
