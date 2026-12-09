// Installation de Node et Deno pour les chantiers : tout est simulé (réseau, programmes), rien n'est téléchargé.
import { assertEquals, assertStringIncludes } from 'jsr:@std/assert@1';

import { createDevTools, type DevToolsDeps } from '../src/dev-tools.ts';
import { workerEnv } from '../src/runners.ts';

const ARCHIVE = 'fausse archive node';
const FILE = 'node-v22.1.0-linux-x64.tar.xz';

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

function write(dir: string, name: string): void {
  Deno.mkdirSync(dir, { recursive: true });
  Deno.writeTextFileSync(`${dir}/${name}`, '');
}

type Setup = { sum?: string; found?: string[]; offline?: boolean; failNpm?: boolean };

async function setup(o: Setup = {}, overrides: Partial<DevToolsDeps> = {}) {
  const root = `${Deno.makeTempDirSync()}/outils`;
  const urls: string[] = [];
  const commands: string[] = [];
  const logs: string[] = [];
  const state = { now: 0, offline: o.offline ?? false };
  const sum = o.sum ?? (await sha256(ARCHIVE));
  const deps: Partial<DevToolsDeps> = {
    os: 'linux',
    arch: 'x86_64',
    root: () => root,
    resolve: (name) => (o.found?.includes(name) ? { path: `/usr/bin/${name}`, viaCmd: false } : null),
    fetch: ((input: string) => {
      urls.push(input);
      if (state.offline) return Promise.reject(new TypeError('réseau coupé'));
      return Promise.resolve(new Response(input.endsWith('SHASUMS256.txt') ? `${sum}  ${FILE}\n` : ARCHIVE));
    }) as typeof fetch,
    exec: (command, args) => {
      commands.push([command, ...args].join(' '));
      // tar : « -xJf archive -C dossier » ; npm : « install --prefix dossier ».
      if (args[0] === '-xJf') {
        write(`${args[3]}/bin`, 'node');
        write(`${args[3]}/bin`, 'npm');
      }
      if (args[0] === 'install') {
        if (o.failNpm) return Promise.resolve(1);
        write(`${args[2]}/node_modules/.bin`, 'deno');
      }
      return Promise.resolve(0);
    },
    now: () => state.now,
    log: (line) => logs.push(line),
    ...overrides,
  };
  return { ensure: createDevTools(deps), deps, root, urls, commands, logs, state };
}

const bins = (root: string) => [`${root}/node/bin`, `${root}/deno/node_modules/.bin`];
const leftovers = (root: string) => [...Deno.readDirSync(root)].filter((e) => e.name.startsWith('.tmp-')).length;

// Les chemins attendus sont ceux de Linux (seul système où l'on installe quelque chose).
const ignore = Deno.build.os === 'windows';

Deno.test({
  name: 'outils : serveur neuf, Node puis Deno installés une seule fois',
  ignore,
  fn: async () => {
    const t = await setup();
    assertEquals(await t.ensure(), bins(t.root));
    assertEquals(t.urls, ['https://nodejs.org/dist/latest-v22.x/SHASUMS256.txt', `https://nodejs.org/dist/v22.1.0/${FILE}`]);
    assertEquals(t.commands.some((c) => c.includes('install --prefix') && c.includes('deno@2')), true);
    assertEquals(leftovers(t.root), 0);
    // Au redémarrage du moteur, le marqueur suffit : ni réseau ni commande.
    const calls = [t.urls.length, t.commands.length];
    assertEquals(await createDevTools(t.deps)(), bins(t.root));
    assertEquals([t.urls.length, t.commands.length], calls);
  },
});

Deno.test('outils : rien à faire si node, npm et deno existent déjà', async () => {
  const t = await setup({ found: ['node', 'npm', 'deno'] });
  assertEquals(await t.ensure(), []);
  assertEquals([t.urls, t.commands], [[], []]);
});

Deno.test('outils : rien hors Linux', async () => {
  for (const os of ['windows', 'darwin']) {
    const t = await setup({}, { os });
    assertEquals(await t.ensure(), []);
    assertEquals([t.urls, t.commands], [[], []]);
  }
});

Deno.test({
  name: 'outils : Node présent, seul Deno est installé avec le npm du système',
  ignore,
  fn: async () => {
    const t = await setup({ found: ['node', 'npm'] });
    assertEquals(await t.ensure(), [bins(t.root)[1]]);
    assertEquals(t.urls, []);
    assertStringIncludes(t.commands[0], '/usr/bin/npm install');
  },
});

Deno.test('outils : somme SHA-256 fausse refusée, rien n’est extrait', async () => {
  const t = await setup({ sum: '0'.repeat(64) });
  assertEquals(await t.ensure(), []);
  assertEquals(t.commands, []);
  assertEquals(t.logs.length, 1);
  assertStringIncludes(t.logs[0], 'SHA-256');
  assertEquals(leftovers(t.root), 0);
});

Deno.test({
  name: 'outils : téléchargement en échec sans erreur levée, un seul nouvel essai par heure',
  ignore,
  fn: async () => {
    const t = await setup({ offline: true });
    assertEquals(await t.ensure(), []);
    assertEquals(t.logs.length, 1);
    t.state.offline = false;
    t.state.now = 59 * 60 * 1000;
    assertEquals(await t.ensure(), []);
    assertEquals(t.urls.length, 1);
    t.state.now = 61 * 60 * 1000;
    assertEquals(await t.ensure(), bins(t.root));
  },
});

Deno.test({
  name: 'outils : Deno en échec, Node reste disponible',
  ignore,
  fn: async () => {
    const t = await setup({ failNpm: true });
    assertEquals(await t.ensure(), [bins(t.root)[0]]);
    assertEquals(await t.ensure(), [bins(t.root)[0]]);
    assertEquals(t.logs.length, 1);
    assertEquals(leftovers(t.root), 0);
  },
});

Deno.test({
  name: 'outils : deux appels simultanés, une seule installation',
  ignore,
  fn: async () => {
    const t = await setup();
    const [a, b] = await Promise.all([t.ensure(), t.ensure()]);
    assertEquals(a, bins(t.root));
    assertEquals(b, a);
    assertEquals(t.urls.length, 2);
    assertEquals(t.commands.filter((c) => c.includes('install --prefix')).length, 1);
  },
});

Deno.test({
  name: 'outils : le PATH du chantier commence par les dossiers installés',
  ignore,
  fn: () => {
    assertEquals(workerEnv({ PATH: '/usr/bin' }, ['/a', '/b']).PATH, '/a:/b:/usr/bin');
    assertEquals(workerEnv({ PATH: '/usr/bin' }, []).PATH, '/usr/bin');
    assertEquals(workerEnv({}, []).DENO_NO_UPDATE_CHECK, '1');
    assertEquals(workerEnv({}, []).GIT_AUTHOR_NAME, 'IA Master');
    assertEquals(workerEnv({}, []).GIT_COMMITTER_EMAIL, 'ia-master@users.noreply.github.com');
  },
});
