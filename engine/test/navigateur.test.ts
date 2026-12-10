// Navigateur des IA : tout est simulé (npm, apt, Chromium), rien n'est téléchargé.
import { assert, assertEquals, assertStringIncludes } from 'jsr:@std/assert@1';

import {
  type BrowserDeps,
  browserMcpConfig,
  createBrowser,
  parseAptSimulation,
  parseMissingPackages,
  PLAYWRIGHT_MCP_VERSION,
} from '../src/navigateur.ts';
import { claudeArgs } from '../src/tools/claude.ts';

const DRY_RUN = `BEWARE: your OS is not officially supported by Playwright
Missing system dependencies (3):
  libasound2
  libatk1.0-0
  libnss3
`;

Deno.test('parseMissingPackages : liste après l’en-tête, rien sinon', () => {
  assertEquals(parseMissingPackages(DRY_RUN), ['libasound2', 'libatk1.0-0', 'libnss3']);
  assertEquals(parseMissingPackages('All system dependencies are installed.\n'), []);
});

Deno.test('parseAptSimulation : lignes Inst seulement', () => {
  const out = 'NOTE: This is only a simulation!\nInst fonts-liberation (1:1.07 Ubuntu:22.04 [all])\nConf fonts-liberation (1:1.07)\nInst fonts-dejavu-core (2.37)\n';
  assertEquals(parseAptSimulation(out), ['fonts-liberation', 'fonts-dejavu-core']);
});

Deno.test('browserMcpConfig : sans écran, profil en mémoire, sorties hors du dossier de travail', () => {
  const cfg = browserMcpConfig('/outils/navigateur', {
    version: PLAYWRIGHT_MCP_VERSION,
    node: '/outils/node/bin/node',
    executable: 'navigateurs/chs/chrome-headless-shell',
    libDirs: ['racine/usr/lib/aarch64-linux-gnu'],
  }) as { mcpServers: Record<string, { command: string; args: string[]; env: Record<string, string> }> };
  const server = cfg.mcpServers.navigateur;
  assertEquals(server.command, '/outils/node/bin/node');
  for (const flag of ['--headless', '--isolated', '--no-sandbox']) assert(server.args.includes(flag), flag);
  assertEquals(server.args[server.args.indexOf('--executable-path') + 1], '/outils/navigateur/navigateurs/chs/chrome-headless-shell');
  assertEquals(server.args[server.args.indexOf('--output-dir') + 1], '/outils/navigateur/sorties');
  assertEquals(server.env.LD_LIBRARY_PATH, '/outils/navigateur/racine/usr/lib/aarch64-linux-gnu');
  assertEquals(server.env.FONTCONFIG_FILE, '/outils/navigateur/fonts.conf');
});

Deno.test('claudeArgs : outils du navigateur permis seulement quand il est prêt', () => {
  const sans = claudeArgs({ mode: 'chat' });
  assert(!sans.includes('--mcp-config'));
  assert(!sans.join(' ').includes('mcp__navigateur'));

  const chat = claudeArgs({ mode: 'chat', browserMcpConfig: '/outils/navigateur/mcp.json' });
  assertEquals(chat[chat.indexOf('--mcp-config') + 1], '/outils/navigateur/mcp.json');
  assert(chat.includes('--strict-mcp-config'));
  assertStringIncludes(chat[chat.indexOf('--allowedTools') + 1], 'mcp__navigateur');
  assertEquals(chat[chat.indexOf('--disallowedTools') + 1], 'mcp__navigateur__browser_run_code_unsafe');

  const worker = claudeArgs({ mode: 'worker', browserMcpConfig: '/outils/navigateur/mcp.json' });
  assertStringIncludes(worker[worker.indexOf('--allowedTools') + 1], 'mcp__navigateur');
  // Le chantier garde ses interdits (pas de WebFetch ni de curl).
  assertStringIncludes(worker[worker.indexOf('--disallowedTools') + 1], 'WebFetch');
  assertStringIncludes(worker[worker.indexOf('--disallowedTools') + 1], 'mcp__navigateur__browser_run_code_unsafe');
});

type Fake = { failChromium?: boolean; noApt?: boolean };

function setup(o: Fake = {}) {
  const base = Deno.makeTempDirSync();
  const root = `${base}/outils`;
  const nodeDir = `${base}/node/bin`;
  Deno.mkdirSync(nodeDir, { recursive: true });
  Deno.writeTextFileSync(`${nodeDir}/node`, '');
  Deno.writeTextFileSync(`${nodeDir}/npm`, '');
  const commands: string[] = [];
  const logs: string[] = [];
  const clock = { now: 0 };
  const deps: Partial<BrowserDeps> = {
    os: 'linux',
    arch: 'aarch64',
    root: () => root,
    resolve: (name) => (o.noApt && name === 'apt-get' ? null : { path: `/usr/bin/${name}`, viaCmd: false }),
    // Comme les vrais outils des chantiers : ils effacent les dossiers « .tmp-* » du même dossier.
    devTools: () => {
      try {
        for (const e of Deno.readDirSync(root)) if (e.name.startsWith('.tmp-')) Deno.removeSync(`${root}/${e.name}`, { recursive: true });
      } catch {
        // dossier pas encore créé
      }
      return Promise.resolve([nodeDir]);
    },
    now: () => clock.now,
    log: (l) => logs.push(l),
    exec: (command, args, opts) => {
      const name = command.split('/').pop()!;
      commands.push([name, ...args.map((a) => a.split('/').pop())].join(' '));
      if (name === 'npm') {
        const prefix = args[args.indexOf('--prefix') + 1];
        Deno.mkdirSync(`${prefix}/node_modules/@playwright/mcp`, { recursive: true });
        Deno.writeTextFileSync(`${prefix}/node_modules/@playwright/mcp/cli.js`, '');
      } else if (name === 'node' && args.includes('install')) {
        const dir = `${opts.env.PLAYWRIGHT_BROWSERS_PATH}/chromium_headless_shell-1/chrome-headless-shell-linux-arm64`;
        Deno.mkdirSync(dir, { recursive: true });
        Deno.writeTextFileSync(`${dir}/chrome-headless-shell`, '');
      } else if (name === 'node' && args.includes('install-deps')) {
        return Promise.resolve({ code: 1, stdout: DRY_RUN });
      } else if (name === 'apt-get' && args[0] === 'install') {
        return Promise.resolve({ code: 0, stdout: 'Inst fonts-liberation (1:1.07 Ubuntu [all])\n' });
      } else if (name === 'apt-get' && args[0] === 'download') {
        for (const p of args.slice(1)) Deno.writeTextFileSync(`${opts.cwd}/${p}_1.0_arm64.deb`, '');
      } else if (name === 'dpkg-deb') {
        const lib = `${args[2]}/usr/lib/aarch64-linux-gnu`;
        Deno.mkdirSync(lib, { recursive: true });
        Deno.writeTextFileSync(`${lib}/${args[1].split('/').pop()!.split('_')[0]}.so.1`, '');
      } else if (name === 'chrome-headless-shell') {
        return Promise.resolve(o.failChromium ? { code: 1, stdout: '' } : { code: 0, stdout: '<html><body><p>ia-master-ok</p></body></html>' });
      }
      return Promise.resolve({ code: 0, stdout: '' });
    },
  };
  return { root, commands, logs, clock, deps };
}

Deno.test('installation : npm, Chromium, bibliothèques extraites, essai, puis configuration MCP', async () => {
  const s = setup();
  const browser = createBrowser(s.deps, true);
  const file = await browser.ensure();
  assertEquals(file, `${s.root}/navigateur/mcp.json`);
  assertEquals(s.commands[0], `npm install --prefix app mcp@${PLAYWRIGHT_MCP_VERSION} --no-audit --no-fund`);
  assert(s.commands.includes('apt-get download libasound2 libatk1.0-0 libnss3 fonts-liberation'));
  const cfg = JSON.parse(Deno.readTextFileSync(file!));
  const env = cfg.mcpServers.navigateur.env;
  assertEquals(env.LD_LIBRARY_PATH, `${s.root}/navigateur/racine/usr/lib/aarch64-linux-gnu`);
  assertStringIncludes(Deno.readTextFileSync(env.FONTCONFIG_FILE), `${s.root}/navigateur/racine/usr/share/fonts`);
  // Plus de dossier temporaire, et la fois suivante rien n'est relancé.
  assertEquals([...Deno.readDirSync(s.root)].map((e) => e.name), ['navigateur']);
  const before = s.commands.length;
  assertEquals(browser.mcpConfigFile(), file);
  assertEquals(await browser.ensure(), file);
  assertEquals(s.commands.length, before);
});

Deno.test('Chromium qui ne démarre pas : pas de navigateur, nouvel essai une heure plus tard', async () => {
  const s = setup({ failChromium: true });
  const browser = createBrowser(s.deps, true);
  assertEquals(await browser.ensure(), null);
  assertStringIncludes(s.logs.join('\n'), 'installation impossible');
  assertEquals([...Deno.readDirSync(s.root)].length, 0);
  const tries = s.commands.length;
  assertEquals(await browser.ensure(), null);
  assertEquals(s.commands.length, tries);
  s.clock.now = 61 * 60 * 1000;
  await browser.ensure();
  assert(s.commands.length > tries);
});

Deno.test('désactivé (PC, tests) ou sans apt : rien n’est installé', async () => {
  const off = setup();
  assertEquals(await createBrowser(off.deps).ensure(), null);
  assertEquals(createBrowser(off.deps).mcpConfigFile(), null);
  assertEquals(off.commands, []);
  const noApt = setup({ noApt: true });
  assertEquals(await createBrowser(noApt.deps, true).ensure(), null);
  assertEquals(noApt.commands, []);
});

Deno.test('mcpConfigFile : lance l’installation en arrière-plan et répond tout de suite', async () => {
  const s = setup();
  const browser = createBrowser(s.deps, true);
  assertEquals(browser.mcpConfigFile(), null);
  const file = await browser.ensure();
  assertEquals(browser.mcpConfigFile(), file);
});
