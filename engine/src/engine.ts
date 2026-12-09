// Boucle du moteur : présence, réservation des réponses à produire, arrêt à la demande.
import { ATTACHMENTS_BUCKET, buildMasterStateNote, type ChatMessage, type EngineProfile } from '@ia-master/core';

import { BUILD_INFO } from './build-info.ts';
import { supabaseChantierStore } from './chantier-store.ts';
import { createChantierManager } from './chantiers.ts';
import { chantierDir, dataDir, type EngineConfig, saveConfig, workspaceDir } from './config.ts';
import { githubCaller, preparePilotCode } from './depot.ts';
import { createGit } from './git.ts';
import { type ChatInfo, type JobStore, processJob, type ToolRunner } from './job.ts';
import { runMasterActions } from './master-actions.ts';
import type { Db } from './supabase.ts';

const HEARTBEAT_MS = 30_000;
const POLL_MS = 10_000;
const REDETECT_MS = 10 * 60_000;
/** Réponses en parallèle (1 sur les petites machines : réglé par le lanceur du serveur). */
const MAX_PARALLEL = Math.max(1, Number(Deno.env.get('IA_MASTER_PARALLELE') ?? '2') || 2);

export function supabaseStore(db: Db, engineId: string): JobStore {
  return {
    async loadChat(chatId) {
      const { data, error } = await db
        .from('chats')
        .select('id, project_id, system_context, sessions, effort, kind')
        .eq('id', chatId)
        .single();
      if (error) throw new Error(`Discussion illisible : ${error.message}`);
      return data as ChatInfo;
    },
    async loadHistory(chatId) {
      const { data, error } = await db
        .from('chat_messages')
        .select('*')
        .eq('chat_id', chatId)
        .in('status', ['done', 'pending', 'running'])
        .order('created_at')
        .limit(400);
      if (error) throw new Error(`Historique illisible : ${error.message}`);
      return data ?? [];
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
          { ...q, engine_id: engineId, source: 'officiel', measured_at: new Date().toISOString() },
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

export type EngineHandle = { stop: () => Promise<void> };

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

  const store = supabaseStore(db, engineId);
  const github = githubCaller(db);
  const loadRepoUrl = async (projectId: string) => {
    const { data } = await db.from('projects').select('repo_url').eq('id', projectId).single();
    return data?.repo_url ?? '';
  };

  // Les chantiers : file à 2, sessions de travail, rapports, fusion. Le Master les pilote par des blocs d'action.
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
    maxParallel: MAX_PARALLEL,
  });
  const actionDeps = { store: chantierStore, manager, github, engineId, log };
  const masterNote = async (chat: ChatInfo): Promise<string | null> => {
    if (!chat.project_id) return null;
    const project = await chantierStore.project(chat.project_id);
    if (!project) return null;
    const [chantiers, notes] = await Promise.all([chantierStore.projectTasks(chat.project_id), chantierStore.notes(chat.project_id)]);
    return buildMasterStateNote({ project, chantiers, notes });
  };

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
            workspace: (c) => workspaceDir(c.project_id ?? c.id),
            pilotCode: (chat, profile, cwd) => preparePilotCode({ chat, profile, cwd, github, loadRepoUrl, log }),
            masterNote,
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

  return {
    async stop() {
      stopped = true;
      timers.forEach(clearInterval);
      for (const ctrl of running.values()) ctrl.abort();
      await manager.stop();
      await db.removeChannel(channel);
      // Hors ligne tout de suite dans l'app, sans attendre l'expiration de la présence.
      await db.from('engines').update({ last_seen_at: new Date(0).toISOString() }).eq('id', engineId);
    },
  };
}
