// Assistant de première installation : connexion à IA Master, comptes Claude, compte Google.
import type { EngineProfile } from '@ia-master/core';

import { claudeConfigDir, type EngineConfig, join, saveConfig } from './config.ts';
import { ask, askSecret, say, yes } from './console.ts';
import { detectAntigravity, detectClaude } from './detect.ts';
import { IS_WINDOWS, resolveCommand } from './process.ts';
import type { Db } from './supabase.ts';
import { CLAUDE_ENV_TO_REMOVE } from './tools/claude.ts';

const CLAUDE_INSTALL_PS = 'irm https://claude.ai/install.ps1 | iex';
const AGY_INSTALL_PS = 'irm https://antigravity.google/cli/install.ps1 | iex';

/** Lance un programme dans cette fenêtre (l'utilisateur interagit avec lui), sans que Ctrl+C ferme le moteur. */
async function interactive(command: string, args: string[], env: Record<string, string> = {}, removeEnv: string[] = []) {
  const ignore = () => {};
  try {
    Deno.addSignalListener('SIGINT', ignore);
  } catch {
    // signal non géré sur cette plateforme
  }
  try {
    const fullEnv = { ...Deno.env.toObject(), ...env };
    for (const k of removeEnv) delete fullEnv[k];
    const status = await new Deno.Command(command, {
      args,
      env: fullEnv,
      clearEnv: true,
      stdin: 'inherit',
      stdout: 'inherit',
      stderr: 'inherit',
    }).output();
    return status.code;
  } catch (e) {
    say(`  Impossible de lancer ${command} : ${e instanceof Error ? e.message : e}`);
    return -1;
  } finally {
    try {
      Deno.removeSignalListener('SIGINT', ignore);
    } catch {
      // idem
    }
  }
}

async function installWithPowerShell(name: string, script: string): Promise<void> {
  if (!IS_WINDOWS) {
    say(`  Installe ${name} puis relance le moteur.`);
    return;
  }
  say(`  Installation de ${name} (1 à 2 minutes, sans affichage de progression)…`);
  const code = await interactive('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', script]);
  say(code === 0 ? `  ${name} est installé.` : `  L’installation de ${name} a échoué (code ${code}).`);
}

export async function signIn(db: Db): Promise<void> {
  say('Connexion à IA Master (le même e-mail et mot de passe que sur le site).');
  while (true) {
    const email = ask('  E-mail :');
    const password = await askSecret('  Mot de passe (il ne s’affiche pas) :');
    const { error } = await db.auth.signInWithPassword({ email, password });
    if (!error) {
      say('  Connecté.');
      return;
    }
    say(`  Connexion refusée : ${error.message}. Réessaie.`);
  }
}

function printProfile(p: EngineProfile) {
  say(`  ${p.ready ? '✓' : '✗'} ${p.label}${p.ready ? '' : ` : ${p.detail ?? 'pas prêt'}`}`);
}

async function setupClaude(cfg: EngineConfig): Promise<void> {
  say('');
  say('— Claude —');
  const n = Number.parseInt(ask('Combien de comptes Claude veux-tu utiliser ? (0, 1 ou 2) [2]', '2'), 10);
  const count = Number.isFinite(n) ? Math.max(0, Math.min(3, n)) : 2;
  const previous = cfg.claudeProfiles;
  cfg.claudeProfiles = Array.from({ length: count }, (_, i) => ({
    id: `claude-${i + 1}`,
    label: `Claude (compte ${i + 1})`,
    email: previous[i]?.email,
  }));
  saveConfig(cfg);
  if (count === 0) return;

  if (!resolveCommand('claude')) {
    say('Claude Code (l’outil officiel d’Anthropic) n’est pas encore installé.');
    if (yes('L’installer maintenant ?')) await installWithPowerShell('Claude Code', CLAUDE_INSTALL_PS);
  }
  const claude = resolveCommand('claude');
  if (!claude) {
    say(`  Claude Code introuvable. Installe-le dans PowerShell avec : ${CLAUDE_INSTALL_PS}`);
    return;
  }

  for (const p of cfg.claudeProfiles) {
    let status = await detectClaude(p);
    if (status.ready) {
      printProfile(status);
      if (!yes(`  Garder ce compte pour « ${p.label} » ?`)) status = { ...status, ready: false };
    }
    while (!status.ready) {
      say('');
      say(`Connexion de « ${p.label} ».`);
      p.email = ask(`  Adresse e-mail de ce compte Claude${p.email ? ` [${p.email}]` : ''} :`, p.email ?? '') || undefined;
      saveConfig(cfg);
      say('  Une page va s’ouvrir dans ton navigateur : connecte-toi avec CE compte, puis clique « Autoriser ».');
      say('  Astuce : si le navigateur est déjà connecté à ton autre compte Claude, copie le lien proposé');
      say('  et ouvre-le dans une fenêtre de navigation privée (Ctrl+Maj+N).');
      const args = ['auth', 'login', '--claudeai', ...(p.email ? ['--email', p.email] : [])];
      await interactive(claude.path, args, { CLAUDE_CONFIG_DIR: claudeConfigDir(p.id) }, CLAUDE_ENV_TO_REMOVE);
      status = await detectClaude(p);
      printProfile(status);
      if (!status.ready && !yes('  Réessayer ?')) break;
    }
  }
}

async function setupAntigravity(cfg: EngineConfig): Promise<void> {
  say('');
  say('— Gemini (Google) —');
  cfg.antigravity = yes('Utiliser aussi Gemini avec ton compte Google ?');
  saveConfig(cfg);
  if (!cfg.antigravity) return;

  if (!resolveCommand('agy')) {
    say('Antigravity CLI (l’outil officiel de Google pour Gemini) n’est pas encore installé.');
    if (yes('L’installer maintenant ?')) await installWithPowerShell('Antigravity CLI', AGY_INSTALL_PS);
  }
  const agy = resolveCommand('agy');
  if (!agy) {
    say(`  Antigravity introuvable. Installe-le dans PowerShell avec : ${AGY_INSTALL_PS}`);
    say('  (instructions officielles : https://antigravity.google/docs/install/?tab=cli)');
    return;
  }
  let status = await detectAntigravity();
  while (!status.ready) {
    say('');
    say('Connexion de ton compte Google :');
    say('  1. Antigravity va s’ouvrir ici. Choisis la connexion avec un compte Google personnel.');
    say('  2. Connecte-toi dans la page qui s’ouvre dans ton navigateur.');
    say('  3. Quand Antigravity affiche sa zone de saisie, tape /exit puis Entrée pour revenir ici.');
    await interactive(agy.path, []);
    status = await detectAntigravity();
    printProfile(status);
    if (!status.ready && !yes('  Réessayer ?')) break;
  }
  if (status.ready) printProfile(status);
}

function setupAutostart(): void {
  if (!IS_WINDOWS) return;
  const exe = Deno.execPath();
  if (/deno(\.exe)?$/i.test(exe)) return; // lancé avec deno run (développement)
  say('');
  if (!yes('Démarrer le moteur automatiquement à l’ouverture de Windows ?')) return;
  const startup = join(Deno.env.get('APPDATA') ?? '', 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup');
  try {
    Deno.writeTextFileSync(
      join(startup, 'IA Master - moteur.cmd'),
      `@echo off\r\nstart "IA Master - moteur" /min "${exe}"\r\n`,
    );
    say('  C’est fait : il se lancera (réduit) à chaque démarrage.');
  } catch (e) {
    say(`  Impossible de créer le démarrage automatique : ${e instanceof Error ? e.message : e}`);
  }
}

export async function runSetup(cfg: EngineConfig): Promise<void> {
  say('');
  say('Installation : quelques questions, une seule fois.');
  const name = ask(`Nom de ce PC dans IA Master [${cfg.engineName}] :`, cfg.engineName);
  cfg.engineName = name.slice(0, 80);
  saveConfig(cfg);
  await setupClaude(cfg);
  await setupAntigravity(cfg);
  setupAutostart();
  cfg.setupDone = true;
  saveConfig(cfg);
}
