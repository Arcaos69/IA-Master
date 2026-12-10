// Navigateur des IA sur le serveur Linux : Playwright MCP + Chromium sans écran (headless shell), installés par le moteur
// dans son dossier de données (« outils/navigateur »), SANS droits d'administrateur :
// - le serveur MCP et Chromium viennent de npm et du CDN de Playwright ;
// - les bibliothèques système manquantes (et des polices) sont téléchargées avec `apt-get download` puis extraites avec
//   `dpkg-deb -x` dans le dossier du navigateur (rien n'est installé dans le système).
// Rien ici ne doit bloquer ni faire échouer une réponse : tant que le navigateur n'est pas prêt, les IA travaillent sans.
import { dataDir, join } from './config.ts';
import { ensureDevTools } from './dev-tools.ts';
import { passthroughEnv, type Resolved, resolveCommand, runTool } from './process.ts';
import { safeError } from './redact.ts';

/** Version figée : le moteur lit la sortie de `playwright install-deps --dry-run` de cette version. */
export const PLAYWRIGHT_MCP_VERSION = '0.0.86';
/** Nom du serveur MCP pour Claude Code : ses outils s'appellent mcp__navigateur__browser_navigate, etc. */
export const BROWSER_MCP_NAME = 'navigateur';
/** Polices : sans elles, les captures d'écran n'affichent que des carrés à la place du texte. */
const FONT_PACKAGES = ['fontconfig-config', 'fonts-dejavu-core', 'fonts-liberation', 'fonts-noto-color-emoji'];
const MARKER = '.ia-master-version';
const STATE_FILE = 'etat.json';
const RETRY_AFTER_MS = 60 * 60 * 1000;
const STEP_TIMEOUT_MS = 10 * 60 * 1000;
/** Le navigateur se ferme après 5 minutes sans action (mémoire) ; l'action suivante le relance. */
const IDLE_TIMEOUT_MS = 5 * 60 * 1000;
/** Taille au-delà de laquelle les plus anciennes captures enregistrées sont effacées. */
const OUTPUT_MAX_BYTES = 100 * 1024 * 1024;

export type ExecResult = { code: number; stdout: string };

export type BrowserDeps = {
  os: string;
  arch: string;
  /** Dossier des outils (calculé à l'appel : IA_MASTER_HOME peut changer). */
  root: () => string;
  resolve: (name: string) => Resolved | null;
  /** Dossiers de Node (installé par les outils des chantiers) à mettre en tête du PATH. */
  devTools: () => Promise<string[]>;
  exec: (command: string, args: string[], o: { env: Record<string, string>; cwd?: string }) => Promise<ExecResult>;
  now: () => number;
  log: (line: string) => void;
};

/** Ce que l'installation a trouvé : Node (chemin absolu), le reste relatif au dossier du navigateur. */
export type BrowserState = { version: string; node: string; executable: string; libDirs: string[] };

const defaults: BrowserDeps = {
  os: Deno.build.os,
  arch: Deno.build.arch,
  root: () => join(dataDir(), 'outils'),
  resolve: resolveCommand,
  devTools: ensureDevTools,
  // Environnement propre : les scripts d'installation ne voient rien des secrets du moteur.
  exec: async (command, args, o) => {
    const r = await runTool({ tool: { path: command, viaCmd: false }, args, env: o.env, cwd: o.cwd, cleanEnv: true, timeoutMs: STEP_TIMEOUT_MS });
    return { code: r.timedOut ? -1 : r.code, stdout: r.stdout };
  },
  now: () => Date.now(),
  log: (line) => console.warn(line),
};

/** Paquets listés sous « Missing system dependencies (N): » par `playwright install-deps --dry-run`. */
export function parseMissingPackages(output: string): string[] {
  const lines = output.split(/\r?\n/);
  const start = lines.findIndex((l) => /^Missing system dependencies/.test(l));
  if (start < 0) return [];
  const out: string[] = [];
  for (const line of lines.slice(start + 1)) {
    const m = /^\s+([a-z0-9][a-z0-9.+-]*)\s*$/.exec(line);
    if (!m) break;
    out.push(m[1]);
  }
  return out;
}

/** Paquets qu'apt installerait (`apt-get install -s`) : lignes « Inst nom ... ». */
export function parseAptSimulation(output: string): string[] {
  const out: string[] = [];
  for (const line of output.split(/\r?\n/)) {
    const m = /^Inst (\S+) /.exec(line);
    if (m) out.push(m[1]);
  }
  return out;
}

/** Fichier de configuration fontconfig : polices du système et polices extraites, cache dans le dossier du navigateur. */
export function fontsConf(dir: string): string {
  return `<?xml version="1.0"?>
<!DOCTYPE fontconfig SYSTEM "urn:fontconfig:fonts.dtd">
<fontconfig>
  <dir>/usr/share/fonts</dir>
  <dir>${join(dir, 'racine', 'usr', 'share', 'fonts')}</dir>
  <cachedir>${join(dir, 'cache-polices')}</cachedir>
  <config></config>
</fontconfig>
`;
}

/** Environnement du serveur MCP et de Chromium : bibliothèques et polices extraites. */
export function browserEnv(dir: string, state: BrowserState): Record<string, string> {
  const env: Record<string, string> = { FONTCONFIG_FILE: join(dir, 'fonts.conf'), PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD: '1' };
  if (state.libDirs.length) env.LD_LIBRARY_PATH = state.libDirs.map((d) => join(dir, d)).join(':');
  return env;
}

/** Configuration MCP donnée à Claude Code (`--mcp-config`). */
export function browserMcpConfig(dir: string, state: BrowserState): Record<string, unknown> {
  return {
    mcpServers: {
      [BROWSER_MCP_NAME]: {
        type: 'stdio',
        command: state.node,
        args: [
          join(dir, 'app', 'node_modules', '@playwright', 'mcp', 'cli.js'),
          '--headless',
          // Profil en mémoire : aucun cookie ni compte gardé d'une session à l'autre.
          '--isolated',
          // Bac à sable de Chromium indisponible sans droits d'administrateur ; il tourne déjà sous un compte limité.
          '--no-sandbox',
          '--executable-path',
          join(dir, state.executable),
          '--idle-timeout',
          String(IDLE_TIMEOUT_MS),
          // Hors du dossier de travail : rien ne doit finir dans le dépôt d'un chantier.
          '--output-dir',
          join(dir, 'sorties'),
          '--output-max-size',
          String(OUTPUT_MAX_BYTES),
        ],
        env: browserEnv(dir, state),
      },
    },
  };
}

function isFile(path: string): boolean {
  try {
    return Deno.statSync(path).isFile;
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

function readState(dir: string): BrowserState | null {
  try {
    if (Deno.readTextFileSync(join(dir, MARKER)) !== PLAYWRIGHT_MCP_VERSION) return null;
    const state = JSON.parse(Deno.readTextFileSync(join(dir, STATE_FILE))) as BrowserState;
    if (!isFile(state.node) || !isFile(join(dir, state.executable))) return null;
    return state;
  } catch {
    return null;
  }
}

/** Premier fichier `name` trouvé sous `dir` (quelques niveaux), chemin relatif. */
function findFile(dir: string, name: string, depth = 4, prefix = ''): string | null {
  if (depth < 0) return null;
  let entries: Deno.DirEntry[];
  try {
    entries = [...Deno.readDirSync(join(dir, prefix))];
  } catch {
    return null;
  }
  for (const e of entries) {
    const rel = prefix ? join(prefix, e.name) : e.name;
    if (e.isFile && e.name === name) return rel;
  }
  for (const e of entries) {
    if (!e.isDirectory) continue;
    const found = findFile(dir, name, depth - 1, prefix ? join(prefix, e.name) : e.name);
    if (found) return found;
  }
  return null;
}

/** Dossiers (relatifs) qui contiennent des bibliothèques partagées, sous `racine/`. */
function libraryDirs(dir: string): string[] {
  const out: string[] = [];
  const walk = (rel: string) => {
    let hasLib = false;
    for (const e of Deno.readDirSync(join(dir, rel))) {
      if (e.isDirectory) walk(join(rel, e.name));
      else if (/\.so(\.\d+)*$/.test(e.name)) hasLib = true;
    }
    if (hasLib) out.push(rel);
  };
  try {
    walk('racine');
  } catch {
    // rien d'extrait
  }
  // Les dossiers standards d'abord (ordre stable, les sous-dossiers de modules ensuite).
  return out.sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b));
}

export type Browser = {
  /** Active le navigateur (moteur serveur seulement : jamais sur le PC d'Antoine ni dans les tests). */
  enable: () => void;
  /** Fichier de configuration MCP si le navigateur est prêt ; sinon null (et l'installation démarre en arrière-plan). */
  mcpConfigFile: () => string | null;
  /** Installe au besoin et renvoie le fichier de configuration MCP (null si impossible). */
  ensure: () => Promise<string | null>;
};

export function createBrowser(overrides: Partial<BrowserDeps> = {}, enabled = false): Browser {
  const deps = { ...defaults, ...overrides };
  let inflight: Promise<string | null> | null = null;
  let failedAt: number | null = null;

  const dirOf = () => join(deps.root(), 'navigateur');

  function supported(): boolean {
    return enabled && deps.os === 'linux' && (deps.arch === 'x86_64' || deps.arch === 'aarch64') && !!deps.resolve('apt-get') && !!deps.resolve('dpkg-deb');
  }

  function writeConfig(dir: string, state: BrowserState): string {
    const file = join(dir, 'mcp.json');
    const content = JSON.stringify(browserMcpConfig(dir, state), null, 2);
    let current: string | null = null;
    try {
      current = Deno.readTextFileSync(file);
    } catch {
      // pas encore écrit
    }
    if (current !== content) Deno.writeTextFileSync(file, content);
    return file;
  }

  async function run(command: string, args: string[], env: Record<string, string>, label: string, cwd?: string): Promise<string> {
    const r = await deps.exec(command, args, { env, cwd });
    // La sortie n'est pas recopiée : elle peut contenir une adresse de proxy avec identifiants.
    if (r.code !== 0) throw new Error(`${label} a échoué (code ${r.code})`);
    return r.stdout;
  }

  async function install(tmp: string): Promise<BrowserState> {
    const nodeDirs = await deps.devTools();
    const nodeDir = nodeDirs.find((d) => isFile(join(d, 'node')));
    const node = nodeDir ? join(nodeDir, 'node') : deps.resolve('node')?.path;
    const npm = nodeDir && isFile(join(nodeDir, 'npm')) ? join(nodeDir, 'npm') : deps.resolve('npm')?.path;
    if (!node || !npm) throw new Error('Node introuvable');

    const base = passthroughEnv();
    const env = {
      ...base,
      PATH: [nodeDir, base.PATH].filter(Boolean).join(':'),
      npm_config_cache: join(tmp, 'cache-npm'),
      NPM_CONFIG_UPDATE_NOTIFIER: 'false',
      PLAYWRIGHT_BROWSERS_PATH: join(tmp, 'navigateurs'),
    };
    const app = join(tmp, 'app');
    Deno.mkdirSync(app);
    await run(npm, ['install', '--prefix', app, `@playwright/mcp@${PLAYWRIGHT_MCP_VERSION}`, '--no-audit', '--no-fund'], env, 'npm install @playwright/mcp');
    const playwright = join(app, 'node_modules', 'playwright', 'cli.js');
    await run(node, [playwright, 'install', 'chromium-headless-shell'], env, 'téléchargement de Chromium');

    // Bibliothèques système manquantes : `install-deps --dry-run` (simulation apt, sans droits) en donne la liste complète.
    const dry = await deps.exec(node, [playwright, 'install-deps', '--dry-run', 'chromium-headless-shell'], { env });
    const fonts = await deps.exec('apt-get', ['install', '-s', '--no-install-recommends', ...FONT_PACKAGES], { env: base });
    const packages = [...new Set([...parseMissingPackages(dry.stdout), ...parseAptSimulation(fonts.stdout)])];
    const debs = join(tmp, 'debs');
    Deno.mkdirSync(debs);
    Deno.mkdirSync(join(tmp, 'racine'));
    if (packages.length) {
      await run('apt-get', ['download', ...packages], base, 'apt-get download', debs);
      for (const e of Deno.readDirSync(debs)) {
        if (e.name.endsWith('.deb')) await run('dpkg-deb', ['-x', join(debs, e.name), join(tmp, 'racine')], base, `extraction de ${e.name}`);
      }
    }
    removeIfPresent(debs);

    const executable = findFile(join(tmp, 'navigateurs'), 'chrome-headless-shell');
    if (!executable) throw new Error('Chromium introuvable après le téléchargement');
    const state: BrowserState = { version: PLAYWRIGHT_MCP_VERSION, node, executable: join('navigateurs', executable), libDirs: libraryDirs(tmp) };

    // Vérification : Chromium démarre et lit une page avec les bibliothèques extraites.
    Deno.writeTextFileSync(join(tmp, 'fonts.conf'), fontsConf(tmp));
    const dom = await run(
      join(tmp, state.executable),
      ['--headless', '--no-sandbox', '--disable-gpu', '--dump-dom', 'data:text/html,<p>ia-master-ok</p>'],
      { ...base, ...browserEnv(tmp, state) },
      'essai de Chromium',
    );
    if (!dom.includes('ia-master-ok')) throw new Error('Chromium a démarré sans lire la page d’essai');
    Deno.writeTextFileSync(join(tmp, STATE_FILE), JSON.stringify(state));
    Deno.writeTextFileSync(join(tmp, MARKER), PLAYWRIGHT_MCP_VERSION);
    return state;
  }

  async function ensure(): Promise<string | null> {
    try {
      if (!supported()) return null;
      const dir = dirOf();
      const ready = readState(dir);
      if (ready) return writeConfig(dir, ready);
      if (failedAt !== null && deps.now() - failedAt < RETRY_AFTER_MS) return null;

      const root = deps.root();
      Deno.mkdirSync(root, { recursive: true });
      // Préfixe distinct de « .tmp- » : les outils des chantiers effacent leurs propres dossiers temporaires.
      for (const entry of Deno.readDirSync(root)) {
        if (entry.name.startsWith('.navigateur-tmp-')) removeIfPresent(join(root, entry.name));
      }
      const tmp = join(root, `.navigateur-tmp-${crypto.randomUUID()}`);
      Deno.mkdirSync(tmp);
      try {
        deps.log('Navigateur des IA : installation (Chromium sans écran, quelques minutes)…');
        const state = await install(tmp);
        removeIfPresent(dir);
        Deno.renameSync(tmp, dir);
        // Les chemins de fonts.conf pointaient vers le dossier temporaire.
        Deno.writeTextFileSync(join(dir, 'fonts.conf'), fontsConf(dir));
        failedAt = null;
        deps.log('Navigateur des IA : prêt.');
        return writeConfig(dir, state);
      } finally {
        removeIfPresent(tmp);
      }
    } catch (e) {
      failedAt = deps.now();
      deps.log(`Navigateur des IA : installation impossible, nouvel essai dans une heure au plus tôt. ${safeError(e)}`);
      return null;
    }
  }

  function start(): Promise<string | null> {
    inflight ??= ensure().finally(() => (inflight = null));
    return inflight;
  }

  return {
    enable: () => (enabled = true),
    ensure: start,
    mcpConfigFile: () => {
      if (!supported()) return null;
      const dir = dirOf();
      const state = readState(dir);
      if (state) return writeConfig(dir, state);
      void start();
      return null;
    },
  };
}

export const browser: Browser = createBrowser();
