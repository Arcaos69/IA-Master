// Tests propres à Windows (lancés sur un PC Windows de GitHub) : vrais .exe et .cmd, chemins avec espaces.
import type { EngineProfile } from '@ia-master/core';
import { assertEquals, assertStringIncludes } from 'jsr:@std/assert@1';

import type { ToolEvent } from '../src/events.ts';
import { runOfficialTool } from '../src/runners.ts';

const isWindows = Deno.build.os === 'windows';

Deno.test({
  name: 'Windows : Claude Code (.exe), dossiers avec espaces, message par l’entrée standard',
  ignore: !isWindows || !Deno.env.get('FAKE_CLAUDE_EXE'),
  fn: async () => {
    const home = `${Deno.makeTempDirSync()}\\Mon Dossier IA`;
    Deno.mkdirSync(home, { recursive: true });
    const log = `${home}\\log.txt`;
    Deno.env.set('IA_MASTER_HOME', home);
    Deno.env.set('FAKE_LOG', log);
    Deno.env.set('IA_MASTER_CLAUDE_CMD', Deno.env.get('FAKE_CLAUDE_EXE')!);
    Deno.env.set('ANTHROPIC_API_KEY', 'sk-ne-doit-pas-passer');
    const events: ToolEvent[] = [];
    const profile: EngineProfile = { id: 'claude-1', tool: 'claude', label: 'C', ready: true, models: [] };
    const r = await runOfficialTool({
      profile,
      model: 'sonnet',
      prompt: 'Bonjour "toi" & 100% ^ <a|b> é',
      systemContext: 'Projet : Test',
      resume: null,
      cwd: `${home}\\espaces\\projet 1`,
      signal: new AbortController().signal,
      onEvent: (e) => events.push(e),
    });
    assertEquals(r, {});
    const text = Deno.readTextFileSync(log);
    assertStringIncludes(text, 'PROMPT:Bonjour "toi" & 100% ^ <a|b> é');
    assertStringIncludes(text, `CONFIG:${home}\\comptes\\claude-1`);
    assertStringIncludes(text, 'APIKEY:absente');
    assertStringIncludes(text, 'SYSTEM:Tu discutes avec Antoine');
    assertEquals(events.some((e) => e.kind === 'final' && e.text === 'Bonjour !'), true);
  },
});

Deno.test({
  name: 'Windows : Antigravity installé en script .cmd, message par fichier',
  ignore: !isWindows,
  fn: async () => {
    const home = `${Deno.makeTempDirSync()}\\Mon Dossier IA`;
    Deno.mkdirSync(home, { recursive: true });
    const log = `${home}\\log.txt`;
    Deno.env.set('FAKE_LOG', log);
    Deno.env.set('IA_MASTER_AGY_CMD', new URL('./fixtures/fake-agy.cmd', import.meta.url).pathname.replace(/^\//, '').replaceAll('/', '\\'));
    const events: ToolEvent[] = [];
    const profile: EngineProfile = { id: 'antigravity', tool: 'antigravity', label: 'G', ready: true, models: [] };
    const r = await runOfficialTool({
      profile,
      model: 'gemini-4-hydrogen',
      prompt: 'Bonjour "toi" & 100% ^ <a|b>',
      systemContext: null,
      resume: 'conv-9',
      cwd: `${home}\\espaces\\projet 1`,
      signal: new AbortController().signal,
      onEvent: (e) => events.push(e),
    });
    assertEquals(r, {});
    const text = Deno.readTextFileSync(log);
    assertStringIncludes(text, 'Lis le fichier message-ia-master.md');
    assertStringIncludes(text, '--model gemini-4-hydrogen');
    assertStringIncludes(text, 'FICHIER-PRESENT');
    assertEquals(events.some((e) => e.kind === 'final' && e.text === 'Salut Antoine'), true);
  },
});
