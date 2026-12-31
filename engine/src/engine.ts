// Boucle du moteur : présence, réservation des réponses à produire, arrêt à la demande.
import { ATTACHMENTS_BUCKET, buildMasterStateNote, createWeekPace, effectiveSwitchSettings, parallelChantiers, type ChatMessage, type EngineProfile, type QuotaReading } from '@ia-master/core';

import { BUILD_INFO } from './build-info.ts';
import { supabaseChantierStore } from './chantier-store.ts';
import { createChantierManager } from './chantiers.ts';
import { chantierDir, dataDir, type EngineConfig, saveConfig, workspaceDir } from './config.ts';
import { githubCaller, preparePilotCode } from './depot.ts';
import { createGit } from './git.ts';
import { type ChatInfo, type JobStore, processJob, type ToolRunner } from './job.ts';
import { type ClaudeUsage, createClaudeUsage } from './claude-usage.ts';
import { createClaudeWake } from './claude-wake.ts';
import { createFocusSource } from './focus.ts';
import { runMasterActions } from './master-actions.ts';
import type { QuotaWrite } from './quotas.ts';
import { createSlotsPublisher, machineLoad } from './places.ts';
import { createRelaunch, startResumes, supabaseResumeStore } from './resumes.ts';
import { claudeBusy } from './runners.ts';
import { engineIsFree } from './auto-update.ts';
import type { Db } from './supabase.ts';
import { startTranscriptions } from './transcription.ts';

const HEARTBEAT_MS = 30_000;
const POLL_MS = 10_000;
const REDETECT_MS = 10 * 60_000;
/** Messages relus à chaque réponse : buildPrompt et workerTranscript coupent déjà par taille (MAX_TRANSCRIPT). */
export const HISTORY_LIMIT = 400;
/** Réponses en parallèle (1 sur les petites machines : réglé par le lanceur du serveur). */
const MAX_PARALLEL = Math.max(1, Number(Deno.env.get('IA_MASTER_PARALLELE') ?? '2') || 2);

/** Une mesure de la machine, ou null si elle n'est pas possible ici. */
function measure(read: () => number): number | null {
  try {
    return read();
  } catch {
    return null;
  }
}

/** Maximum de chantiers en même temps sur cette machine (IA_MASTER_CHANTIERS le fixe), à part des réponses de discussion. */
export const MAX_CHANTIERS = parallelChantiers({
  memoryBytes: measure(() => Deno.systemMemoryInfo().total),
  cpus: measure(() => navigator.hardwareConcurrency),
  forced: Deno.env.get('IA_MASTER_CHANTIERS'),
  replies: Deno.env.get('IA_MASTER_PARALLELE'),
});

/** `mergeQuota` : complète une mesure avant son enregistrement (le pourcentage relevé ne doit pas être effacé par un évènement sans pourcentage). */
export function supabaseStore(db: Db, engineId: string, mergeQuota: (q: QuotaWrite) => QuotaWrite = (q) => q): JobStore {
  return {
    async loadChat(chatId) {
      const { data, error } = await db
        .from('chats')
        .select('id, project_id, system_context, sessions, effort, kind, task_id')
        .eq('id', chatId)
        .single();
      if (error) throw new Error(`Discussion illisible : ${error.message}`);
      return data as ChatInfo;
    },
    async loadHistory(chatId) {
      // Les messages les PLUS RÉCENTS (tri décroissant puis limite), remis dans l'ordre croissant : trier dans l'autre sens
      // donnait les 400 plus anciens, et une longue discussion ne voyait plus rien de ce qui s'y ajoutait.
      const statuses = ['done', 'pending', 'running'] as const;
      const { data, error } = await db
        .from('chat_messages')
        .select('*')
        .eq('chat_id', chatId)
        .in('status', statuses)
        .order('created_at', { ascending: false })
        .limit(HISTORY_LIMIT);
      if (error) throw new Error(`Historique illisible : ${error.message}`);
      const rows = (data ?? []).reverse();
      if (rows.length < HISTORY_LIMIT) return rows;
      // Historique tronqué : la mission d'un chantier (son premier message) doit rester visible (workerTranscript).
      const { data: chat } = await db.from('chats').select('kind').eq('id', chatId).single();
      if (chat?.kind !== 'worker') return rows;
      const { data: first, error: firstError } = await db
        .from('chat_messages')
        .select('*')
        .eq('chat_id', chatId)
        .eq('role', 'user')
        .in('status', statuses)
        .order('created_at')
        .limit(1);
      if (firstError) throw new Error(`Historique illisible : ${firstError.message}`);
      return first?.[0] && !rows.some((m) => m.id === first[0].id) ? [first[0], ...rows] : rows;
    },
    async updateMessage(id, patch) {
      const { error } = await db.from('chat_messages').update(patch).eq('id', id);
      if (error) throw new Error(error.message);
    },
    async saveSession(chatId, profileId, session) {
      const { data } = await db.from('chats').select('sessions').eq('id', chatId).single();
      const sessions = { ...((data?.sessions as Record<string, string>) ?? {}), [profileId]: session };
      await db.from('chats').update({ sessions }).eq('id', chatId);
    },
    async saveQuota(q) {
      // Une ligne par compte et par fenêtre : la mesure la plus récente remplace la précédente.
      const { error } = await db
        .from('quota_readings')
        .upsert(
          { ...mergeQuota(q), engine_id: engineId, source: 'officiel', measured_at: new Date().toISOString() },
          { onConflict: 'owner_id,profile_id,window' },
        );
      if (error) throw new Error(`Quota non enregistré : ${error.message}`);
    },
    async downloadAttachment(path) {
      const { data, error } = await db.storage.from(ATTACHMENTS_BUCKET).download(path);
      if (error || !data) throw new Error(error?.message ?? 'fichier introuvable');
      return new Uint8Array(await data.arrayBuffer());
    },
  };
}

export async function registerEngine(
  db: Db,
  cfg: EngineConfig,
  profiles: EngineProfile[],
  kind: 'pc' | 'server' = 'pc',
): Promise<string> {
  const platform = `${Deno.build.os} ${Deno.build.arch}`;
  if (cfg.engineId) {
    const { data } = await db
      .from('engines')
      .update({ name: cfg.engineName, platform, version: BUILD_INFO.version, profiles, kind })
      .eq('id', cfg.engineId)
      .select('id');
    if (data && data.length > 0) return cfg.engineId;
  }
  const { data, error } = await db
    .from('engines')
    .insert({ name: cfg.engineName, platform, version: BUILD_INFO.version, profiles, kind })
    .select('id')
    .single();
  if (error) throw new Error(`Impossible d’enregistrer ce PC dans IA Master : ${error.message}`);
  cfg.engineId = data.id;
  saveConfig(cfg);
  return data.id;
}

export type EngineHandle = {
  stop: () => Promise<void>;
  /** Enregistre une mesure de quota en gardant le pourcentage déjà relevé (pour le « hello » du matin). */
  saveQuota: (q: QuotaWrite) => Promise<void>;
  /** Rien ne tourne (chantier, réponse de chat, commande) : le serveur peut se redémarrer sans rien casser. */
  isFree: () => Promise<boolean>;
};

export function startEngine(o: {
  db: Db;
  engineId: string;
  profiles: () => EngineProfile[];
  redetect: () => Promise<EngineProfile[]>;
  runTool: ToolRunner;
  log: (msg: string) => void;
  /** pc : un ordinateur d'Antoine. server : le serveur toujours allumé (il prend les chantiers en priorité). */
  kind?: 'pc' | 'server';
}): EngineHandle {
  const { db, engineId, log } = o;
  const running = new Map<string, AbortController>();
  let stopped = false;
  let claiming = false;

  // Pourcentage réel de chaque compte Claude (toutes les 5 min et avant un lancement) ; les évènements « limit » de
  // Claude Code ne l'effacent pas.
  let usage: ClaudeUsage | undefined;
  const store = supabaseStore(db, engineId, (q) => usage?.merge(q) ?? q);
  // Jeton expiré faute d'utilisation : Claude Code est « réveillé » pour le renouveler (jamais pendant un travail).
  usage = createClaudeUsage({
    profiles: o.profiles,
    save: store.saveQuota,
    log,
    wake: createClaudeWake({ save: store.saveQuota, log }),
    busy: claudeBusy,
  });
  // Fin de semaine : la marge gardée suit la plus forte hausse de la jauge semaine vue entre deux lectures.
  const weekPace = createWeekPace();
  // Seuils de bascule du moment : ceux de la mesure, ou 100 % partout tant que le mode Urgence dure (lu par quotas()).
  const switchSettings = () => effectiveSwitchSettings(focusSource.urgence(), Date.now(), weekPace.settings());
  const quotas = async (): Promise<QuotaReading[]> => {
    const { data, error } = await db.from('quota_readings').select('*').eq('tool', 'claude');
    if (error) throw new Error(`Quotas illisibles : ${error.message}`);
    weekPace.observe(data ?? []);
    // Chaque décision lit les quotas : le mode Urgence est relu en même temps (cache de 30 s).
    await focusSource.get();
    return data ?? [];
  };
  // Modes focus et Urgence : lus dans ai_choices (cache de 30 s) ; une erreur de lecture = mode normal.
  const focusSource = createFocusSource({
    read: async () => {
      const { data, error } = await db.from('ai_choices').select('*').limit(1);
      if (error) throw new Error(error.message);
      return data?.[0] ?? null;
    },
    clear: async (ownerId) => {
      const { error } = await db.from('ai_choices').update({ focus_profile_id: null, focus_until: null }).eq('owner_id', ownerId);
      if (error) throw new Error(error.message);
    },
  });
  const refreshQuotas = async (profileId: string) => void (await usage?.refresh(profileId));
  const resumeStore = supabaseResumeStore(db, engineId);
  const github = githubCaller(db);
  const loadRepoUrl = async (projectId: string) => {
    const { data } = await db.from('projects').select('repo_url').eq('id', projectId).single();
    return data?.repo_url ?? '';
  };

  // Places ouvertes, publiées dans la ligne du moteur. À part de la présence : tant que la base n'a pas la colonne,
  // seul cet envoi échoue (sans bruit) et le moteur continue.
  const publishSlots = createSlotsPublisher((max_chantiers) => db.from('engines').update({ max_chantiers }).eq('id', engineId));

  // Les chantiers : file à MAX_CHANTIERS places au plus, sessions de travail, rapports, fusion. Le Master les pilote par des blocs d'action.
  const chantierStore = supabaseChantierStore(db, engineId);
  const manager = createChantierManager({
    store: chantierStore,
    jobStore: store,
    engineId,
    engineKind: o.kind ?? 'pc',
    profiles: o.profiles,
    runTool: o.runTool,
    github,
    git: createGit(dataDir()),
    remoteUrl: (repo) => `https://github.com/${repo.owner}/${repo.name}.git`,
    chantierDir,
    log,
    maxParallel: MAX_CHANTIERS,
    machineLoad,
    onSlots: (slots) => void publishSlots(slots),
    quotas,
    refreshQuotas,
    switchSettings,
    scheduleResume: resumeStore.schedule,
    focus: focusSource.get,
    endFocus: focusSource.end,
  });
  const actionDeps = { store: chantierStore, manager, github, engineId, log };
  const masterNote = async (chat: ChatInfo): Promise<string | null> => {
    if (!chat.project_id) return null;
    const project = await chantierStore.project(chat.project_id);
    if (!project) return null;
    const [chantiers, notes] = await Promise.all([chantierStore.projectTasks(chat.project_id), chantierStore.notes(chat.project_id)]);
    return buildMasterStateNote({ project, chantiers, notes, slots: await manager.slots() });
  };

  /** Dernière note automatique envoyée dans chaque session du Master (en mémoire : un redémarrage la renvoie, sans risque). */
  const noteMemory = new Map<string, { session: string; note: string }>();

  const claimLoop = async () => {
    if (claiming || stopped) return;
    claiming = true;
    try {
      while (!stopped && running.size < MAX_PARALLEL) {
        const { data, error } = await db.rpc('claim_chat_job', { p_engine_id: engineId });
        if (error) {
          log(`Erreur en cherchant du travail : ${error.message}`);
          break;
        }
        const job = (data as ChatMessage[] | null)?.[0];
        if (!job) break;
        const ctrl = new AbortController();
        running.set(job.id, ctrl);
        const profile = o.profiles().find((p) => p.id === job.profile_id);
        log(`→ Réponse demandée à ${profile?.label ?? job.profile_id}${job.model ? ` (${job.model})` : ''}`);
        processJob(
          job,
          {
            store,
            profiles: o.profiles,
            runTool: o.runTool,
            quotas,
            refreshQuotas,
            switchSettings,
            scheduleResume: resumeStore.schedule,
            focus: focusSource.get,
            endFocus: focusSource.end,
            workspace: (c) => workspaceDir(c.project_id ?? c.id),
            pilotCode: (chat, profile, cwd) => preparePilotCode({ chat, profile, cwd, github, loadRepoUrl, log }),
            masterNote,
            noteMemory,
            afterReply: async (chat, job, text) => {
              if (!chat.project_id) return;
              await runMasterActions(actionDeps, { chatId: chat.id, projectId: chat.project_id, messageId: job.id, text });
            },
          },
          ctrl.signal,
        )
          .then(() => log('✓ Réponse envoyée.'))
          .catch((e) => {
            log(`✗ Échec : ${e instanceof Error ? e.message : e}`);
            return store.updateMessage(job.id, { status: 'error', error: String(e instanceof Error ? e.message : e) }).catch(() => {});
          })
          .finally(() => {
            running.delete(job.id);
            claimLoop();
          });
      }
    } finally {
      claiming = false;
    }
  };

  const channel = db
    .channel(`moteur-${engineId}`)
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'chat_messages', filter: `engine_id=eq.${engineId}` },
      (payload) => {
        const row = payload.new as Partial<ChatMessage> | undefined;
        if (!row?.id) return;
        if (row.status === 'pending') claimLoop();
        if (row.status === 'cancel_requested') {
          const ctrl = running.get(row.id);
          if (ctrl) {
            log('■ Arrêt demandé depuis IA Master.');
            ctrl.abort();
          } else {
            // Réponse pas encore commencée sur ce PC : on la marque arrêtée.
            store.updateMessage(row.id, { status: 'cancelled' }).catch(() => {});
          }
        }
      },
    )
    .subscribe();

  const heartbeat = async () => {
    const { error } = await db
      .from('engines')
      .update({ last_seen_at: new Date().toISOString(), profiles: o.profiles() })
      .eq('id', engineId);
    if (error) log(`Présence non envoyée : ${error.message}`);
    // Rappelé à chaque fois : un envoi qui a échoué est refait (la migration peut arriver après le démarrage).
    else await publishSlots(manager.openSlots());
  };

  const timers = [
    setInterval(heartbeat, HEARTBEAT_MS),
    setInterval(claimLoop, POLL_MS),
    setInterval(async () => {
      await o.redetect();
      await heartbeat();
    }, REDETECT_MS),
  ];
  heartbeat();
  claimLoop();
  manager.start();
  const usageTimer = usage.start();
  const resumes = startResumes({
    store: resumeStore,
    profiles: o.profiles,
    quotas,
    focus: focusSource.get,
    settings: switchSettings,
    relaunch: createRelaunch({ db, store: chantierStore, manager, engineId }),
    log,
  });

  // Voix de l'app Android : à part des réponses et des chantiers, pour répondre en quelques secondes.
  const transcriptions = startTranscriptions({ db, engineId, log });

  return {
    saveQuota: store.saveQuota,
    isFree: () => engineIsFree({ db, engineId, runningIds: manager.runningIds, inFlight: () => running.size }),
    async stop() {
      stopped = true;
      timers.forEach(clearInterval);
      usageTimer.stop();
      resumes.stop();
      await transcriptions.stop();
      for (const ctrl of running.values()) ctrl.abort();
      await manager.stop();
      await db.removeChannel(channel);
      // Hors ligne tout de suite dans l'app, sans attendre l'expiration de la présence.
      await db.from('engines').update({ last_seen_at: new Date(0).toISOString() }).eq('id', engineId);
    },
  };
}
