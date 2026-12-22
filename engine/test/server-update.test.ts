// Démarrage du serveur : Claude Code est mis à jour avec `claude update`, sans jamais bloquer le démarrage.
import { assertEquals, assertStringIncludes } from 'jsr:@std/assert@1';

import type { EngineConfig } from '../src/config.ts';
import { installMissingTools } from '../src/server.ts';

const here = new URL('.', import.meta.url).pathname;

/** Copie le faux claude dans un dossier temporaire, avec le droit d'exécution (indépendant du bit git). */
function fakeCopy(): string {
  const copy = `${Deno.makeTempDirSync()}/claude`;
  Deno.copyFileSync(`${here}fixtures/fake-claude-update.sh`, copy);
  Deno.chmodSync(copy, 0o755);
  return copy;
}

function cfg(claude: boolean): EngineConfig {
  return { claudeProfiles: claude ? [{ id: 'claude-1', label: 'Claude' }] : [], antigravity: false } as unknown as EngineConfig;
}

/** Environnement isolé : faux claude, journal des appels, version courante. */
async function withEnv(mode: string, fn: (o: { logFile: string; messages: string[] }) => Promise<void>) {
  const dir = Deno.makeTempDirSync();
  const keys = ['IA_MASTER_CLAUDE_CMD', 'FAKE_LOG', 'FAKE_VERSION_FILE', 'FAKE_UPDATE_MODE'];
  const saved = keys.map((k) => [k, Deno.env.get(k)] as const);
  Deno.writeTextFileSync(`${dir}/version`, '2.1.0\n');
  Deno.env.set('IA_MASTER_CLAUDE_CMD', fakeCopy());
  Deno.env.set('FAKE_LOG', `${dir}/log`);
  Deno.env.set('FAKE_VERSION_FILE', `${dir}/version`);
  Deno.env.set('FAKE_UPDATE_MODE', mode);
  try {
    await fn({ logFile: `${dir}/log`, messages: [] });
  } finally {
    for (const [k, v] of saved) v === undefined ? Deno.env.delete(k) : Deno.env.set(k, v);
  }
}

const calls = (f: string) => {
  try {
    return Deno.readTextFileSync(f);
  } catch {
    return '';
  }
};

Deno.test('serveur : claude présent et compte configuré → claude update lancé, versions journalisées', async () => {
  await withEnv('ok', async (o) => {
    await installMissingTools(cfg(true), (m) => o.messages.push(m));
    assertStringIncludes(calls(o.logFile), 'ARGS:update');
    assertStringIncludes(o.messages.join('\n'), '✓ Claude Code à jour : 2.1.0 → 2.2.0');
  });
});

Deno.test('serveur : déjà à jour → message dédié', async () => {
  await withEnv('same', async (o) => {
    await installMissingTools(cfg(true), (m) => o.messages.push(m));
    assertStringIncludes(o.messages.join('\n'), 'Claude Code déjà à jour (2.1.0)');
  });
});

Deno.test('serveur : sans compte Claude, aucune mise à jour', async () => {
  await withEnv('ok', async (o) => {
    await installMissingTools(cfg(false), (m) => o.messages.push(m));
    assertEquals(calls(o.logFile), '');
    assertEquals(o.messages, []);
  });
});

Deno.test('serveur : échec de la mise à jour → journalisé, le démarrage continue', async () => {
  await withEnv('fail', async (o) => {
    await installMissingTools(cfg(true), (m) => o.messages.push(m));
    assertStringIncludes(o.messages.join('\n'), '✗ Mise à jour de Claude Code échouée : network down');
  });
});

Deno.test('serveur : délai dépassé → journalisé, le démarrage continue', async () => {
  await withEnv('hang', async (o) => {
    await installMissingTools(cfg(true), (m) => o.messages.push(m), 300);
    assertStringIncludes(o.messages.join('\n'), 'délai dépassé');
  });
});

Deno.test('serveur : claude absent → installation (pas de mise à jour), comme avant', async (t) => {
  // resolveCommand regarde aussi /usr/local/bin et /opt/homebrew/bin : un vrai claude là fausserait le test.
  if (['/usr/local/bin/claude', '/opt/homebrew/bin/claude'].some((p) => {
    try {
      return Deno.statSync(p).isFile;
    } catch {
      return false;
    }
  })) {
    await t.step('ignoré : un claude système existe sur cette machine', () => {});
    return;
  }
  const dir = Deno.makeTempDirSync();
  const bin = `${dir}/bin`;
  Deno.mkdirSync(bin);
  // PATH ne contient que ce dossier : on y lie les seules commandes externes du faux installateur (bash, cp).
  for (const tool of ['bash', 'cp']) {
    const real = ['/bin', '/usr/bin'].map((d) => `${d}/${tool}`).find((p) => {
      try {
        return Deno.statSync(p).isFile;
      } catch {
        return false;
      }
    });
    if (!real) throw new Error(`${tool} introuvable dans /bin ou /usr/bin`);
    Deno.symlinkSync(real, `${bin}/${tool}`);
  }
  Deno.mkdirSync(`${dir}/.local/bin`, { recursive: true });
  // Faux curl : l'« installateur » dépose un faux claude dans ~/.local/bin.
  Deno.writeTextFileSync(
    `${bin}/curl`,
    `#!/bin/bash\necho 'cp "${fakeCopy()}" "$HOME/.local/bin/claude"'\n`,
  );
  Deno.chmodSync(`${bin}/curl`, 0o755);
  const keys = ['IA_MASTER_CLAUDE_CMD', 'HOME', 'PATH', 'FAKE_LOG'];
  const saved = keys.map((k) => [k, Deno.env.get(k)] as const);
  Deno.env.delete('IA_MASTER_CLAUDE_CMD');
  Deno.env.set('HOME', dir);
  Deno.env.set('PATH', bin);
  Deno.env.set('FAKE_LOG', `${dir}/log`);
  const messages: string[] = [];
  try {
    await installMissingTools(cfg(true), (m) => messages.push(m));
    assertStringIncludes(messages.join('\n'), 'Installation de claude');
    assertStringIncludes(messages.join('\n'), '✓ claude installé.');
    assertEquals(messages.some((m) => m.includes('Mise à jour')), false);
    assertEquals(calls(`${dir}/log`), '');
  } finally {
    for (const [k, v] of saved) v === undefined ? Deno.env.delete(k) : Deno.env.set(k, v);
  }
});
