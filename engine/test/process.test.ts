import { assertEquals } from 'jsr:@std/assert@1';

import { runTool } from '../src/process.ts';

Deno.test('outil : un arrêt demandé avant le lancement ne lance rien', async () => {
  const dir = await Deno.makeTempDir();
  try {
    const marker = `${dir}/lance`;
    const r = await runTool({
      tool: { path: Deno.execPath(), viaCmd: false },
      args: ['eval', `Deno.writeTextFileSync(${JSON.stringify(marker)}, 'x')`],
      signal: AbortSignal.abort(),
    });
    assertEquals(r.aborted, true);
    assertEquals(await Deno.stat(marker).then(() => true, () => false), false);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});
