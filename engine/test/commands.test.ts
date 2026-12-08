// Connexion d'un compte depuis l'app : lien officiel publié, code recopié transmis à l'outil puis effacé.
import type { EngineCommand, EngineProfile } from '@ia-master/core';
import { assert, assertEquals, assertStringIncludes } from 'jsr:@std/assert@1';

import { type CommandPatch, type CommandStore, defaultLoginSpec, processCommand } from '../src/commands.ts';
import { claudeConfigDir } from '../src/config.ts';
import { detectClaude } from '../src/detect.ts';
import { serverConfig } from '../src/server.ts';

const here = new URL('.', import.meta.url).pathname;
const home = Deno.makeTempDirSync();
const log = `${home}/log.txt`;
Deno.env.set('IA_MASTER_HOME', home);
Deno.env.set('IA_MASTER_CLAUDE_CMD', `${here}fixtures/fake-claude.sh`);
Deno.env.set('FAKE_LOG', log);

/** Le faux Claude exige une vraie connexion seulement pendant ces tests (l'environnement est partagé). */
function t(name: string, fn: () => Promise<void> | void) {
  Deno.test(name, async () => {
    Deno.env.set('FAKE_NEED_LOGIN', '1');
    try {
      await fn();
    } finally {
      Deno.env.delete('FAKE_NEED_LOGIN');
    }
  });
}

function memoryStore(cmd: EngineCommand, typedCode: string | null) {
  const row = { ...cmd };
  const history: CommandPatch[] = [];
  const store: CommandStore = {
    claim: async () => {
      if (row.status !== 'pending') return false;
      row.status = 'running';
      return true;
    },
    update: async (_id, patch) => {
      history.push(patch);
      Object.assign(row, patch);
      // Antoine voit le lien, se connecte, recopie le code.
      if (patch.status === 'waiting_code' && typedCode !== null) setTimeout(() => (row.code = typedCode), 50);
      if (patch.status === 'waiting_code' && typedCode === null) setTimeout(() => (row.status = 'cancelled'), 50);
    },
    read: async () => ({ status: row.status, code: row.code }),
  };
  return { row, history, store };
}

function command(kind: EngineCommand['kind'], profile_id = 'claude-1'): EngineCommand {
  return {
    id: crypto.randomUUID(),
    owner_id: 'u',
    engine_id: 'e',
    kind,
    profile_id,
    status: 'pending',
    url: null,
    code: null,
    message: null,
    created_at: '',
    updated_at: '',
  };
}

function deps(store: CommandStore) {
  let profiles: EngineProfile[] = [];
  const restarts: number[] = [];
  return {
    restarts,
    d: {
      store,
      profiles: () => profiles,
      redetect: async () => (profiles = [await detectClaude({ id: 'claude-1', label: 'Claude 1' })]),
      loginSpec: defaultLoginSpec,
      logout: async (id: string) => void Deno.removeSync(`${claudeConfigDir(id)}/.connecte`),
      restart: () => restarts.push(1),
      log: () => {},
      codePollMs: 20,
      loginTimeoutMs: 10_000,
    },
  };
}

t('connexion : lien publié, code transmis à claude auth login puis effacé, compte prêt', async () => {
  Deno.writeTextFileSync(log, '');
  const m = memoryStore(command('login'), 'BON-CODE');
  const { d } = deps(m.store);
  await processCommand(command('login'), { ...d, store: m.store });
  // (la commande passée à processCommand n'est qu'une copie : le magasin fait foi)
  const statuses = m.history.map((h) => h.status);
  assertEquals(statuses, ['waiting_code', 'code_sent', 'done']);
  assertEquals(m.history[0].url, 'https://claude.ai/oauth/authorize?code=true&state=etat123');
  assertEquals(m.history[1].code, null);
  assertEquals(m.row.code, null);
  assertStringIncludes(String(m.row.message), 'connecté');
  const l = Deno.readTextFileSync(log);
  assertStringIncludes(l, 'ARGS:auth login --claudeai');
  assertStringIncludes(l, `CONFIG:${claudeConfigDir('claude-1')}`);
  assertStringIncludes(l, 'BROWSER:/bin/false');
  assertStringIncludes(l, 'CODE:BON-CODE');
});

t('connexion : mauvais code → erreur lisible', async () => {
  const m = memoryStore(command('login', 'claude-1'), 'FAUX');
  Deno.removeSync(claudeConfigDir('claude-1'), { recursive: true });
  const { d } = deps(m.store);
  await processCommand(command('login'), d);
  assertEquals(m.row.status, 'error');
  assertEquals(m.row.code, null);
  assert(m.row.message && m.row.message.length > 0);
});

t('connexion annulée depuis l’app : l’outil est arrêté, rien d’autre', async () => {
  const m = memoryStore(command('login'), null);
  const { d } = deps(m.store);
  const t = Date.now();
  await processCommand(command('login'), d);
  assertEquals(m.row.status, 'cancelled');
  assert(Date.now() - t < 5_000);
});

t('déconnexion, vérification, mise à jour', async () => {
  Deno.mkdirSync(claudeConfigDir('claude-1'), { recursive: true });
  Deno.writeTextFileSync(`${claudeConfigDir('claude-1')}/.connecte`, '');
  const out = memoryStore(command('logout'), null);
  const { d, restarts } = deps(out.store);
  await processCommand(command('logout'), d);
  assertEquals(out.row.status, 'done');
  assertEquals(d.profiles()[0].ready, false);

  const up = memoryStore(command('update'), null);
  await processCommand(command('update'), { ...d, store: up.store });
  assertEquals(up.row.status, 'done');
  assertEquals(restarts.length, 1);

  const taken = memoryStore({ ...command('refresh'), status: 'running' }, null);
  await processCommand(command('refresh'), { ...d, store: taken.store });
  assertEquals(taken.history.length, 0);
});

t('configuration serveur : 2 comptes Claude + Gemini par défaut, réglable', () => {
  const base = { engineName: 'x', claudeProfiles: [], antigravity: false, setupDone: false, auth: {} };
  const c = serverConfig(base, () => undefined);
  assertEquals(c.claudeProfiles.map((p) => p.id), ['claude-1', 'claude-2']);
  assertEquals(c.antigravity, true);
  assertEquals(c.engineName, 'Serveur IA (cloud)');
  const env: Record<string, string> = { IA_MASTER_CLAUDE_COMPTES: '1', IA_MASTER_GEMINI: 'non' };
  const c2 = serverConfig(base, (k) => env[k]);
  assertEquals(c2.claudeProfiles.length, 1);
  assertEquals(c2.antigravity, false);
});
