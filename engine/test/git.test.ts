// Git des chantiers, avec le VRAI git : dépôt « distant » local, et un faux serveur HTTP pour voir l'en-tête envoyé.
// Le jeton (faux) ne doit apparaître ni dans la configuration du dépôt, ni sur le disque, ni dans une sortie.
import { assert, assertEquals, assertFalse, assertRejects, assertStringIncludes } from 'jsr:@std/assert@1';

import {
  authArgs,
  authHeader,
  cloneForChantier,
  commitAll,
  commitsAhead,
  createGit,
  diffStat,
  diffText,
  fetchDefault,
  findSecrets,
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
