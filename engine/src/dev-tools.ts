// Outils de vérification des chantiers sur le serveur Linux : Node 22 (avec npm) et Deno 2, installés par le moteur dans
// son dossier de données (« outils »), sans droits d'administrateur. Rien ici ne doit bloquer ni faire échouer un
// chantier : en cas de problème, on renvoie ce qui est disponible.
import { dataDir, join } from './config.ts';
import { passthroughEnv, type Resolved, resolveCommand, runTool } from './process.ts';
import { safeError } from './redact.ts';

const NODE_DIST = 'https://nodejs.org/dist';
const NODE_MAJOR = '22';
const DENO_MAJOR = '2';
/** Écrit dans chaque outil installé : présent et cohérent, on ne réinstalle pas. */
const MARKER = '.ia-master-version';
const RETRY_AFTER_MS = 60 * 60 * 1000;
const INDEX_TIMEOUT_MS = 30 * 1000;
const DOWNLOAD_TIMEOUT_MS = 5 * 60 * 1000;
const INSTALL_TIMEOUT_MS = 10 * 60 * 1000;

export type DevToolsDeps = {
  os: string;
  arch: string;
  /** Dossier des outils (calculé à l'appel : IA_MASTER_HOME peut changer). */
  root: () => string;
  resolve: (name: string) => Resolved | null;
  fetch: typeof fetch;
  /** Lance un programme et renvoie son code de sortie. */
  exec: (command: string, args: string[], env: Record<string, string>, timeoutMs: number) => Promise<number>;
  now: () => number;
  log: (line: string) => void;
};

const defaults: DevToolsDeps = {
  os: Deno.build.os,
  arch: Deno.build.arch,
  root: () => join(dataDir(), 'outils'),
  resolve: resolveCommand,
  fetch: (input, init) => fetch(input, init),
  // Environnement propre : les scripts d'installation de npm ne voient rien des secrets du moteur.
  exec: async (command, args, env, timeoutMs) => {
    const r = await runTool({ tool: { path: command, viaCmd: false }, args, env, cleanEnv: true, timeoutMs });
    return r.timedOut ? -1 : r.code;
  },
  now: () => Date.now(),
  log: (line) => console.warn(line),
};

function isFile(path: string): boolean {
  try {
    return Deno.statSync(path).isFile;
  } catch {
    return false;
  }
}

function markerMatches(dir: string, major: string): boolean {
  try {
    return Deno.readTextFileSync(join(dir, MARKER)).split('.')[0] === major;
  } catch {
    return false;
  }
}

function removeIfPresent(path: string): void {
  try {
    Deno.removeSync(path, { recursive: true });
  } catch (e) {
    if (!(e instanceof Deno.errors.NotFound)) throw e;
  }
}

/** Renvoie une fonction qui installe au besoin les outils et donne les dossiers à mettre en tête du PATH. */
export function createDevTools(overrides: Partial<DevToolsDeps> = {}): () => Promise<string[]> {
  const deps = { ...defaults, ...overrides };
  let inflight: Promise<string[]> | null = null;
  let failedAt: number | null = null;

  async function download(url: string, timeoutMs: number): Promise<ArrayBuffer> {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await deps.fetch(url, { signal: ctrl.signal });
      if (!res.ok) {
        await res.body?.cancel();
        throw new Error(`HTTP ${res.status} pour ${url}`);
      }
      return await res.arrayBuffer();
    } finally {
      clearTimeout(timer);
    }
  }

  async function run(command: string, args: string[], env: Record<string, string>, label: string): Promise<void> {
    const code = await deps.exec(command, args, env, INSTALL_TIMEOUT_MS);
    // La sortie n'est pas recopiée : elle peut contenir une adresse de proxy avec identifiants.
    if (code !== 0) throw new Error(`${label} a échoué (code ${code})`);
  }

  async function installNode(root: string, tmp: string): Promise<void> {
    const arch = deps.arch === 'aarch64' ? 'arm64' : 'x64';
    const sums = new TextDecoder().decode(await download(`${NODE_DIST}/latest-v${NODE_MAJOR}.x/SHASUMS256.txt`, INDEX_TIMEOUT_MS));
    const line = sums.match(new RegExp(`^([0-9a-f]{64})  (node-v(${NODE_MAJOR}\\.\\d+\\.\\d+)-linux-${arch}\\.tar\\.xz)$`, 'm'));
    if (!line) throw new Error(`archive Node ${NODE_MAJOR} linux-${arch} absente de SHASUMS256.txt`);
    const [, expected, file, version] = line;

    const archive = await download(`${NODE_DIST}/v${version}/${file}`, DOWNLOAD_TIMEOUT_MS);
    const digest = await crypto.subtle.digest('SHA-256', archive);
    const actual = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
    if (actual !== expected) throw new Error(`somme SHA-256 incorrecte pour ${file}`);

    const archivePath = join(tmp, file);
    const staged = join(tmp, 'node');
    await Deno.writeFile(archivePath, new Uint8Array(archive));
    Deno.mkdirSync(staged);
    const tar = deps.resolve('tar')?.path ?? 'tar';
    await run(tar, ['-xJf', archivePath, '-C', staged, '--strip-components=1'], passthroughEnv(), 'extraction de Node');
    await run(join(staged, 'bin', 'node'), ['--version'], passthroughEnv(), 'node --version');
    Deno.writeTextFileSync(join(staged, MARKER), version);
    const target = join(root, 'node');
    removeIfPresent(target);
    Deno.renameSync(staged, target);
  }

  /** Paquet npm officiel « deno » : npm vérifie lui-même l'intégrité de ce qu'il télécharge, et unzip est inutile. */
  async function installDeno(root: string, tmp: string, npm: string, nodeBin: string | null): Promise<void> {
    const base = passthroughEnv();
    const env = {
      ...base,
      // npm et le paquet deno commencent par « env node » : le Node installé ici doit être trouvable.
      PATH: [nodeBin, base.PATH].filter(Boolean).join(':'),
      npm_config_cache: join(tmp, 'cache-npm'),
      NPM_CONFIG_UPDATE_NOTIFIER: 'false',
      DENO_NO_UPDATE_CHECK: '1',
    };
    const staged = join(tmp, 'deno');
    Deno.mkdirSync(staged);
    await run(npm, ['install', '--prefix', staged, `deno@${DENO_MAJOR}`, '--no-audit', '--no-fund'], env, 'npm install deno');
    await run(join(staged, 'node_modules', '.bin', 'deno'), ['--version'], env, 'deno --version');
    Deno.writeTextFileSync(join(staged, MARKER), DENO_MAJOR);
    const target = join(root, 'deno');
    removeIfPresent(target);
    Deno.renameSync(staged, target);
  }

  async function ensure(): Promise<string[]> {
    const dirs: string[] = [];
    try {
      if (deps.os !== 'linux' || (deps.arch !== 'x86_64' && deps.arch !== 'aarch64')) return [];
      const root = deps.root();
      const nodeDir = join(root, 'node');
      const denoDir = join(root, 'deno');
      const nodeBin = join(nodeDir, 'bin');
      const denoBin = join(denoDir, 'node_modules', '.bin');

      const systemNpm = deps.resolve('node') ? deps.resolve('npm') : null;
      const nodeInstalled = markerMatches(nodeDir, NODE_MAJOR) && isFile(join(nodeBin, 'node'));
      const denoInstalled = markerMatches(denoDir, DENO_MAJOR) && isFile(join(denoBin, 'deno'));
      const needNode = !systemNpm && !nodeInstalled;
      const needDeno = !deps.resolve('deno') && !denoInstalled;
      // Ce qui est déjà là est annoncé même si une installation échoue ensuite.
      if (!systemNpm && nodeInstalled) dirs.push(nodeBin);
      if (!deps.resolve('deno') && denoInstalled) dirs.push(denoBin);

      if (!needNode && !needDeno) return dirs;
      if (failedAt !== null && deps.now() - failedAt < RETRY_AFTER_MS) return dirs;

      // Restes d'une installation interrompue (une seule installation à la fois : ils ne servent à personne).
      Deno.mkdirSync(root, { recursive: true });
      for (const entry of Deno.readDirSync(root)) {
        if (entry.name.startsWith('.tmp-')) removeIfPresent(join(root, entry.name));
      }
      const tmp = join(root, `.tmp-${crypto.randomUUID()}`);
      Deno.mkdirSync(tmp);
      try {
        if (needNode) {
          await installNode(root, tmp);
          dirs.unshift(nodeBin);
        }
        if (needDeno) {
          await installDeno(root, tmp, systemNpm?.path ?? join(nodeBin, 'npm'), systemNpm ? null : nodeBin);
          dirs.push(denoBin);
        }
        failedAt = null;
      } finally {
        removeIfPresent(tmp);
      }
    } catch (e) {
      failedAt = deps.now();
      deps.log(`Outils des chantiers (Node, Deno) : installation impossible, nouvel essai dans une heure au plus tôt. ${safeError(e)}`);
    }
    return dirs;
  }

  return () => {
    inflight ??= ensure().finally(() => (inflight = null));
    return inflight;
  };
}

export const ensureDevTools: () => Promise<string[]> = createDevTools();
