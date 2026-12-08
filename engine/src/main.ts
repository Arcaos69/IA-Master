// IA Master — moteur local. Fait fonctionner les outils officiels (Claude Code, Antigravity CLI)
// connectés aux abonnements d'Antoine, et relaie les discussions avec l'app IA Master.
//
//   ia-master-moteur            démarre (assistant d'installation au premier lancement)
//   ia-master-moteur comptes    reconfigure les comptes Claude et Google
//   ia-master-moteur connexion  se reconnecte à IA Master
//   ia-master-moteur version    affiche la version
//   ia-master-moteur serveur    mode serveur dans le cloud (sans écran, piloté depuis l'app)
import type { EngineProfile } from '@ia-master/core';

import { BUILD_INFO } from './build-info.ts';
import { loadConfig } from './config.ts';
import { pause, say, time } from './console.ts';
import { detectProfiles } from './detect.ts';
import { registerEngine, startEngine } from './engine.ts';
import { runOfficialTool } from './runners.ts';
import { runServer } from './server.ts';
import { runSetup, signIn } from './setup.ts';
import { createDb, supabaseSettings } from './supabase.ts';

async function main() {
  const command = (Deno.args[0] ?? '').toLowerCase();
  say(`IA Master — moteur local ${BUILD_INFO.version}`);
  if (command === 'version' || command === '--version') return;
  if (command === 'serveur') return await runServer();
  say('Ce programme fait tourner tes IA (Claude, Gemini) sur ce PC, avec tes abonnements.');

  const cfg = loadConfig();
  if (!supabaseSettings(cfg)) {
    say('Ce moteur ne connaît pas l’adresse d’IA Master. Télécharge-le à nouveau depuis la page Réglages.');
    pause();
    Deno.exit(1);
  }
  const db = createDb(cfg);

  const { data } = await db.auth.getSession();
  let user = data.session ? (await db.auth.getUser()).data.user : null;
  if (!user || command === 'connexion') {
    await signIn(db);
    user = (await db.auth.getUser()).data.user;
  }
  say(`Compte IA Master : ${user?.email ?? '?'}`);

  if (!cfg.setupDone || command === 'comptes') await runSetup(cfg);

  say('');
  say('Vérification de tes IA sur ce PC…');
  let profiles: EngineProfile[] = await detectProfiles(cfg);
  for (const p of profiles) say(`  ${p.ready ? '✓' : '✗'} ${p.label}${p.ready ? '' : ` : ${p.detail ?? ''}`}`);
  if (!profiles.some((p) => p.ready)) {
    say('Aucune IA n’est prête. Relance le moteur avec « comptes » ou ferme cette fenêtre et réessaie.');
  }

  const engineId = await registerEngine(db, cfg, profiles);
  const log = (msg: string) => say(`[${time()}] ${msg}`);

  // Réponses laissées en cours par un arrêt brutal du moteur.
  await db
    .from('chat_messages')
    .update({ status: 'error', error: 'Le moteur s’est arrêté pendant la réponse. Renvoie ton message.' })
    .eq('engine_id', engineId)
    .in('status', ['running', 'cancel_requested']);

  const engine = startEngine({
    db,
    engineId,
    profiles: () => profiles,
    redetect: async () => (profiles = await detectProfiles(cfg)),
    runTool: runOfficialTool,
    log,
  });

  say('');
  say('✓ Moteur en ligne. Tu peux discuter avec tes IA depuis IA Master (PC ou téléphone).');
  say('  Laisse cette fenêtre ouverte (tu peux la réduire). Ctrl+C pour arrêter.');

  const stop = async () => {
    say('Arrêt du moteur…');
    await engine.stop().catch(() => {});
    Deno.exit(0);
  };
  Deno.addSignalListener('SIGINT', stop);
  if (Deno.build.os === 'windows') Deno.addSignalListener('SIGBREAK', stop);
  else Deno.addSignalListener('SIGTERM', stop);
}

main().catch((e) => {
  say(`Erreur : ${e instanceof Error ? e.message : e}`);
  if ((Deno.args[0] ?? '').toLowerCase() !== 'serveur') pause();
  Deno.exit(1);
});
