// Moteur pour le parcours navigateur (e2e/chat.mjs) : se connecte et tourne avec de faux outils.
import { defaultConfig, saveConfig } from '../src/config.ts';
import { detectProfiles } from '../src/detect.ts';
import { registerEngine, startEngine } from '../src/engine.ts';
import { runOfficialTool } from '../src/runners.ts';
import { createDb } from '../src/supabase.ts';

const here = new URL('.', import.meta.url).pathname;
Deno.env.set('IA_MASTER_HOME', Deno.makeTempDirSync());
Deno.env.set('IA_MASTER_SUPABASE_URL', Deno.env.get('SUPABASE_URL')!);
Deno.env.set('IA_MASTER_SUPABASE_KEY', Deno.env.get('SUPABASE_ANON_KEY')!);
Deno.env.set('IA_MASTER_CLAUDE_CMD', `${here}fixtures/fake-claude.sh`);
Deno.env.set('IA_MASTER_AGY_CMD', `${here}fixtures/fake-agy.sh`);
Deno.env.set('FAKE_LOG', `${Deno.makeTempDirSync()}/log.txt`);

const cfg = { ...defaultConfig(), engineName: 'PC-Antoine', setupDone: true, claudeProfiles: [{ id: 'claude-1', label: 'Claude (compte 1)' }] };
saveConfig(cfg);
const db = createDb(cfg);
const { error } = await db.auth.signInWithPassword({
  email: Deno.env.get('IA_MASTER_E2E_EMAIL')!,
  password: Deno.env.get('IA_MASTER_E2E_PASSWORD')!,
});
if (error) throw error;
let profiles = await detectProfiles(cfg);
const engineId = await registerEngine(db, cfg, profiles);
const engine = startEngine({
  db,
  engineId,
  profiles: () => profiles,
  redetect: async () => (profiles = await detectProfiles(cfg)),
  runTool: runOfficialTool,
  log: (m) => console.log(`[moteur] ${m}`),
});
console.log('[moteur] en ligne');
Deno.addSignalListener('SIGINT', async () => {
  await engine.stop();
  Deno.exit(0);
});
