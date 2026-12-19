// Lance les vrais adaptateurs sur de faux outils (scripts) : arguments, entrée, variables, flux.
import type { EngineProfile } from '@ia-master/core';
import { assertEquals, assertStringIncludes } from 'jsr:@std/assert@1';

import { detectAntigravity, detectClaude } from '../src/detect.ts';
import type { ToolEvent } from '../src/events.ts';
import { createToolRunner, runOfficialTool } from '../src/runners.ts';
import { antigravityArgs, antigravityReadOnlyArgs, antigravityWorkerArgs, antigravityWorkerReady } from '../src/tools/antigravity.ts';

const here = new URL('.', import.meta.url).pathname;
const home = Deno.makeTempDirSync();
const log = `${home}/log.txt`;
Deno.env.set('IA_MASTER_HOME', home);
Deno.env.set('IA_MASTER_CLAUDE_CMD', `${here}fixtures/fake-claude.sh`);
Deno.env.set('IA_MASTER_AGY_CMD', `${here}fixtures/fake-agy.sh`);
Deno.env.set('FAKE_LOG', log);
Deno.env.set('ANTHROPIC_API_KEY', 'sk-ne-doit-pas-passer');

const claude: EngineProfile = { id: 'claude-2', tool: 'claude', label: 'Claude 2', ready: true, models: [] };
const agy: EngineProfile = { id: 'antigravity', tool: 'antigravity', label: 'Gemini', ready: true, models: [] };

async function run(profile: EngineProfile, extra: Partial<Parameters<typeof runOfficialTool>[0]> = {}) {
  Deno.writeTextFileSync(log, '');
  const events: ToolEvent[] = [];
  const r = await runOfficialTool({
    profile,
    model: 'sonnet',
    prompt: 'Bonjour "toi" & 100%',
    systemContext: 'Projet : Test',
    resume: null,
    cwd: `${home}/espace`,
    signal: new AbortController().signal,
    onEvent: (e) => events.push(e),
    ...extra,
  });
  return { r, events, log: Deno.readTextFileSync(log) };
}

Deno.test('Claude : message par l’entrée standard, compte séparé, jamais de clé API', async () => {
  const { r, events, log } = await run(claude);
  assertEquals(r, {});
  assertStringIncludes(log, 'PROMPT:Bonjour "toi" & 100%');
  assertStringIncludes(log, `CONFIG:${home}/comptes/claude-2`);
  assertStringIncludes(log, 'APIKEY:absente');
  assertStringIncludes(log, '--model sonnet');
  assertStringIncludes(log, '--permission-mode dontAsk');
  assertStringIncludes(log, 'SYSTEM:Tu discutes avec Antoine dans IA Master');
  assertStringIncludes(log, 'Projet : Test');
  assertEquals(events.filter((e) => e.kind === 'delta').map((e) => e.kind === 'delta' && e.text).join(''), 'Bonjour !');
  const final = events.find((e) => e.kind === 'final');
  assertEquals(final?.kind === 'final' && final.text, 'Bonjour !');
  // La limite d'abonnement lue dans la sortie de l'outil arrive comme un évènement « limit ».
  assertEquals(events.find((e) => e.kind === 'limit'), {
    kind: 'limit',
    window: 'five_hour',
    status: 'allowed',
    usedPct: 30,
    resetsAt: '2026-12-09T11:00:00.000Z',
  });
  // Le fichier de contexte temporaire est supprimé.
  assertEquals([...Deno.readDirSync(`${home}/espace`)].filter((f) => f.name.startsWith('.ia-master')).length, 0);
});

Deno.test('Claude : niveau de réflexion transmis seulement s’il est demandé et valide', async () => {
  assertStringIncludes((await run(claude)).log, 'EFFORT:aucun');
  assertStringIncludes((await run(claude, { effort: 'high' })).log, 'EFFORT:high');
  assertStringIncludes((await run(claude, { effort: 'extreme' })).log, 'EFFORT:aucun');
});

Deno.test('Claude : reprise de session et session introuvable', async () => {
  const ok = await run(claude, { resume: 'sess-123' });
  assertStringIncludes(ok.log, '--resume sess-123');
  const lost = await run(claude, { resume: 'perdue' });
  const final = lost.events.find((e) => e.kind === 'final');
  assertEquals(final?.kind === 'final' && final.error, 'SESSION_INTROUVABLE');
});

Deno.test('Claude : arrêt pendant la réponse', async () => {
  Deno.env.set('FAKE_SLEEP', '5');
  const ctrl = new AbortController();
  const started = Date.now();
  setTimeout(() => ctrl.abort(), 300);
  await run(claude, { signal: ctrl.signal });
  Deno.env.delete('FAKE_SLEEP');
  assertEquals(Date.now() - started < 2500, true, 'le processus est arrêté sans attendre la fin');
});

Deno.test('Antigravity : contexte joint au message, flux et conversation', async () => {
  const { r, events, log } = await run(agy, { model: 'gemini-4-hydrogen' });
  assertEquals(r, {});
  assertStringIncludes(log, '--output-format stream-json');
  assertStringIncludes(log, '--model gemini-4-hydrogen');
  assertStringIncludes(log, 'Projet : Test');
  assertEquals(events.filter((e) => e.kind === 'delta').map((e) => e.kind === 'delta' && e.text).join(''), 'Salut Antoine');
  assertEquals(events.some((e) => e.kind === 'session' && e.id === 'conv-9'), true);
});

Deno.test('Antigravity : long message passé par un fichier', async () => {
  const { log } = await run(agy, { prompt: 'x'.repeat(7000), resume: 'conv-9', model: null });
  assertStringIncludes(log, 'Lis le fichier message-ia-master.md');
  assertStringIncludes(log, '--conversation conv-9');
  assertStringIncludes(log, `FILE:`);
  assertEquals(log.includes('--model'), false);
});

Deno.test('Antigravity : options de lecture seule du serveur ajoutées au lancement, absentes si non configurées', async () => {
  assertEquals(antigravityReadOnlyArgs(undefined), []);
  assertEquals(antigravityReadOnlyArgs('  --option-a   b '), ['--option-a', 'b']);
  Deno.env.set('IA_MASTER_AGY_READONLY_ARGS', '--option-a b');
  try {
    assertStringIncludes((await run(agy)).log, '--option-a b');
  } finally {
    Deno.env.delete('IA_MASTER_AGY_READONLY_ARGS');
  }
  assertEquals((await run(agy)).log.includes('--option-a'), false);
});

Deno.test('Antigravity : options d’écriture des chantiers lues du serveur, jamais devinées', () => {
  assertEquals(antigravityWorkerArgs(undefined), []);
  assertEquals(antigravityWorkerReady(undefined), false);
  assertEquals(antigravityWorkerReady('   '), false);
  assertEquals(antigravityWorkerArgs(' --w1   v '), ['--w1', 'v']);
  assertEquals(antigravityWorkerReady('--w1 v'), true);
  const args = antigravityArgs({ prompt: 'p', model: null, conversation: null, readOnlyArgs: ['--ro'], workerArgs: ['--w1'] });
  assertEquals(args.includes('--w1'), true);
  assertEquals(args.includes('--ro'), false);
  assertEquals(args.includes('85m'), true);
});

Deno.test('Antigravity : un chantier est refusé tant que le serveur ne l’a pas activé (IA_MASTER_AGY_WORKER_ARGS)', async () => {
  const { r, log } = await run(agy, { mode: 'worker', model: null });
  assertEquals(log, '', 'agy n’est pas lancé');
  assertStringIncludes(r.error ?? '', 'IA_MASTER_AGY_WORKER_ARGS');
});

Deno.test('Antigravity : chantier lancé avec les options d’écriture, l’environnement propre, le contexte et la reprise', async () => {
  Deno.env.set('IA_MASTER_AGY_WORKER_ARGS', '--w1 v');
  Deno.env.set('IA_MASTER_AGY_READONLY_ARGS', '--ro');
  Deno.mkdirSync(`${home}/espace`, { recursive: true });
  try {
    const { r, events } = await run(agy, { mode: 'worker', model: null, resume: 'conv-9', systemContext: 'Tu es Gemini et tu travailles sur un chantier' });
    const log = Deno.readTextFileSync(`${home}/agy-log.txt`);
    assertEquals(r, {});
    assertStringIncludes(log, '--w1 v');
    assertStringIncludes(log, '--conversation conv-9');
    assertStringIncludes(log, 'Tu es Gemini et tu travailles sur un chantier');
    assertEquals(log.includes('--ro'), false, 'jamais les options de lecture seule en chantier');
    assertStringIncludes(log, 'APIKEY:absente');
    assertEquals(events.some((e) => e.kind === 'final'), true);
  } finally {
    Deno.env.delete('IA_MASTER_AGY_WORKER_ARGS');
    Deno.env.delete('IA_MASTER_AGY_READONLY_ARGS');
  }
});

Deno.test('Détection : comptes connectés ou non', async () => {
  const c = await detectClaude({ id: 'claude-1', label: 'Claude (compte 1)' });
  assertEquals(c.ready, true);
  assertEquals(c.label, 'Claude (compte 1) · antoine@example.com');
  Deno.env.set('FAKE_LOGGED_OUT', '1');
  assertEquals((await detectClaude({ id: 'claude-1', label: 'C' })).ready, false);
  const a = await detectAntigravity();
  assertEquals(a.ready, false);
  assertStringIncludes(a.detail ?? '', 'Compte Google');
  Deno.env.delete('FAKE_LOGGED_OUT');
  const ok = await detectAntigravity();
  assertEquals(ok.ready, true);
  assertEquals(ok.models.map((m) => m.id), ['', 'gemini-4-hydrogen', 'gemini-3.8-flash']);
});

Deno.test('navigateur : donné au Master et aux chantiers seulement (ses outils coûtent des jetons)', async () => {
  const dir = `${home}/chantier-navigateur`;
  Deno.mkdirSync(`${dir}/code`, { recursive: true });
  Deno.env.set('IA_MASTER_CLAUDE_CMD', `${here}fixtures/fake-claude-env.sh`);
  try {
    const browser = { enable: () => {}, ensure: () => Promise.resolve(null), mcpConfigFile: () => '/outils/navigateur/mcp.json' };
    const run = createToolRunner(() => Promise.resolve([]), browser);
    for (const withBrowser of [true, false]) {
      await run({
        profile: claude,
        model: 'opus',
        prompt: 'Regarde le site',
        systemContext: null,
        resume: null,
        cwd: `${dir}/code`,
        browser: withBrowser,
        signal: new AbortController().signal,
        onEvent: () => {},
      });
      const args = Deno.readTextFileSync(`${dir}/args-dump.txt`);
      assertEquals(args.includes('--mcp-config /outils/navigateur/mcp.json --strict-mcp-config'), withBrowser);
      assertEquals(args.includes('mcp__navigateur'), withBrowser);
    }
  } finally {
    Deno.env.set('IA_MASTER_CLAUDE_CMD', `${here}fixtures/fake-claude.sh`);
  }
});

Deno.test('session de travail d’un chantier : environnement propre, permissions limitées, contexte hors du clone', async () => {
  const dir = `${home}/chantier-env`;
  Deno.mkdirSync(`${dir}/code`, { recursive: true });
  Deno.env.set('IA_MASTER_CLAUDE_CMD', `${here}fixtures/fake-claude-env.sh`);
  const secrets: Record<string, string> = {
    IA_MASTER_TROUSSEAU: 'trousseau-secret-du-serveur',
    GITHUB_TOKEN: 'gho_jeton_du_serveur_0123456789abcdef',
    GH_TOKEN: 'gho_autre_jeton_0123456789abcdef',
    IA_MASTER_SUPABASE_KEY: 'sb_publishable_xxx',
    SUPABASE_SERVICE_ROLE_KEY: 'service-role-secret',
  };
  for (const [k, v] of Object.entries(secrets)) Deno.env.set(k, v);
  try {
    const events: ToolEvent[] = [];
    // Outils simulés : aucun test ne doit déclencher une vraie installation sur une machine sans Node.
    const runWorker = createToolRunner(() => Promise.resolve(['/outils/node/bin', '/outils/deno/bin']));
    const r = await runWorker({
      profile: claude,
      model: 'sonnet',
      effort: 'medium',
      prompt: 'Fais le travail',
      systemContext: 'Contexte du chantier : ne pousse pas.',
      resume: null,
      cwd: `${dir}/code`,
      mode: 'worker',
      signal: new AbortController().signal,
      onEvent: (e) => events.push(e),
    });
    assertEquals(r, {});
    assertEquals(events.some((e) => e.kind === 'final'), true);

    const env = Deno.readTextFileSync(`${dir}/env-dump.txt`);
    for (const [k, v] of Object.entries(secrets)) {
      assertEquals(env.includes(k + '='), false, `${k} ne doit pas passer`);
      assertEquals(env.includes(v), false);
    }
    assertEquals(env.includes('ANTHROPIC_API_KEY'), false);
    assertStringIncludes(env, `CLAUDE_CONFIG_DIR=${home}/comptes/claude-2`);
    assertStringIncludes(env, 'CLAUDE_CODE_EFFORT_LEVEL=medium');
    assertStringIncludes(env, 'PATH=/outils/node/bin:/outils/deno/bin:');
    assertStringIncludes(env, 'NPM_CONFIG_UPDATE_NOTIFIER=false');
    assertStringIncludes(env, 'DENO_NO_UPDATE_CHECK=1');
    assertStringIncludes(env, 'CLAUDE_CODE_AUTO_COMPACT_WINDOW=150000\n');
    for (const role of ['AUTHOR', 'COMMITTER']) {
      assertStringIncludes(env, `GIT_${role}_NAME=IA Master`);
      assertStringIncludes(env, `GIT_${role}_EMAIL=ia-master@users.noreply.github.com`);
    }

    const args = Deno.readTextFileSync(`${dir}/args-dump.txt`);
    assertStringIncludes(args, '--permission-mode dontAsk');
    assertStringIncludes(args, '--model sonnet');
    assertStringIncludes(args, '--allowedTools Read,Edit,Write');
    assertStringIncludes(args, 'Bash(git commit:*)');
    assertStringIncludes(args, '--disallowedTools WebFetch,WebSearch,Task,Agent,Bash(git push:*)');
    assertEquals(args.includes(',Agent,Bash(git status'), false, 'pas de sous-agents permis');
    assertStringIncludes(env, 'CLAUDE_CODE_DISABLE_ADVISOR_TOOL=1');
    assertEquals(args.includes('--tools '), false, 'pas de liste d’outils restreinte (les règles font foi)');

    // Le contexte est donné à Claude Code, mais écrit à côté du clone (jamais dedans : il serait committé), puis supprimé.
    assertStringIncludes(Deno.readTextFileSync(`${dir}/system-dump.txt`), 'ne pousse pas');
    assertStringIncludes(Deno.readTextFileSync(`${dir}/ls-dump.txt`), '.ia-master-contexte-');
    assertEquals([...Deno.readDirSync(`${dir}/code`)].length, 0);
    assertEquals([...Deno.readDirSync(dir)].filter((f) => f.name.startsWith('.ia-master-contexte')).length, 0);
  } finally {
    for (const k of Object.keys(secrets)) Deno.env.delete(k);
    Deno.env.set('IA_MASTER_CLAUDE_CMD', `${here}fixtures/fake-claude.sh`);
  }
});

Deno.test('discussion : la session reste en lecture seule (outils limités, pas d’écriture)', async () => {
  const { log } = await run(claude);
  assertStringIncludes(log, '--tools WebSearch,WebFetch,Read,Glob,Grep');
  assertEquals(log.includes('Bash('), false);
  assertEquals(log.includes('Edit'), false);
});

Deno.test('discussion : aucune identité git ajoutée à l’environnement', async () => {
  const dir = `${home}/discussion-env`;
  const names = ['GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL'];
  // L'environnement d'une discussion n'est pas nettoyé : on écarte ce que la machine de test définirait déjà.
  const before = names.map((n) => [n, Deno.env.get(n)] as const);
  names.forEach((n) => Deno.env.delete(n));
  Deno.env.set('IA_MASTER_CLAUDE_CMD', `${here}fixtures/fake-claude-env.sh`);
  try {
    await run(claude, { cwd: `${dir}/espace` });
    const env = Deno.readTextFileSync(`${dir}/env-dump.txt`);
    for (const n of names) assertEquals(env.includes(`${n}=`), false, `${n} réservé aux chantiers`);
    assertStringIncludes(env, 'CLAUDE_CODE_AUTO_COMPACT_WINDOW=200000\n');
  } finally {
    Deno.env.set('IA_MASTER_CLAUDE_CMD', `${here}fixtures/fake-claude.sh`);
    for (const [n, v] of before) if (v !== undefined) Deno.env.set(n, v);
  }
});
