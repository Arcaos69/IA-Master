// Git des chantiers, avec le VRAI git : dépôt « distant » local, et un faux serveur HTTP pour voir l'en-tête envoyé.
// Le jeton (faux) ne doit apparaître ni dans la configuration du dépôt, ni sur le disque, ni dans une sortie.
import { assert, assertEquals, assertFalse, assertRejects, assertStringIncludes } from 'jsr:@std/assert@1';

import {
  authArgs,
  authHeader,
  cloneForChantier,
  commitAll,
  commitsAhead,
  conflictLeftovers,
  createGit,
  defaultCommit,
  diffStat,
  diffText,
  fetchDefault,
  findSecrets,
  mergeDefault,
  pushBranch,
} from '../src/git.ts';
import { filesContaining, makeRemote, sh } from './helpers.ts';

const TOKEN = 'gho_SENTINELJETONGIT0123456789abcdefABCDEF';
const B64 = btoa(`x-access-token:${TOKEN}`);
const BRANCH = 'ia-master/3f9a1c2b-connexion';

function setup() {
  const root = Deno.makeTempDirSync({ prefix: 'ia-git-' });
  const home = `${root}/home`;
  Deno.mkdirSync(home);
  return { root, home, git: createGit(home), clean: () => Deno.removeSync(root, { recursive: true }) };
}

Deno.test('authArgs : en-tête Basic placé avant la sous-commande, sans assistant d’identifiants', () => {
  assertEquals(authHeader('abc'), `Authorization: Basic ${btoa('x-access-token:abc')}`);
  assertEquals(authArgs('abc'), ['-c', 'credential.helper=', '-c', `http.extraheader=Authorization: Basic ${btoa('x-access-token:abc')}`]);
});

Deno.test('clone, commit, poussée : la branche du chantier arrive sur le « distant », le jeton ne touche jamais le disque', async () => {
  const t = setup();
  try {
    const remote = await makeRemote(t.root);
    const dir = `${t.root}/code`;
    await cloneForChantier(t.git, { remote, dir, defaultBranch: 'main', branch: BRANCH, token: TOKEN, parent: t.root });
    assertEquals((await sh(dir, 'rev-parse', '--abbrev-ref', 'HEAD')).trim(), BRANCH);

    // Rien à committer : pas de commit.
    assertFalse(await commitAll(t.git, dir, 'Vide'));
    assertEquals(await commitsAhead(t.git, dir, 'main'), 0);

    Deno.writeTextFileSync(`${dir}/connexion.ts`, 'export const connexion = true;\n');
    Deno.writeTextFileSync(`${dir}/README.md`, '# Projet\n\nConnexion ajoutée.\n');
    assert(await commitAll(t.git, dir, 'Écran de connexion\n\nChantier 3f9a1c2b'));
    assertEquals(await commitsAhead(t.git, dir, 'main'), 1);
    const stat = await diffStat(t.git, dir, 'main');
    assertStringIncludes(stat, 'connexion.ts');
    assertStringIncludes(stat, 'README.md');
    assertStringIncludes(await diffText(t.git, dir, 'main'), '+export const connexion = true;');
    // L'auteur du commit n'est pas un vrai compte.
    assertEquals((await sh(dir, 'log', '-1', '--format=%an <%ae>')).trim(), 'IA Master <ia-master@users.noreply.github.com>');

    await pushBranch(t.git, dir, BRANCH, TOKEN);
    assertStringIncludes(await sh(remote, 'branch', '--list', BRANCH), BRANCH);
    assertEquals((await sh(remote, 'rev-parse', 'main')).trim(), (await sh(dir, 'rev-parse', 'origin/main')).trim(), 'main intacte');

    // Ce qui compte : le jeton n'est écrit nulle part (ni configuration, ni objets, ni fichiers d'identifiants).
    assertEquals(filesContaining(t.root, [TOKEN, B64]), []);
    assertFalse((await sh(dir, 'config', '--list', '--show-origin')).includes(TOKEN));
    const config = Deno.readTextFileSync(`${dir}/.git/config`);
    assertFalse(config.includes('extraheader'));
    assertFalse(config.includes('credential'));
    assertEquals((await sh(dir, 'config', '--get', 'remote.origin.url')).trim(), remote, 'adresse du dépôt sans identifiants');
    // Le dossier « personnel » de git reste vide : aucun fichier d'identifiants créé.
    assertEquals([...Deno.readDirSync(`${t.home}/git-home`)].map((e) => e.name), []);
  } finally {
    t.clean();
  }
});

Deno.test('pushBranch : seulement les branches ia-master/…, jamais main', async () => {
  const t = setup();
  try {
    const remote = await makeRemote(t.root);
    const dir = `${t.root}/code`;
    await cloneForChantier(t.git, { remote, dir, defaultBranch: 'main', branch: BRANCH, token: TOKEN, parent: t.root });
    for (const branch of ['main', 'master', 'ia-master/', 'feature/x', 'ia-master/zz-x', `${BRANCH}; rm -rf /`, '--force']) {
      await assertRejects(() => pushBranch(t.git, dir, branch, TOKEN), Error, 'ia-master');
    }
    await assertRejects(
      () => cloneForChantier(t.git, { remote, dir: `${t.root}/autre`, defaultBranch: 'main', branch: 'main', token: TOKEN, parent: t.root }),
      Error,
      'invalide',
    );
  } finally {
    t.clean();
  }
});

Deno.test('fetchDefault : met origin/<défaut> à jour (pour fusionner la branche par défaut en local), échec toléré', async () => {
  const t = setup();
  try {
    const remote = await makeRemote(t.root);
    const dir = `${t.root}/code`;
    await cloneForChantier(t.git, { remote, dir, defaultBranch: 'main', branch: BRANCH, token: TOKEN, parent: t.root });
    // Quelqu'un fait avancer main pendant que le chantier travaille.
    const other = `${t.root}/autre`;
    await sh(t.root, 'clone', remote, other);
    Deno.writeTextFileSync(`${other}/nouveau.md`, 'x\n');
    await sh(other, 'add', '-A');
    await sh(other, 'commit', '-m', 'Avance');
    await sh(other, 'push', 'origin', 'main');
    const before = (await sh(dir, 'rev-parse', 'origin/main')).trim();
    assert(await fetchDefault(t.git, dir, 'main', TOKEN));
    assert((await sh(dir, 'rev-parse', 'origin/main')).trim() !== before);
    assertFalse(await fetchDefault(t.git, dir, 'inexistante', TOKEN));
    assertEquals(filesContaining(t.root + '/code', [TOKEN, B64]), []);
  } finally {
    t.clean();
  }
});

Deno.test('defaultCommit : commit court de origin/<défaut>, présent dès le clone, null sinon', async () => {
  const t = setup();
  try {
    const remote = await makeRemote(t.root);
    const dir = `${t.root}/code`;
    await cloneForChantier(t.git, { remote, dir, defaultBranch: 'main', branch: BRANCH, token: TOKEN, parent: t.root });
    const expected = (await sh(dir, 'rev-parse', '--short', 'origin/main')).trim();
    assertEquals(await defaultCommit(t.git, dir, 'main'), expected);
    assertEquals(await defaultCommit(t.git, dir, 'inexistante'), null);
    // diffStat et diffText s'appuient sur origin/<défaut> : utilisables juste après le clone.
    assertEquals(await diffStat(t.git, dir, 'main'), '');
  } finally {
    t.clean();
  }
});

/** Un chantier cloné, et de quoi faire avancer main sur le « distant » (puis le récupérer). */
async function setupMerge(t: ReturnType<typeof setup>) {
  const remote = await makeRemote(t.root);
  const dir = `${t.root}/code`;
  await cloneForChantier(t.git, { remote, dir, defaultBranch: 'main', branch: BRANCH, token: TOKEN, parent: t.root });
  const other = `${t.root}/autre`;
  await sh(t.root, 'clone', remote, other);
  const advanceMain = async (file: string, content: string) => {
    Deno.writeTextFileSync(`${other}/${file}`, content);
    await sh(other, 'add', '-A');
    await sh(other, 'commit', '-m', `Avance ${file}`);
    await sh(other, 'push', 'origin', 'main');
    assert(await fetchDefault(t.git, dir, 'main', TOKEN));
  };
  return { dir, advanceMain };
}

const parents = async (dir: string) => (await sh(dir, 'log', '-1', '--format=%P')).trim().split(' ').length;

Deno.test('mergeDefault : à jour, puis fusion propre avec un commit du moteur', async () => {
  const t = setup();
  try {
    const { dir, advanceMain } = await setupMerge(t);
    assertEquals(await mergeDefault(t.git, dir, 'main'), { status: 'up_to_date' });
    Deno.writeTextFileSync(`${dir}/chantier.ts`, 'export {};\n');
    await commitAll(t.git, dir, 'Travail');
    await advanceMain('nouveau.md', 'x\n');
    assertEquals(await mergeDefault(t.git, dir, 'main'), { status: 'merged' });
    assertEquals(await parents(dir), 2);
    assertEquals((await sh(dir, 'log', '-1', '--format=%an <%ae>')).trim(), 'IA Master <ia-master@users.noreply.github.com>');
    assertEquals(await conflictLeftovers(t.git, dir, 'main'), []);
    assertEquals((await mergeDefault(t.git, dir, 'inexistante')).status, 'skipped');
  } finally {
    t.clean();
  }
});

Deno.test('mergeDefault : conflit laissé en cours, signalé tant qu’il reste des marqueurs, terminé par commitAll', async () => {
  const t = setup();
  try {
    const { dir, advanceMain } = await setupMerge(t);
    Deno.writeTextFileSync(`${dir}/README.md`, '# Chantier\n');
    await commitAll(t.git, dir, 'Travail');
    await advanceMain('README.md', '# Main\n');
    assertEquals(await mergeDefault(t.git, dir, 'main'), { status: 'conflict', files: ['README.md'] });
    assertStringIncludes(Deno.readTextFileSync(`${dir}/README.md`), '<'.repeat(7));
    // Un 2e passage ne relance pas de fusion : il retrouve celle en cours.
    assertEquals(await mergeDefault(t.git, dir, 'main'), { status: 'conflict', files: ['README.md'] });
    assertEquals(await conflictLeftovers(t.git, dir, 'main'), ['README.md']);

    // « git add » sans avoir retiré les marqueurs : toujours bloqué.
    await sh(dir, 'add', 'README.md');
    assertEquals(await conflictLeftovers(t.git, dir, 'main'), ['README.md']);
    assertEquals(await mergeDefault(t.git, dir, 'main'), { status: 'conflict', files: [] });

    // Résolu entièrement « de notre côté » : aucun changement visible, mais la fusion doit quand même se terminer.
    Deno.writeTextFileSync(`${dir}/README.md`, '# Chantier\n');
    assertEquals(await conflictLeftovers(t.git, dir, 'main'), []);
    assert(await commitAll(t.git, dir, 'Fin de la fusion'));
    assertEquals(await parents(dir), 2);
    assertEquals(await mergeDefault(t.git, dir, 'main'), { status: 'up_to_date' });
  } finally {
    t.clean();
  }
});

Deno.test('conflictLeftovers : marqueurs dans un nouveau fichier ; les espaces en fin de ligne ne comptent pas', async () => {
  const t = setup();
  try {
    const { dir } = await setupMerge(t);
    Deno.writeTextFileSync(`${dir}/espaces.ts`, 'const a = 1;   \n');
    assertEquals(await conflictLeftovers(t.git, dir, 'main'), []);
    for (const [i, marker] of [`${'<'.repeat(7)} HEAD`, '='.repeat(7), `${'>'.repeat(7)} origin/main`].entries()) {
      Deno.writeTextFileSync(`${dir}/reste-${i}.ts`, `a\n${marker}\nb\n`);
    }
    assertEquals((await conflictLeftovers(t.git, dir, 'main')).sort(), ['reste-0.ts', 'reste-1.ts', 'reste-2.ts']);
  } finally {
    t.clean();
  }
});

Deno.test('en-tête réellement envoyé à GitHub : Basic x-access-token, jamais dans l’adresse ni sur le disque', async () => {
  const t = setup();
  const seen: { url: string; authorization: string | null }[] = [];
  const server = Deno.serve({ hostname: '127.0.0.1', port: 0, onListen: () => {} }, (req) => {
    seen.push({ url: req.url, authorization: req.headers.get('authorization') });
    return new Response('Not Found', { status: 404 });
  });
  try {
    const port = (server.addr as Deno.NetAddr).port;
    const remote = `http://127.0.0.1:${port}/antoine/recettes.git`;
    const err = await assertRejects(() =>
      cloneForChantier(t.git, { remote, dir: `${t.root}/code`, defaultBranch: 'main', branch: BRANCH, token: TOKEN, parent: t.root })
    );
    assert(seen.length > 0, 'git a contacté le serveur');
    assertStringIncludes(seen[0].url, '/antoine/recettes.git/info/refs');
    assertEquals(seen[0].authorization, `Basic ${B64}`);
    assertFalse(seen[0].url.includes(TOKEN), 'jamais le jeton dans l’adresse');
    assertFalse(String((err as Error).message).includes(TOKEN));
    assertFalse(String((err as Error).message).includes(B64));
    assertEquals(filesContaining(t.root, [TOKEN, B64]), []);
  } finally {
    await server.shutdown();
    t.clean();
  }
});

Deno.test('sorties de git : le jeton est masqué même si git le répète (arguments, erreurs)', async () => {
  const root = Deno.makeTempDirSync({ prefix: 'ia-git-echo-' });
  const shim = `${root}/git-echo.sh`;
  // Faux git qui répète tout ce qu'il reçoit, sur les deux sorties, puis échoue.
  Deno.writeTextFileSync(shim, '#!/usr/bin/env bash\necho "OUT $*"\necho "ERR $* ${HOME}" >&2\nexit 3\n');
  Deno.chmodSync(shim, 0o755);
  Deno.env.set('IA_MASTER_GIT_CMD', shim);
  try {
    const git = createGit(root);
    const r = await git(['push', 'origin', 'HEAD'], { token: TOKEN });
    assertEquals(r.code, 3);
    for (const text of [r.stdout, r.stderr]) {
      assertFalse(text.includes(TOKEN));
      assertFalse(text.includes(B64));
      assertStringIncludes(text, '***');
    }
    assertStringIncludes(r.stdout, 'http.extraheader=Authorization: Basic ***');
    // Environnement propre : le dossier personnel de git est le sien, pas celui de l'utilisateur.
    assertStringIncludes(r.stderr, `${root}/git-home`);
  } finally {
    Deno.env.delete('IA_MASTER_GIT_CMD');
    Deno.removeSync(root, { recursive: true });
  }
});

Deno.test('environnement de git : ni clés du moteur ni trousseau, seulement le nécessaire', async () => {
  const root = Deno.makeTempDirSync({ prefix: 'ia-git-env-' });
  const shim = `${root}/git-env.sh`;
  Deno.writeTextFileSync(shim, '#!/usr/bin/env bash\nenv\n');
  Deno.chmodSync(shim, 0o755);
  Deno.env.set('IA_MASTER_GIT_CMD', shim);
  Deno.env.set('IA_MASTER_TROUSSEAU', 'secret-du-trousseau');
  Deno.env.set('GITHUB_TOKEN', 'gho_autre_jeton_du_serveur_0123456789');
  Deno.env.set('ANTHROPIC_API_KEY', 'sk-ant-pas-pour-git-0123456789');
  try {
    const r = await createGit(root)(['status']);
    const names = r.stdout.split('\n').map((l) => l.split('=')[0]);
    for (const secret of ['IA_MASTER_TROUSSEAU', 'GITHUB_TOKEN', 'ANTHROPIC_API_KEY']) assertFalse(names.includes(secret), secret);
    assertFalse(r.stdout.includes('secret-du-trousseau'));
    assert(names.includes('PATH'));
    assertStringIncludes(r.stdout, 'GIT_TERMINAL_PROMPT=0');
    assertStringIncludes(r.stdout, 'GIT_CONFIG_NOSYSTEM=1');
  } finally {
    for (const k of ['IA_MASTER_GIT_CMD', 'IA_MASTER_TROUSSEAU', 'GITHUB_TOKEN', 'ANTHROPIC_API_KEY']) Deno.env.delete(k);
    Deno.removeSync(root, { recursive: true });
  }
});

Deno.test('diffText : le diff n’est pas masqué (sinon un secret ne serait jamais détecté), les autres sorties le sont', async () => {
  const t = setup();
  try {
    const remote = await makeRemote(t.root);
    const dir = `${t.root}/code`;
    await cloneForChantier(t.git, { remote, dir, defaultBranch: 'main', branch: BRANCH, token: TOKEN, parent: t.root });
    const leaked = `ghp_${'a1B2c3D4e5'.repeat(4)}`;
    Deno.writeTextFileSync(`${dir}/.env`, `TOKEN=${leaked}\n`);
    await commitAll(t.git, dir, 'Ajoute un secret par erreur');
    const diff = await diffText(t.git, dir, 'main');
    assertStringIncludes(diff, leaked);
    assertEquals(findSecrets(diff), ['un jeton GitHub']);
    // Le résumé, lui, ne montre jamais de contenu ; une commande ordinaire est masquée.
    assertFalse((await t.git(['diff', '--no-color', 'origin/main...HEAD'], { cwd: dir })).stdout.includes(leaked));
  } finally {
    t.clean();
  }
});

Deno.test('commitAll : les dossiers de construction non suivis sont écartés et journalisés, jamais un fichier déjà suivi', async () => {
  const t = setup();
  try {
    const remote = await makeRemote(t.root);
    const dir = `${t.root}/code`;
    await cloneForChantier(t.git, { remote, dir, defaultBranch: 'main', branch: BRANCH, token: TOKEN, parent: t.root });
    const write = (path: string, text = 'x\n') => {
      Deno.mkdirSync(`${dir}/${path.slice(0, path.lastIndexOf('/') + 1)}`, { recursive: true });
      Deno.writeTextFileSync(`${dir}/${path}`, text);
    };
    // Un dossier « build » déjà suivi est un vrai dossier du projet.
    write('scripts/build/suivi.ts', 'un\n');
    await sh(dir, 'add', '-A');
    await sh(dir, 'commit', '-m', 'Dossier suivi');

    const junk = ['apps/app/dist-analyse/a b.js', 'apps/app/dist-analyse/sous/b.js', 'dist/c.js', 'coverage/d.info', 'node_modules/e/index.js'];
    for (const path of junk) write(path);
    const kept = ['scripts/build/suivi.ts', 'scripts/build/nouveau.ts', 'src/distance/f.ts', 'src/build.ts', 'docs/coverage'];
    write('scripts/build/suivi.ts', 'deux\n');
    for (const path of kept.slice(1)) write(path);

    const logs: string[] = [];
    assertEquals(await conflictLeftovers(t.git, dir, 'main'), []);
    assert(await commitAll(t.git, dir, 'Travail', (m: string) => logs.push(m)));
    const committed = (await sh(dir, 'show', '--name-only', '--format=', 'HEAD')).split('\n').filter(Boolean).sort();
    assertEquals(committed, [...kept].sort());
    assertEquals(logs.length, 1);
    assertStringIncludes(logs[0], 'apps/app/dist-analyse (2 fichiers)');
    assertStringIncludes(logs[0], 'node_modules (1 fichier)');

    // Il ne reste que des fichiers écartés : pas de commit, pas d'erreur.
    assertFalse(await commitAll(t.git, dir, 'Vide'));
  } finally {
    t.clean();
  }
});

Deno.test('findSecrets : jetons, clés et clés privées ajoutés dans le diff, jamais les lignes retirées ni le contexte', () => {
  const diff = [
    '--- a/.env',
    '+++ b/.env',
    '@@ -1,3 +1,6 @@',
    ' GARDE=ok',
    '-ANCIEN=gho_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789',
    `+TOKEN=ghp_${'a1B2c3D4e5'.repeat(4)}`,
    '+ANTHROPIC=sk-ant-api03-abcdefghijklmnopqrstuvwxyz',
    '+-----BEGIN OPENSSH PRIVATE KEY-----',
    '+aws=AKIAABCDEFGHIJKLMNOP',
    '+rien = "d’inquiétant"',
  ].join('\n');
  assertEquals(findSecrets(diff).sort(), ['une clé AWS', 'une clé Anthropic', 'une clé privée', 'un jeton GitHub'].sort());
  assertEquals(findSecrets('+++ b/x\n-gho_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789\n+const a = 1;'), []);
  assertEquals(findSecrets(''), []);
});
