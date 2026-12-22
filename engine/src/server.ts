// Mode serveur : le moteur tourne en permanence sur un serveur dans le cloud (Oracle Cloud gratuit),
// sans écran. Il se relie au compte IA Master d'Antoine par un code d'appairage à usage unique,
// installe lui-même les outils officiels, et les comptes se connectent depuis l'app (Réglages).
import type { EngineProfile } from '@ia-master/core';

import { fetchPublishedVersion, fileAutoUpdateState, startAutoUpdate } from './auto-update.ts';
import { BUILD_INFO } from './build-info.ts';
import { type EngineConfig, loadConfig, saveConfig } from './config.ts';
import { say, time } from './console.ts';
import { defaultLoginSpec, defaultLogout, startCommands } from './commands.ts';
import { detectProfiles } from './detect.ts';
import { registerEngine, startEngine } from './engine.ts';
import { fileHelloState, startHello } from './hello.ts';
import { type Resolved, resolveCommand, runTool } from './process.ts';
import { startGeminiUsage } from './quotas.ts';
import { browser } from './navigateur.ts';
import { runOfficialTool } from './runners.ts';
import { createDb, type Db, supabaseSettings } from './supabase.ts';

/** Installateurs officiels (Linux). Vérifiés le 08/12/2026. */
export const INSTALLERS: Record<string, string> = {
  claude: 'curl -fsSL https://claude.ai/install.sh | bash',
  agy: 'curl -fsSL https://antigravity.google/cli/install.sh | bash',
};

export function serverConfig(cfg: EngineConfig, env: (k: string) => string | undefined): EngineConfig {
  const count = Math.min(Math.max(Number(env('IA_MASTER_CLAUDE_COMPTES') ?? '2') || 2, 0), 5);
  const claudeProfiles = Array.from({ length: count }, (_, i) => {
    const id = `claude-${i + 1}`;
    return cfg.claudeProfiles.find((p) => p.id === id) ?? { id, label: `Claude (compte ${i + 1})` };
  });
  return {
    ...cfg,
    engineName: env('IA_MASTER_NOM') || (cfg.engineId ? cfg.engineName : 'Serveur IA (cloud)'),
    claudeProfiles,
    antigravity: env('IA_MASTER_GEMINI') !== 'non',
    setupDone: true,
  };
}

/** Échange le code d'appairage contre une session IA Master (fonction engine-pair). */
export async function pairWithCode(db: Db, cfg: EngineConfig, code: string, fetchImpl: typeof fetch = fetch): Promise<string> {
  const s = supabaseSettings(cfg);
  if (!s) throw new Error('Adresse d’IA Master inconnue.');
  const res = await fetchImpl(`${s.url}/functions/v1/engine-pair`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', apikey: s.key },
    body: JSON.stringify({ code: code.trim() }),
  });
  const body = (await res.json().catch(() => ({}))) as { email?: string; token_hash?: string; error?: string };
  if (!res.ok || !body.token_hash) throw new Error(body.error ?? `Appairage refusé (HTTP ${res.status}).`);
  const { error } = await db.auth.verifyOtp({ token_hash: body.token_hash, type: 'magiclink' });
  if (error) throw new Error(`Appairage refusé : ${error.message}`);
  return body.email ?? '';
}

/** Suivi de l'installation, visible dans Réglages tant que le serveur n'est pas relié. */
export async function reportInstall(cfg: EngineConfig, code: string, text: string, fetchImpl: typeof fetch = fetch) {
  const s = supabaseSettings(cfg);
  if (!s || !code) return;
  const time = new Date().toISOString().slice(11, 16);
  await fetchImpl(`${s.url}/functions/v1/engine-pair`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', apikey: s.key },
    body: JSON.stringify({ code: code.trim(), report: `${time} UTC : ${text}`.slice(0, 4000) }),
  })
    .then((r) => r.body?.cancel())
    .catch(() => {});
}

/** Version de Claude Code (`claude --version` : « 2.1.0 (Claude Code) »), ou null si illisible. */
async function claudeVersion(tool: Resolved): Promise<string | null> {
  try {
    const r = await runTool({ tool, args: ['--version'], timeoutMs: 30_000 });
    return r.code === 0 ? (r.stdout.trim().split(/\s+/)[0] || null) : null;
  } catch {
    return null;
  }
}

export const CLAUDE_UPDATE_TIMEOUT_MS = 3 * 60_000;

/**
 * Met Claude Code à jour avec sa commande officielle (`claude update`), sans shell, dans l'environnement du moteur.
 * Ne lève jamais d'erreur : un échec ou un délai dépassé est seulement journalisé, le moteur démarre quand même.
 */
export async function updateClaudeCode(tool: Resolved, log: (m: string) => void, timeoutMs = CLAUDE_UPDATE_TIMEOUT_MS): Promise<void> {
  try {
    const before = await claudeVersion(tool);
    log('Mise à jour de Claude Code (outil officiel)…');
    const r = await runTool({ tool, args: ['update'], timeoutMs });
    if (r.timedOut) return log(`✗ Mise à jour de Claude Code trop longue (délai dépassé) : on continue sans.`);
    if (r.code !== 0) return log(`✗ Mise à jour de Claude Code échouée : ${(r.stderr || r.stdout).trim().slice(-300)}`);
    const after = await claudeVersion(tool);
    if (before && after && before !== after) log(`✓ Claude Code à jour : ${before} → ${after}`);
    else log(`Claude Code déjà à jour (${after ?? before ?? 'version inconnue'})`);
  } catch (e) {
    log(`✗ Mise à jour de Claude Code impossible : ${(e instanceof Error ? e.message : String(e)).slice(0, 300)}`);
  }
}

export async function installMissingTools(
  cfg: EngineConfig,
  log: (m: string) => void,
  claudeTimeoutMs = CLAUDE_UPDATE_TIMEOUT_MS,
): Promise<void> {
  const wanted = [...(cfg.claudeProfiles.length ? ['claude'] : []), ...(cfg.antigravity ? ['agy'] : [])];
  for (const name of wanted) {
    const found = resolveCommand(name);
    if (found) {
      if (name === 'claude') await updateClaudeCode(found, log, claudeTimeoutMs);
      continue;
    }
    log(`Installation de ${name} (outil officiel)…`);
    const r = await runTool({ tool: { path: '/bin/bash', viaCmd: false }, args: ['-c', INSTALLERS[name]], timeoutMs: 10 * 60_000 });
    log(r.code === 0 && resolveCommand(name) ? `✓ ${name} installé.` : `✗ Installation de ${name} échouée : ${r.stderr.slice(-300)}`);
  }
}

export async function runServer(): Promise<void> {
  const log = (msg: string) => say(`[${time()}] ${msg}`);
  const env = (k: string) => Deno.env.get(k);
  let cfg = serverConfig(loadConfig(), env);
  saveConfig(cfg);
  if (!supabaseSettings(cfg)) throw new Error('Adresse d’IA Master inconnue : programme mal compilé.');
  const db = createDb(cfg);

  const { data } = await db.auth.getSession();
  let user = data.session ? (await db.auth.getUser()).data.user : null;
  if (!user) {
    const code = env('IA_MASTER_CODE_APPAIRAGE');
    if (!code) throw new Error('Pas encore relié à IA Master : il manque le code d’appairage (Réglages → Mon serveur IA).');
    let email = '';
    try {
      email = await pairWithCode(db, cfg, code);
    } catch (e) {
      await reportInstall(cfg, code, `Le moteur démarre mais l’appairage échoue : ${e instanceof Error ? e.message : e}`);
      throw e;
    }
    log(`✓ Relié au compte IA Master ${email}.`);
    user = (await db.auth.getUser()).data.user;
  }
  log(`Compte IA Master : ${user?.email ?? '?'}`);

  await installMissingTools(cfg, log);
  cfg = loadConfig();
  let profiles: EngineProfile[] = await detectProfiles(cfg);
  for (const p of profiles) log(`${p.ready ? '✓' : '✗'} ${p.label}${p.ready ? '' : ` : ${p.detail ?? ''}`}`);

  const engineId = await registerEngine(db, cfg, profiles, 'server');
  await db
    .from('chat_messages')
    .update({ status: 'error', error: 'Le serveur a redémarré pendant la réponse. Renvoie ton message.' })
    .eq('engine_id', engineId)
    .in('status', ['running', 'cancel_requested']);
  await db
    .from('engine_commands')
    .update({ status: 'error', code: null, message: 'Le serveur a redémarré. Recommence.' })
    .eq('engine_id', engineId)
    .in('status', ['running', 'waiting_code', 'code_sent']);

  const redetect = async () => (profiles = await detectProfiles(cfg));
  const engine = startEngine({ db, engineId, profiles: () => profiles, redetect, runTool: runOfficialTool, log, kind: 'server' });
  const commands = startCommands({
    db,
    engineId,
    deps: {
      profiles: () => profiles,
      redetect: async () => {
        const list = await redetect();
        await db.from('engines').update({ profiles: list, last_seen_at: new Date().toISOString() }).eq('id', engineId);
        return list;
      },
      loginSpec: defaultLoginSpec,
      logout: defaultLogout,
      restart: () => setTimeout(() => stop(0), 500),
      log,
    },
  });

  // Quotas : mesures de Gemini toutes les 15 min ; « hello » de 06:00 (lun.-ven., Paris) pour démarrer les fenêtres de 5 h.
  // (Le pourcentage des comptes Claude est relevé toutes les 5 min par le moteur lui-même ; le hello garde ce pourcentage.)
  const saveQuota = engine.saveQuota;
  const gemini = startGeminiUsage({ profiles: () => profiles, save: saveQuota, log });
  const hello = startHello({ profiles: () => profiles, runTool: runOfficialTool, saveQuota, log }, fileHelloState());
  log('✓ Serveur en ligne.');
  // Navigateur des IA : installé en arrière-plan dès le démarrage, pour être prêt à la première demande.
  browser.enable();
  void browser.ensure();

  // Mise à jour automatique : nouveau moteur publié + rien ne tourne = redémarrage ; Claude Code toutes les 6 h.
  const autoUpdate = startAutoUpdate({
    currentVersion: BUILD_INFO.version,
    fetchVersion: () => fetchPublishedVersion(supabaseSettings(cfg)!.url),
    isFree: engine.isFree,
    restart: () => setTimeout(() => stop(0), 500),
    updateClaude: async () => {
      const claude = resolveCommand('claude');
      if (!claude) return false;
      const before = await claudeVersion(claude);
      await updateClaudeCode(claude, log);
      const after = await claudeVersion(claude);
      return !!before && !!after && before !== after;
    },
    redetect: async () => {
      const list = await redetect();
      await db.from('engines').update({ profiles: list, last_seen_at: new Date().toISOString() }).eq('id', engineId);
    },
    state: fileAutoUpdateState(),
    log,
  });

  let stopping = false;
  const stop = async (code = 0) => {
    if (stopping) return;
    stopping = true;
    autoUpdate.stop();
    gemini.stop();
    hello.stop();
    await commands.stop().catch(() => {});
    await engine.stop().catch(() => {});
    Deno.exit(code);
  };
  Deno.addSignalListener('SIGTERM', () => stop(0));
  Deno.addSignalListener('SIGINT', () => stop(0));
}
