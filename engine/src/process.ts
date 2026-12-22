// Lancement des outils officiels : recherche de l'exécutable, passage du message, lecture ligne à ligne.
export const IS_WINDOWS = Deno.build.os === 'windows';

export type Resolved = { path: string; viaCmd: boolean };

function home(): string {
  return Deno.env.get(IS_WINDOWS ? 'USERPROFILE' : 'HOME') ?? '';
}

function exists(path: string): boolean {
  try {
    return Deno.statSync(path).isFile;
  } catch {
    return false;
  }
}

/** Dossiers où les installateurs officiels déposent les outils, en plus du PATH. */
function extraDirs(): string[] {
  const h = home();
  const sep = IS_WINDOWS ? '\\' : '/';
  const dirs = [`${h}${sep}.local${sep}bin`];
  if (IS_WINDOWS) {
    const local = Deno.env.get('LOCALAPPDATA') ?? `${h}\\AppData\\Local`;
    const roaming = Deno.env.get('APPDATA') ?? `${h}\\AppData\\Roaming`;
    dirs.push(
      `${local}\\Programs\\claude`,
      `${local}\\Programs\\antigravity`,
      `${local}\\Programs\\Antigravity\\bin`,
      `${local}\\antigravity\\bin`,
      `${h}\\.antigravity\\bin`,
      `${roaming}\\npm`,
      `${local}\\Microsoft\\WinGet\\Links`,
    );
  } else {
    dirs.push(`${h}/.antigravity/bin`, '/usr/local/bin', '/opt/homebrew/bin');
  }
  return dirs;
}

/** Trouve un outil ; IA_MASTER_<NOM>_CMD permet d'en imposer le chemin (tests, installation atypique). */
export function resolveCommand(name: string): Resolved | null {
  const override = Deno.env.get(`IA_MASTER_${name.toUpperCase()}_CMD`);
  if (override) return { path: override, viaCmd: IS_WINDOWS && /\.(cmd|bat)$/i.test(override) };
  const pathDirs = (Deno.env.get('PATH') ?? Deno.env.get('Path') ?? '').split(IS_WINDOWS ? ';' : ':');
  const exts = IS_WINDOWS ? ['.exe', '.cmd', '.bat'] : [''];
  for (const dir of [...pathDirs, ...extraDirs()]) {
    if (!dir) continue;
    for (const ext of exts) {
      const p = `${dir}${IS_WINDOWS ? '\\' : '/'}${name}${ext}`;
      if (exists(p)) return { path: p, viaCmd: ext === '.cmd' || ext === '.bat' };
    }
  }
  return null;
}

/** Guillemets pour cmd.exe (seulement pour les scripts .cmd : les .exe reçoivent leurs arguments tels quels). */
function cmdQuote(arg: string): string {
  if (arg === '') return '""';
  if (!/[\s"&|<>^%()!]/.test(arg)) return arg;
  return `"${arg.replace(/"/g, '""').replace(/%/g, '"%"')}"`;
}

export function buildCommand(tool: Resolved, args: string[]): { command: string; args: string[]; raw: boolean } {
  if (!tool.viaCmd) return { command: tool.path, args, raw: false };
  const line = `"${[cmdQuote(tool.path), ...args.map(cmdQuote)].join(' ')}"`;
  return { command: Deno.env.get('ComSpec') ?? 'cmd.exe', args: ['/d', '/s', '/c', line], raw: true };
}

export type RunOptions = {
  tool: Resolved;
  args: string[];
  env?: Record<string, string>;
  removeEnv?: string[];
  /**
   * Vrai : l'outil ne reçoit QUE `env` (rien de l'environnement du moteur : clés, trousseau, jetons éventuels).
   * Utilisé pour git et pour les sessions de travail des chantiers.
   */
  cleanEnv?: boolean;
  cwd?: string;
  stdin?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  onLine?: (line: string) => void;
};

export type RunResult = { code: number; stdout: string; stderr: string; aborted: boolean; timedOut: boolean };

/** Variables du moteur qu'un outil lancé en environnement propre peut quand même recevoir (rien de secret). */
const PASSTHROUGH_ENV = [
  'PATH',
  'Path',
  'PATHEXT',
  'HOME',
  'USERPROFILE',
  'HOMEDRIVE',
  'HOMEPATH',
  'SystemRoot',
  'ComSpec',
  'TEMP',
  'TMP',
  'TMPDIR',
  'APPDATA',
  'LOCALAPPDATA',
  'LANG',
  'LC_ALL',
  'TERM',
  'TZ',
  // Réseau d'entreprise ou serveur derrière un proxy.
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'NO_PROXY',
  'ALL_PROXY',
  'http_proxy',
  'https_proxy',
  'no_proxy',
  'all_proxy',
  'SSL_CERT_FILE',
  'SSL_CERT_DIR',
  'NODE_EXTRA_CA_CERTS',
];

/** Environnement minimal (voir `cleanEnv`) : le chemin des programmes, le dossier personnel, le réseau. */
export function passthroughEnv(extra: Record<string, string> = {}): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of PASSTHROUGH_ENV) {
    const value = Deno.env.get(key);
    if (value !== undefined) out[key] = value;
  }
  return { ...out, ...extra };
}

function childEnv(env: Record<string, string> = {}, remove: string[] = [], clean = false): Record<string, string> {
  const out = { ...(clean ? {} : Deno.env.toObject()), ...env };
  for (const k of remove) {
    for (const key of Object.keys(out)) if (key.toUpperCase() === k.toUpperCase()) delete out[key];
  }
  return out;
}

export async function runTool(o: RunOptions): Promise<RunResult> {
  // Arrêt demandé avant le lancement : l'écouteur ci-dessous ne serait jamais appelé, l'outil irait au bout.
  if (o.signal?.aborted) return { code: 130, stdout: '', stderr: '', aborted: true, timedOut: false };
  const { command, args, raw } = buildCommand(o.tool, o.args);
  const child = new Deno.Command(command, {
    args,
    cwd: o.cwd,
    env: childEnv(o.env, o.removeEnv, o.cleanEnv),
    clearEnv: true,
    stdin: 'piped',
    stdout: 'piped',
    stderr: 'piped',
    windowsRawArguments: raw,
  }).spawn();

  let aborted = false;
  let timedOut = false;
  let exited = false;
  const signal = (sig?: Deno.Signal) => {
    try {
      child.kill(sig);
    } catch {
      // déjà terminé
    }
  };
  // Arrêt propre d'abord (l'outil termine son tour), puis forcé si besoin.
  const kill = () => {
    if (IS_WINDOWS) return signal();
    signal('SIGINT');
    setTimeout(() => !exited && signal('SIGKILL'), 2000);
  };
  const onAbort = () => ((aborted = true), kill());
  o.signal?.addEventListener('abort', onAbort);
  const timer = o.timeoutMs ? setTimeout(() => ((timedOut = true), kill()), o.timeoutMs) : undefined;

  const writer = child.stdin.getWriter();
  try {
    if (o.stdin) await writer.write(new TextEncoder().encode(o.stdin));
  } catch {
    // l'outil a pu se fermer avant de lire
  }
  await writer.close().catch(() => {});

  let stdout = '';
  const readOut = (async () => {
    let buffer = '';
    for await (const chunk of child.stdout.pipeThrough(new TextDecoderStream())) {
      stdout += chunk;
      buffer += chunk;
      let i: number;
      while ((i = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, i);
        buffer = buffer.slice(i + 1);
        if (line.trim()) o.onLine?.(line);
      }
    }
    if (buffer.trim()) o.onLine?.(buffer);
  })();
  const readErr = (async () => {
    let s = '';
    for await (const chunk of child.stderr.pipeThrough(new TextDecoderStream())) s += chunk;
    return s;
  })();

  const status = await child.status;
  exited = true;
  // Un sous-processus peut garder la sortie ouverte : on n'attend pas plus d'une seconde après la fin.
  const drained = (p: Promise<unknown>) => Promise.race([p, new Promise((r) => setTimeout(r, 1000))]);
  await drained(readOut);
  let stderr = '';
  await drained(readErr.then((s) => (stderr = s)));
  if (timer) clearTimeout(timer);
  o.signal?.removeEventListener('abort', onAbort);
  return { code: status.code, stdout, stderr, aborted, timedOut };
}
