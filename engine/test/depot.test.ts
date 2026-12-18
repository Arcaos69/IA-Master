// Code du dépôt GitHub pour le pilotage : archive temporaire, décompression par le vrai tar, masquage des jetons,
// note donnée au pilote. Aucun accès réseau : le téléchargement et la fonction « github » sont simulés.
import type { EngineProfile } from '@ia-master/core';
import { assert, assertEquals, assertFalse, assertMatch, assertStringIncludes } from 'jsr:@std/assert@1';

import {
  buildTarArgs,
  checkArchiveUrl,
  type GithubCall,
  githubCaller,
  GEMINI_CODE_READING_NOTE,
  preparePilotCode,
  MASTER_NO_CODE_ACCESS_NOTE,
  MASTER_NO_REPO_NOTE,
  sanitizeTree,
  type SyncDeps,
  syncDepot,
} from '../src/depot.ts';
import type { ChatInfo } from '../src/job.ts';
import { resolveCommand } from '../src/process.ts';
import { redact, safeError } from '../src/redact.ts';
import { claudeArgs } from '../src/tools/claude.ts';

const TEMP_TOKEN = 'TOKENTEMPORAIRE5MIN0123456789';
const ARCHIVE_URL = `https://codeload.github.com/a/b/legacy.tar.gz/refs/heads/main?token=${TEMP_TOKEN}`;
const OAUTH_TOKEN = 'gho_JETONLONGUEDUREE0123456789abcdef';
const hasTar = resolveCommand('tar') !== null;

// --- Une archive GitHub fabriquée à la main (format tar « ustar » + gzip) --------------------------------------------

type Entry = { name: string; data?: string; type?: 'file' | 'dir' | 'symlink'; link?: string };

function tarHeader(e: Entry): Uint8Array {
  const body = new TextEncoder().encode(e.data ?? '');
  const h = new Uint8Array(512);
  const put = (text: string, at: number, len: number) => h.set(new TextEncoder().encode(text).subarray(0, len), at);
  const octal = (n: number, len: number) => `${n.toString(8).padStart(len - 1, '0')}\0`;
  const type = e.type === 'dir' ? '5' : e.type === 'symlink' ? '2' : '0';
  put(e.name, 0, 100);
  put(octal(e.type === 'dir' ? 0o755 : 0o644, 8), 100, 8);
  put(octal(0, 8), 108, 8);
  put(octal(0, 8), 116, 8);
  put(octal(e.type === 'file' || !e.type ? body.length : 0, 12), 124, 12);
  put(octal(1_700_000_000, 12), 136, 12);
  put('        ', 148, 8);
  put(type, 156, 1);
  put(e.link ?? '', 157, 100);
  put('ustar\0', 257, 6);
  put('00', 263, 2);
  const sum = h.reduce((a, b) => a + b, 0);
  put(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8);
  return h;
}

async function makeArchive(entries: Entry[]): Promise<Uint8Array<ArrayBuffer>> {
  const parts: Uint8Array[] = [];
  for (const e of entries) {
    parts.push(tarHeader(e));
    if (!e.type || e.type === 'file') {
      const body = new TextEncoder().encode(e.data ?? '');
      parts.push(body, new Uint8Array((512 - (body.length % 512)) % 512));
    }
  }
  parts.push(new Uint8Array(1024));
  const tar = new Blob(parts as BlobPart[]);
  const gz = tar.stream().pipeThrough(new CompressionStream('gzip'));
  return new Uint8Array(await new Response(gz).arrayBuffer());
}

const REPO_FILES: Entry[] = [
  { name: 'a-b-abc1234/', type: 'dir' },
  { name: 'a-b-abc1234/README.md', data: '# Mon projet\n' },
  { name: 'a-b-abc1234/src/', type: 'dir' },
  { name: 'a-b-abc1234/src/index.ts', data: 'export const salut = 1;\n' },
];

type Fetched = { url: string; init: RequestInit | undefined };

function fakeDownload(bytes: Uint8Array<ArrayBuffer> | (() => Response), seen: Fetched[] = []): typeof fetch {
  return ((input: string | URL | Request, init?: RequestInit) => {
    seen.push({ url: String(input), init });
    return Promise.resolve(typeof bytes === 'function' ? bytes() : new Response(bytes));
  }) as typeof fetch;
}

async function workspace() {
  const dir = await Deno.makeTempDir({ prefix: 'ia-master-depot-' });
  return { dir, depot: `${dir}/depot`, done: () => Deno.remove(dir, { recursive: true }) };
}

/** Tous les noms et contenus de fichiers d'un dossier, en une seule chaîne (pour chercher un jeton oublié). */
async function everythingUnder(root: string): Promise<string> {
  let all = '';
  for await (const entry of Deno.readDir(root)) {
    const path = `${root}/${entry.name}`;
    all += `${path}\n`;
    if (entry.isDirectory) all += await everythingUnder(path);
    else if (entry.isFile) all += `${await Deno.readTextFile(path)}\n`;
  }
  return all;
}

// --- Masquage ------------------------------------------------------------------------------------------------------

Deno.test('redact : jetons GitHub, adresse temporaire, en-têtes et identifiants masqués', () => {
  const samples = [
    `échec de ${ARCHIVE_URL}`,
    `error sending request for url (${ARCHIVE_URL})`,
    `jeton ${OAUTH_TOKEN} dans le texte`,
    'ghp_abcdefghijklmnopqrstuvwxyz0123456789 et github_pat_11ABCDEFG0123456789_abcdefghijklmnopqrstuv',
    'GET /x?access_token=SECRET123&autre=1',
    'Authorization: Bearer SECRET123',
    '{"authorization":"token SECRET123"}',
    'git clone https://antoine:SECRET123@github.com/a/b',
    'https://x.test/a?client_secret=SECRET123',
  ];
  for (const s of samples) {
    const out = redact(s);
    for (const secret of [TEMP_TOKEN, OAUTH_TOKEN, 'SECRET123', 'ghp_abcdef', 'github_pat_11']) {
      assertFalse(out.includes(secret), `« ${secret} » encore visible dans « ${out} »`);
    }
  }
  // Le reste du message reste lisible.
  assertEquals(redact('Archive trop grosse (200 Mo)'), 'Archive trop grosse (200 Mo)');
  assertStringIncludes(redact(`échec de ${ARCHIVE_URL}`), 'https://codeload.github.com/…');
  assertEquals(safeError(new TypeError(`error sending request for url (${ARCHIVE_URL})`)).includes(TEMP_TOKEN), false);
});

// --- Commandes ---------------------------------------------------------------------------------------------------

Deno.test('tar : arguments fixes, relatifs, sans jeton ni adresse', () => {
  assertEquals(buildTarArgs(), ['-xzf', 'archive.tar.gz', '-C', 'out', '--strip-components=1', '--no-same-owner']);
  assertFalse(buildTarArgs().join(' ').includes('http'));
});

Deno.test('adresse d’archive : seulement https://codeload.github.com', () => {
  assertEquals(checkArchiveUrl(ARCHIVE_URL).hostname, 'codeload.github.com');
  for (const bad of [
    'http://codeload.github.com/a/b',
    'https://github.com/a/b/archive.tar.gz',
    'https://codeload.github.com.evil.net/a',
    'https://codeload.github.com@evil.net/a',
    'https://user:pass@codeload.github.com/a',
    'https://evil.net/https://codeload.github.com/a',
    'file:///etc/passwd',
    '',
    null,
    undefined,
    42,
  ]) {
    let refused = false;
    try {
      checkArchiveUrl(bad);
    } catch (e) {
      refused = true;
      assertFalse(String(e).includes('evil'), 'le message ne répète pas l’adresse');
    }
    assert(refused, `adresse acceptée : ${String(bad)}`);
  }
});

Deno.test('Claude Code ne reçoit que des outils de lecture : le code du dépôt est en lecture seule', () => {
  const args = claudeArgs({ model: 'opus' });
  const tools = args[args.indexOf('--tools') + 1].split(',');
  assertEquals(tools.sort(), ['Glob', 'Grep', 'Read', 'WebFetch', 'WebSearch']);
  for (const forbidden of ['Bash', 'Edit', 'Write', 'NotebookEdit', 'MultiEdit']) assertFalse(tools.includes(forbidden));
  assertEquals(args[args.indexOf('--permission-mode') + 1], 'dontAsk');
});

Deno.test({
  name: 'sanitizeTree : liens symboliques retirés, fichiers et dossiers gardés',
  ignore: Deno.build.os === 'windows',
  fn: async () => {
    const ws = await workspace();
    try {
      await Deno.mkdir(`${ws.dir}/out/src`, { recursive: true });
      await Deno.writeTextFile(`${ws.dir}/out/README.md`, 'bonjour');
      await Deno.writeTextFile(`${ws.dir}/out/src/a.ts`, 'export {};');
      await Deno.symlink('/etc/passwd', `${ws.dir}/out/passwd`);
      await Deno.symlink('../../..', `${ws.dir}/out/src/haut`);
      await Deno.symlink('/inexistant', `${ws.dir}/out/casse`);
      assertEquals(await sanitizeTree(`${ws.dir}/out`), 2);
      assertEquals(await symlinksUnder(`${ws.dir}/out`), []);
      assertEquals(await Deno.readTextFile(`${ws.dir}/out/src/a.ts`), 'export {};');
      assertFalse(await exists(`${ws.dir}/out/passwd`));
    } finally {
      await ws.done();
    }
  },
});

// --- Mise à jour de depot/ ------------------------------------------------------------------------------------------

Deno.test({
  name: 'syncDepot : vrai tar, chemin piégé écarté, aucun jeton sur le disque',
  ignore: !hasTar,
  fn: async () => {
    const ws = await workspace();
    try {
      const archive = await makeArchive([
        ...REPO_FILES,
        // « .. » juste après le dossier de tête : après --strip-components, il sortirait du dossier de destination.
        { name: 'a-b-abc1234/../../evade.txt', data: 'ne doit jamais exister hors du dossier' },
      ]);
      const seen: Fetched[] = [];
      const deps: SyncDeps = {
        archive: () => Promise.resolve({ url: ARCHIVE_URL, branch: 'main' }),
        fetch: fakeDownload(archive, seen),
        now: () => 1_000,
      };
      const result = await syncDepot(ws.dir, 'a/b', deps);
      // GNU tar refuse le membre piégé et signale une erreur (la mise à jour échoue plutôt que de laisser passer) ;
      // bsdtar l'ignore. Dans les deux cas, rien n'est écrit hors du dossier de destination.
      assertFalse(await exists(`${ws.dir}/../evade.txt`));
      assertFalse(await exists(`${ws.dir}/evade.txt`));
      assertFalse((await everythingUnder(ws.dir)).includes('evade'));
      if (result.ok) assertEquals(await Deno.readTextFile(`${ws.depot}/README.md`), '# Mon projet\n');
      // Téléchargement : https seulement, sans redirection, sans en-tête d'autorisation.
      assertEquals(seen.length, 1);
      assertEquals(seen[0].init?.redirect, 'error');
      assertFalse(JSON.stringify(seen[0].init?.headers ?? {}).toLowerCase().includes('authorization'));
      // Ni le jeton temporaire ni l'adresse ne sont restés quelque part sur le disque.
      const disk = await everythingUnder(ws.dir);
      assertFalse(disk.includes(TEMP_TOKEN), 'jeton temporaire sur le disque');
      assertFalse(disk.includes('codeload'), 'adresse d’archive sur le disque');
      assertFalse(disk.includes('.depot-tmp-'), 'dossier temporaire oublié');
      assertFalse(await exists(`${ws.depot}/.git`));
    } finally {
      await ws.done();
    }
  },
});

Deno.test({
  name: 'syncDepot : copie complète, marqueur hors du dossier, symlinks retirés',
  ignore: !hasTar,
  fn: async () => {
    const ws = await workspace();
    try {
      const archive = await makeArchive([
        ...REPO_FILES,
        { name: 'a-b-abc1234/lien-vers-passwd', type: 'symlink', link: '/etc/passwd' },
        { name: 'a-b-abc1234/src/lien-relatif', type: 'symlink', link: '../../hors-du-depot' },
      ]);
      const result = await syncDepot(ws.dir, 'a/b', {
        archive: () => Promise.resolve({ url: ARCHIVE_URL, branch: 'main' }),
        fetch: fakeDownload(archive),
        now: () => 5_000,
      });
      assertEquals(result, { ok: true, syncedAt: 5_000, reused: false });
      assertEquals(await Deno.readTextFile(`${ws.depot}/README.md`), '# Mon projet\n');
      assertEquals(await Deno.readTextFile(`${ws.depot}/src/index.ts`), 'export const salut = 1;\n');
      // Aucun lien symbolique ne reste (certains tar les remplacent déjà par un fichier ordinaire).
      assertEquals(await symlinksUnder(ws.depot), []);
      assertFalse((await everythingUnder(ws.depot)).includes('root:x:0:0'), 'le contenu de /etc/passwd n’est pas exposé');
      assertEquals(JSON.parse(await Deno.readTextFile(`${ws.dir}/.depot-ia-master.json`)), { v: 1, repo: 'a/b', at: 5_000 });
      assertFalse(await exists(`${ws.depot}/.depot-ia-master.json`), 'le marqueur n’est pas dans le dossier lu par l’IA');
    } finally {
      await ws.done();
    }
  },
});

Deno.test({
  name: 'syncDepot : une copie récente est réutilisée, une plus vieille ou un autre dépôt est retéléchargé',
  ignore: !hasTar,
  fn: async () => {
    const ws = await workspace();
    try {
      const archive = await makeArchive(REPO_FILES);
      let asked = 0;
      let now = 0;
      const deps: SyncDeps = {
        archive: () => (asked++, Promise.resolve({ url: ARCHIVE_URL, branch: 'main' })),
        fetch: (() => Promise.resolve(new Response(archive))) as typeof fetch,
        now: () => now,
        refreshMs: 600_000,
      };
      assertEquals((await syncDepot(ws.dir, 'a/b', deps)).ok, true);
      now = 120_000;
      assertEquals(await syncDepot(ws.dir, 'a/b', deps), { ok: true, syncedAt: 0, reused: true });
      assertEquals(asked, 1, 'deux messages de suite : un seul téléchargement');
      now = 700_000;
      assertEquals(await syncDepot(ws.dir, 'a/b', deps), { ok: true, syncedAt: 700_000, reused: false });
      assertEquals(asked, 2);
      assertEquals((await syncDepot(ws.dir, 'a/autre', deps)).ok, true);
      assertEquals(asked, 3, 'le projet change de dépôt : nouvelle copie');
      // Deux discussions du même projet en même temps : un seul téléchargement.
      now = 2_000_000;
      const [x, y] = await Promise.all([syncDepot(ws.dir, 'a/autre', deps), syncDepot(ws.dir, 'a/autre', deps)]);
      assertEquals([x.ok, y.ok], [true, true]);
      assertEquals(asked, 4);
    } finally {
      await ws.done();
    }
  },
});

Deno.test({
  name: 'syncDepot : échec de téléchargement, erreur masquée, ancienne copie gardée et signalée',
  ignore: !hasTar,
  fn: async () => {
    const ws = await workspace();
    try {
      const archive = await makeArchive(REPO_FILES);
      let now = 0;
      const ok: SyncDeps = {
        archive: () => Promise.resolve({ url: ARCHIVE_URL, branch: 'main' }),
        fetch: fakeDownload(archive),
        now: () => now,
      };
      assertEquals((await syncDepot(ws.dir, 'a/b', ok)).ok, true);
      now = 3_600_000;
      const broken: SyncDeps = {
        ...ok,
        // Deno met l'adresse complète dans le message d'une erreur réseau.
        fetch: (() => Promise.reject(new TypeError(`error sending request for url (${ARCHIVE_URL}): connection reset`))) as typeof fetch,
      };
      const result = await syncDepot(ws.dir, 'a/b', broken);
      assert(!result.ok);
      assertFalse(result.reason.includes(TEMP_TOKEN), `jeton dans l’erreur : ${result.reason}`);
      assertFalse(result.reason.includes('token='));
      assertEquals(result.staleCopy, true);
      assertEquals(await Deno.readTextFile(`${ws.depot}/README.md`), '# Mon projet\n', 'ancienne copie conservée');
      assertFalse(await everythingUnder(ws.dir).then((d) => d.includes('.depot-tmp-')));
    } finally {
      await ws.done();
    }
  },
});

Deno.test('syncDepot : archive trop grosse, adresse étrangère, réponse refusée, archive vide : rien n’est créé', async () => {
  const ws = await workspace();
  try {
    const base = { archive: () => Promise.resolve({ url: ARCHIVE_URL, branch: 'main' }), now: () => 0 };
    const declared = await syncDepot(ws.dir, 'a/b', {
      ...base,
      maxArchiveBytes: 1000,
      fetch: fakeDownload(() => new Response('x', { headers: { 'content-length': '5000' } })),
    });
    assert(!declared.ok);
    assertMatch(declared.reason, /trop grosse/);

    const streamed = await syncDepot(ws.dir, 'a/b', {
      ...base,
      maxArchiveBytes: 1000,
      fetch: fakeDownload(() => new Response(new Uint8Array(5000))),
    });
    assert(!streamed.ok);
    assertMatch(streamed.reason, /trop grosse/);

    let called = 0;
    const foreign = await syncDepot(ws.dir, 'a/b', {
      archive: () => Promise.resolve({ url: 'https://evil.example/a.tar.gz?token=SECRET', branch: 'main' }),
      fetch: ((..._a: unknown[]) => (called++, Promise.resolve(new Response('x')))) as typeof fetch,
    });
    assert(!foreign.ok);
    assertEquals(called, 0, 'aucune requête vers une adresse étrangère');
    assertFalse(foreign.reason.includes('SECRET'));

    const refused = await syncDepot(ws.dir, 'a/b', { ...base, fetch: fakeDownload(() => new Response('non', { status: 404 })) });
    assert(!refused.ok);
    assertMatch(refused.reason, /404/);

    const noArchive = await syncDepot(ws.dir, 'a/b', { archive: () => Promise.reject(new Error('Dépôt introuvable')) });
    assert(!noArchive.ok);
    assertEquals(noArchive.reason, 'Dépôt introuvable');

    if (hasTar) {
      const empty = await syncDepot(ws.dir, 'a/b', {
        ...base,
        fetch: fakeDownload(await makeArchive([{ name: 'a-b-abc1234/', type: 'dir' }])),
      });
      assert(!empty.ok);
      assertMatch(empty.reason, /vide/);
    }
    assertFalse(await exists(ws.depot), 'aucune copie créée par un échec');
    assertFalse(await everythingUnder(ws.dir).then((d) => d.includes('.depot-tmp-')));
  } finally {
    await ws.done();
  }
});

async function symlinksUnder(root: string): Promise<string[]> {
  const found: string[] = [];
  for await (const entry of Deno.readDir(root)) {
    const path = `${root}/${entry.name}`;
    if ((await Deno.lstat(path)).isSymlink) found.push(path);
    else if (entry.isDirectory) found.push(...(await symlinksUnder(path)));
  }
  return found;
}

async function exists(path: string): Promise<boolean> {
  try {
    await Deno.lstat(path);
    return true;
  } catch {
    return false;
  }
}

// --- Note donnée au pilote -------------------------------------------------------------------------------------------

const pilotChat: ChatInfo = { id: 'c1', project_id: 'p1', system_context: '', sessions: {}, kind: 'pilot' };
const claude: EngineProfile = { id: 'claude-1', tool: 'claude', label: 'Claude 1', ready: true, models: [] };
const gemini: EngineProfile = { id: 'antigravity', tool: 'antigravity', label: 'Gemini', ready: true, models: [] };

const activity = {
  repo: 'a/b',
  defaultBranch: 'main',
  pushedAt: '2026-12-09T09:00:00Z',
  headSha: 'abc1234',
  ci: { state: 'failure', total: 2, pending: 0, failed: [{ name: 'test', url: 'https://github.com/a/b/runs/1' }] },
  commits: [{ sha: 'abc1234def', message: 'Corrige la connexion', author: 'antoine', date: '2026-12-09T08:00:00Z', url: '' }],
  openPulls: [{ number: 12, title: 'Ajoute GitHub', state: 'open', author: 'antoine', date: '2026-12-08T08:00:00Z', url: '' }],
  mergedPulls: [],
  fetchedAt: '2026-12-09T09:59:00Z',
};

function pilotSetup(github: GithubCall, repoUrl = 'https://github.com/a/b') {
  const logs: string[] = [];
  const asked: Record<string, unknown>[] = [];
  const deps = {
    chat: pilotChat,
    profile: claude,
    cwd: '/tmp/espace',
    github: ((body) => (asked.push(body), github(body))) as GithubCall,
    loadRepoUrl: () => Promise.resolve(repoUrl),
    log: (m: string) => logs.push(m),
    now: () => new Date('2026-12-09T10:00:00Z'),
  };
  return { deps, logs, asked };
}

Deno.test('pilotage : code prêt, note en lecture seule avec l’activité, jamais l’adresse temporaire', async () => {
  const synced: unknown[] = [];
  const { deps, logs, asked } = pilotSetup((body) =>
    Promise.resolve(
      body.action === 'activity'
        ? { ok: true, data: { activity } }
        : { ok: true, data: { url: ARCHIVE_URL, branch: 'main', expires_in: 300 } },
    ),
  );
  const note = await preparePilotCode({
    ...deps,
    // Le moteur demande l'archive à la fonction, puis la télécharge : ici on vérifie ce qu'il demande et ce qu'il écrit.
    sync: async (workspace, repo, sd) => {
      synced.push([workspace, repo, await sd.archive()]);
      return { ok: true, syncedAt: Date.parse('2026-12-09T09:58:00Z'), reused: false };
    },
  });
  assert(note);
  assertStringIncludes(note, 'dossier depot/');
  assertStringIncludes(note, 'lecture seule');
  assertStringIncludes(note, 'ni commit ni push');
  assertStringIncludes(note, 'mise à jour il y a 2 min');
  assertStringIncludes(note, 'CI du dernier commit : en échec (test)');
  assertStringIncludes(note, 'abc1234 Corrige la connexion');
  assertStringIncludes(note, '#12 Ajoute GitHub');
  assertEquals(synced, [['/tmp/espace', 'a/b', { url: ARCHIVE_URL, branch: 'main' }]]);
  assertEquals(asked, [{ action: 'activity', repo: 'a/b' }, { action: 'archive', repo: 'a/b' }]);
  // Rien de secret ne passe dans la note ni dans le journal.
  for (const text of [note, ...logs]) {
    assertFalse(text.includes(TEMP_TOKEN));
    assertFalse(text.includes('codeload'));
    assertFalse(text.includes('token='));
  }
  assertEquals(logs, ['↳ Code de a/b récupéré dans depot/']);
});

Deno.test('pilotage : rien à dire hors pilotage, hors Claude Code, ou sans dépôt GitHub', async () => {
  const github: GithubCall = () => Promise.reject(new Error('ne doit pas être appelé'));
  assertEquals(await preparePilotCode({ ...pilotSetup(github).deps, chat: { ...pilotChat, kind: 'free' } }), null);
  assertEquals(await preparePilotCode({ ...pilotSetup(github).deps, chat: { ...pilotChat, kind: undefined } }), null);
  // Groq et OpenRouter n'ont aucun accès aux fichiers : rien en discussion de pilotage.
  assertEquals(await preparePilotCode({ ...pilotSetup(github).deps, profile: { ...gemini, id: 'groq', tool: 'groq' } }), null);
  assertEquals(await preparePilotCode({ ...pilotSetup(github).deps, chat: { ...pilotChat, project_id: null } }), null);
  for (const url of ['', 'https://gitlab.com/a/b', 'https://github.com/a', 'https://github.com/a/..']) {
    assertEquals(await preparePilotCode(pilotSetup(github, url).deps), null, url);
  }
});

/** Exécute `fn` avec (ou sans) les options de lecture seule d'Antigravity définies sur le serveur. */
async function withAgyReadOnly<T>(value: string | null, fn: () => Promise<T>): Promise<T> {
  const before = Deno.env.get('IA_MASTER_AGY_READONLY_ARGS');
  if (value === null) Deno.env.delete('IA_MASTER_AGY_READONLY_ARGS');
  else Deno.env.set('IA_MASTER_AGY_READONLY_ARGS', value);
  try {
    return await fn();
  } finally {
    if (before === undefined) Deno.env.delete('IA_MASTER_AGY_READONLY_ARGS');
    else Deno.env.set('IA_MASTER_AGY_READONLY_ARGS', before);
  }
}

Deno.test('Gemini sans options de lecture seule du serveur : pas de code, comme avant (défaut sûr)', async () => {
  for (const value of [null, '', '   ']) {
    await withAgyReadOnly(value, async () => {
      const github: GithubCall = () => Promise.reject(new Error('ne doit pas être appelé'));
      const base = pilotSetup(github).deps;
      assertEquals(await preparePilotCode({ ...base, chat: { ...pilotChat, kind: 'master' }, profile: gemini }), MASTER_NO_CODE_ACCESS_NOTE);
      assertEquals(await preparePilotCode({ ...base, profile: gemini }), null);
    });
  }
});

Deno.test('Gemini en Master : même dossier depot/ en lecture seule que Claude, avec la consigne de lecture', () =>
  withAgyReadOnly('--option-de-test', async () => {
  const synced: unknown[] = [];
  const github: GithubCall = (body) =>
    Promise.resolve(
      body.action === 'activity'
        ? { ok: true, data: { activity } }
        : { ok: true, data: { url: ARCHIVE_URL, branch: 'main', expires_in: 300 } },
    );
  const sync = (workspace: string, repo: string) => {
    synced.push([workspace, repo]);
    return Promise.resolve({ ok: true as const, syncedAt: Date.parse('2026-12-09T09:58:00Z'), reused: false });
  };
  const base = { ...pilotSetup(github).deps, chat: { ...pilotChat, kind: 'master' as const }, sync };
  const forClaude = await preparePilotCode(base);
  const forGemini = await preparePilotCode({ ...base, profile: gemini });
  assert(forClaude && forGemini);
  assertEquals(synced, [['/tmp/espace', 'a/b'], ['/tmp/espace', 'a/b']]);
  assertStringIncludes(forGemini, 'dossier depot/');
  assertStringIncludes(forGemini, 'lecture seule');
  assertStringIncludes(forGemini, 'chantiers que tu lances');
  assertStringIncludes(forGemini, GEMINI_CODE_READING_NOTE);
  assertStringIncludes(forGemini, 'n’invente jamais');
  assertFalse(forGemini.includes('Tu ne peux PAS lire'));
  assertEquals(forGemini, `${forClaude}\n${GEMINI_CODE_READING_NOTE}`);
  assertFalse(forClaude.includes(GEMINI_CODE_READING_NOTE));
  // Discussion avec accès au dépôt : Gemini reçoit aussi le code.
  assertStringIncludes((await preparePilotCode({ ...base, chat: pilotChat, profile: gemini })) ?? '', GEMINI_CODE_READING_NOTE);
  // Sans dossier à lire (GitHub non connecté), pas de consigne de lecture.
  const off = await preparePilotCode({
    ...base,
    profile: gemini,
    github: () => Promise.resolve({ ok: false, code: 'not_connected', message: 'GitHub n’est pas connecté.' }),
  });
  assertFalse((off ?? '').includes(GEMINI_CODE_READING_NOTE));
}));

Deno.test('Master sans dépôt relié : il le sait et sait quoi demander à Antoine', async () => {
  const github: GithubCall = () => Promise.reject(new Error('ne doit pas être appelé'));
  const note = await preparePilotCode({ ...pilotSetup(github, '').deps, chat: { ...pilotChat, kind: 'master' } });
  assertEquals(note, MASTER_NO_REPO_NOTE);
  assertStringIncludes(note!, 'carte « GitHub »');
});

Deno.test('pilotage : GitHub pas connecté, connexion expirée, GitHub en panne', async () => {
  for (const code of ['not_connected', 'reconnect']) {
    const { deps, asked } = pilotSetup(() => Promise.resolve({ ok: false, code, message: 'GitHub n’est pas connecté.' }));
    const note = await preparePilotCode({ ...deps, sync: () => Promise.reject(new Error('pas de copie sans connexion')) });
    assertStringIncludes(note ?? '', 'GitHub n’est pas connecté');
    assertStringIncludes(note ?? '', 'Réglages');
    assertFalse((note ?? '').includes('dossier depot'));
    assertEquals(asked.length, 1, 'inutile de demander l’archive');
  }
  const down = pilotSetup(() => Promise.resolve({ ok: false, code: 'github_down', message: 'GitHub ne répond pas.' }));
  const note = await preparePilotCode(down.deps);
  assertStringIncludes(note ?? '', 'GitHub n’a pas répondu');
  assertEquals(down.logs.length, 1);
});

Deno.test('pilotage : code non récupéré, la note le dit sans jeton et garde l’activité', async () => {
  const { deps, logs } = pilotSetup(() => Promise.resolve({ ok: true, data: { activity } }));
  const note = await preparePilotCode({
    ...deps,
    sync: () => Promise.resolve({ ok: false, reason: redact(`échec de ${ARCHIVE_URL}`), staleCopy: true }),
  });
  assert(note);
  assertStringIncludes(note, 'n’a pas pu être récupéré');
  assertStringIncludes(note, 'ancienne copie');
  assertStringIncludes(note, 'Activité GitHub de a/b');
  for (const text of [note, ...logs]) assertFalse(text.includes(TEMP_TOKEN), text);
});

Deno.test('pilotage : l’archive refusée par la fonction (dépôt trop gros) devient « code non récupéré »', async () => {
  const { deps } = pilotSetup((body) =>
    Promise.resolve(
      body.action === 'activity'
        ? { ok: true, data: { activity } }
        : { ok: false, code: 'too_big', message: 'Ce dépôt est trop gros (500 Mo) pour être donné au pilote.' },
    ),
  );
  const note = await preparePilotCode(deps);
  assertStringIncludes(note ?? '', 'trop gros');
  assertStringIncludes(note ?? '', 'travaille sans lui');
});

Deno.test('githubCaller : appelle la fonction « github » avec la session d’Antoine et lit ses erreurs', async () => {
  const calls: unknown[] = [];
  const ok = {
    functions: {
      invoke: (name: string, init: unknown) => (calls.push([name, init]), Promise.resolve({ data: { activity: 1 }, error: null })),
    },
  };
  assertEquals(await githubCaller(ok as never)({ action: 'activity', repo: 'a/b' }), { ok: true, data: { activity: 1 } });
  assertEquals(calls, [['github', { body: { action: 'activity', repo: 'a/b' } }]]);

  const refused = {
    functions: {
      invoke: () =>
        Promise.resolve({
          data: null,
          error: { context: new Response(JSON.stringify({ error: 'Connecte GitHub.', code: 'not_connected' }), { status: 409 }) },
        }),
    },
  };
  assertEquals(await githubCaller(refused as never)({ action: 'repos' }), {
    ok: false,
    code: 'not_connected',
    message: 'Connecte GitHub.',
  });
  const unreachable = { functions: { invoke: () => Promise.resolve({ data: null, error: new Error('Failed to send a request') }) } };
  const reply = await githubCaller(unreachable as never)({ action: 'repos' });
  assert(!reply.ok);
  assertEquals(reply.code, 'network');
});
