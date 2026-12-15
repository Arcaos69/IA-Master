// Notifications web push : réception des événements de la base (réponse terminée, chantier qui attend Antoine,
// rapport de chantier, PR fusionnée, question du Master, vérification chaque minute) et des demandes de l'app
// (clé publique, notification de test).
// Les décisions (que dire, qui prévenir, sans doublon) sont dans packages/core ; ici, la base et l'envoi.
//
// Aucun secret à fournir : la paire de clés VAPID est générée au premier appel et rangée dans push_config
// (table réservée au service_role) ; le secret qui authentifie la base est généré par la migration.
import {
  type Database,
  failedMessage,
  isReactionContent,
  latestQuestion,
  mergedMessage,
  parseMasterBlocks,
  planAlerts,
  planReminders,
  type PushMessage,
  questionMessage,
  replyMessage,
  reportMessage,
  resolvePrefs,
  reviewMessage,
  type StateChange,
  testMessage,
} from '@ia-master/core';
import type { SupabaseClient } from '@supabase/supabase-js';

type Db = SupabaseClient<Database>;

export type VapidKeys = { publicKey: JsonWebKey; privateKey: JsonWebKey };

/** Un appareil abonné, tel qu'il est enregistré. */
export type PushTarget = { id: string; endpoint: string; p256dh: string; auth_secret: string };

/** sent : accepté par le service de notification ; gone : abonnement expiré (404, 410) ; failed : autre échec. */
export type SendResult = 'sent' | 'gone' | 'failed';
export type Sender = (target: PushTarget, payload: string) => Promise<SendResult>;

/** Ce qu'il faut du Web Push (aes128gcm + VAPID) : la vraie bibliothèque dans webpush.ts, un faux dans les tests. */
export type WebPush = {
  generateKeys(): Promise<VapidKeys>;
  /** Clé publique au format attendu par pushManager.subscribe() (base64 « URL »). */
  publicKey(keys: VapidKeys): string;
  sender(keys: VapidKeys, contact: string): Sender;
};

/** Envoi d'une notification à un téléphone Android (jeton FCM) : fcm.ts en vrai, un faux dans les tests. */
export type FcmSend = (token: string, message: PushMessage) => Promise<SendResult>;

export type PushDeps = {
  db: Db;
  /** Adresse du projet Supabase (SUPABASE_URL). */
  projectUrl: string;
  webPush: WebPush;
  /** Absent quand FCM_SERVICE_ACCOUNT n'est pas configuré : les appareils Android sont alors ignorés. */
  fcm?: FcmSend;
  now?: () => number;
};

export type PushRequest =
  | { mode: 'internal'; secret: string | null; body: unknown }
  | { mode: 'user'; userId: string; body: unknown };

export type PushResponse = { status: number; body: Record<string, unknown> };

type Config = { secret: string; keys: VapidKeys; publicKey: string };

function fail(error: { message: string } | null): asserts error is null {
  if (error) throw new Error(error.message);
}

/** Comparaison sans écourter, pour ne rien laisser deviner du secret par le temps de réponse. */
export function sameSecret(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

async function readConfigRow(db: Db) {
  const { data, error } = await db.from('push_config').select('*').eq('id', true).limit(1);
  fail(error);
  return data[0] ?? null;
}

/**
 * Prépare les réglages du push : crée la ligne si elle manque, génère les clés VAPID au tout premier appel
 * (une seule paire, même si deux appels arrivent ensemble), et inscrit l'adresse de cette fonction pour que
 * la base sache où prévenir.
 */
async function ensureConfig(deps: PushDeps): Promise<Config> {
  const { db, webPush } = deps;
  let row = await readConfigRow(db);
  if (!row) {
    await db.from('push_config').insert({ id: true });
    row = await readConfigRow(db);
    if (!row) throw new Error('Réglages du push introuvables.');
  }

  if (!row.vapid_keys) {
    const generated = await webPush.generateKeys();
    const { data, error } = await db
      .from('push_config')
      .update({ vapid_keys: generated, updated_at: new Date().toISOString() })
      .eq('id', true)
      .is('vapid_keys', null)
      .select();
    fail(error);
    // Quelqu'un d'autre a été plus rapide : on garde sa paire.
    if (data.length === 0) {
      row = await readConfigRow(db);
      if (!row?.vapid_keys) throw new Error('Clés VAPID introuvables.');
    } else {
      row = data[0];
    }
  }

  const url = `${deps.projectUrl.replace(/\/+$/, '')}/functions/v1/push`;
  if (row.functions_url !== url) {
    const { error } = await db
      .from('push_config')
      .update({ functions_url: url, updated_at: new Date().toISOString() })
      .eq('id', true);
    fail(error);
  }

  const keys = row.vapid_keys as unknown as VapidKeys;
  return { secret: row.trigger_secret, keys, publicKey: webPush.publicKey(keys) };
}

/** Contact joint aux requêtes VAPID : l'adresse https du projet (le service de notification en exige une). */
function contactFor(projectUrl: string): string {
  return projectUrl.startsWith('https://') ? projectUrl : 'mailto:notifications@ia-master.invalid';
}

type Delivery = { sent: number; failed: number; removed: number; total: number; skipped?: 'reglage' };

async function readPrefs(db: Db, ownerId: string) {
  const { data, error } = await db.from('notification_prefs').select('type, enabled').eq('owner_id', ownerId);
  fail(error);
  return resolvePrefs(data);
}

/** Un seul appareil visé (notification de test) : un navigateur par son adresse, un téléphone Android par son jeton. */
type Only = { endpoint?: string; token?: string };

/**
 * Envoie une notification à tous les appareils d'Antoine (navigateurs et téléphones Android, ou un seul)
 * et retire ceux dont l'abonnement ou le jeton a expiré.
 */
async function deliver(
  deps: PushDeps,
  config: Config,
  ownerId: string,
  message: PushMessage,
  only?: Only,
): Promise<Delivery> {
  const { db } = deps;
  const none: Delivery = { sent: 0, failed: 0, removed: 0, total: 0 };

  if (message.type !== 'test' && !(await readPrefs(db, ownerId))[message.type]) return { ...none, skipped: 'reglage' };

  const results: SendResult[] = [];
  let removed = 0;

  // Navigateurs (web push). Un test visant un téléphone Android n'en touche aucun.
  if (!only?.token) {
    let query = db.from('push_subscriptions').select('id, endpoint, p256dh, auth_secret').eq('owner_id', ownerId);
    if (only?.endpoint) query = query.eq('endpoint', only.endpoint);
    const { data: targets, error } = await query;
    fail(error);
    if (targets.length > 0) {
      const send = deps.webPush.sender(config.keys, contactFor(deps.projectUrl));
      const payload = JSON.stringify(message);
      const sent = await Promise.all(targets.map((t) => send(t, payload).catch((): SendResult => 'failed')));
      const goneIds = targets.filter((_, i) => sent[i] === 'gone').map((t) => t.id);
      if (goneIds.length > 0) {
        const { error: deleteError } = await db.from('push_subscriptions').delete().in('id', goneIds);
        fail(deleteError);
      }
      results.push(...sent);
      removed += goneIds.length;
    }
  }

  // Téléphones Android (FCM) : ignorés sans erreur tant que FCM_SERVICE_ACCOUNT n'est pas configuré.
  const fcm = deps.fcm;
  if (fcm && !only?.endpoint) {
    let query = db.from('fcm_tokens').select('id, token').eq('owner_id', ownerId);
    if (only?.token) query = query.eq('token', only.token);
    const { data: devices, error } = await query;
    fail(error);
    if (devices.length > 0) {
      const sent = await Promise.all(devices.map((d) => fcm(d.token, message).catch((): SendResult => 'failed')));
      const goneIds = devices.filter((_, i) => sent[i] === 'gone').map((d) => d.id);
      if (goneIds.length > 0) {
        const { error: deleteError } = await db.from('fcm_tokens').delete().in('id', goneIds);
        fail(deleteError);
      }
      results.push(...sent);
      removed += goneIds.length;
    }
  }

  if (results.length === 0) return none;
  return {
    sent: results.filter((r) => r === 'sent').length,
    failed: results.filter((r) => r === 'failed').length,
    removed,
    total: results.length,
  };
}

async function onReply(deps: PushDeps, config: Config, id: string): Promise<PushResponse> {
  const { db } = deps;
  const { data: messages, error } = await db
    .from('chat_messages')
    .select('id, owner_id, chat_id, role, status, content')
    .eq('id', id)
    .limit(1);
  fail(error);
  const message = messages[0];
  if (!message || message.role !== 'assistant' || message.status !== 'done') {
    return { status: 200, body: { skipped: 'message' } };
  }
  const { data: chats, error: chatError } = await db
    .from('chats')
    .select('id, title, kind, task_id')
    .eq('id', message.chat_id)
    .limit(1);
  fail(chatError);
  const chat = chats[0];
  if (!chat) return { status: 200, body: { skipped: 'discussion' } };
  // La session de travail d'un chantier n'écrit pas à Antoine : son rapport, lui, a sa propre notification.
  if (chat.kind === 'worker') return { status: 200, body: { skipped: 'session de travail' } };
  if (chat.kind === 'master' && (await answersAutomaticMessage(db, message.chat_id))) {
    // Le Master qui relit un rapport tout seul ne dérange pas : fusion, question ou échec ont leurs notifications.
    return { status: 200, body: { skipped: 'réponse automatique' } };
  }
  // Le Master n'a fait que réagir d'un emoji au message d'Antoine : rien à lire, pas de notification.
  if (chat.kind === 'master' && isReactionContent(message.content)) {
    return { status: 200, body: { skipped: 'réaction' } };
  }
  // Le Master pose une question : seule la notification de la question part (pas de doublon), sauf si « À toi de jouer »
  // est coupé. On lit le texte de la réponse : le moteur n'écrit le résultat des actions qu'après l'avoir terminée.
  if (
    chat.kind === 'master' &&
    parseMasterBlocks(message.content ?? '').some((b) => b.ok && b.block.kind === 'question') &&
    (await readPrefs(db, message.owner_id)).review
  ) {
    return { status: 200, body: { skipped: 'question' } };
  }
  const result = await deliver(deps, config, message.owner_id, replyMessage(chat, message.content));
  return { status: 200, body: result };
}

/** Le dernier message envoyé à cette conversation vient-il du moteur (rapport, information) et non d'Antoine ? */
async function answersAutomaticMessage(db: Db, chatId: string): Promise<boolean> {
  const { data, error } = await db
    .from('chat_messages')
    .select('kind')
    .eq('chat_id', chatId)
    .eq('role', 'user')
    .order('created_at', { ascending: false })
    .limit(1);
  fail(error);
  const kind = data[0]?.kind;
  return kind === 'report' || kind === 'event';
}

async function readTask(db: Db, id: string) {
  const { data, error } = await db
    .from('tasks')
    .select('id, owner_id, project_id, title, status, run_state, attention, pr_number')
    .eq('id', id)
    .limit(1);
  fail(error);
  const task = data[0];
  if (!task) return null;
  const { data: projects, error: projectError } = await db
    .from('projects')
    .select('name')
    .eq('id', task.project_id)
    .limit(1);
  fail(projectError);
  return { task, projectName: projects[0]?.name ?? null };
}

/** Un chantier attend Antoine : échec du travail (« failed »), ou autre motif (fusion refusée…) / ancienne partie. */
async function onReview(deps: PushDeps, config: Config, id: string): Promise<PushResponse> {
  const found = await readTask(deps.db, id);
  if (!found || found.task.status !== 'review') return { status: 200, body: { skipped: 'partie' } };
  const { task, projectName } = found;
  const message = task.run_state === 'failed'
    ? failedMessage(task, task.attention)
    : reviewMessage(task, projectName, task.attention);
  const result = await deliver(deps, config, task.owner_id, message);
  return { status: 200, body: result };
}

async function onMerged(deps: PushDeps, config: Config, id: string): Promise<PushResponse> {
  const found = await readTask(deps.db, id);
  if (!found || found.task.run_state !== 'merged') return { status: 200, body: { skipped: 'chantier' } };
  const result = await deliver(deps, config, found.task.owner_id, mergedMessage(found.task, found.projectName));
  return { status: 200, body: result };
}

/** Rapport de chantier arrivé dans la conversation du Master. */
async function onReport(deps: PushDeps, config: Config, id: string): Promise<PushResponse> {
  const { db } = deps;
  const { data, error } = await db
    .from('chat_messages')
    .select('id, owner_id, kind, chantier_id')
    .eq('id', id)
    .limit(1);
  fail(error);
  const message = data[0];
  if (!message || message.kind !== 'report' || !message.chantier_id) return { status: 200, body: { skipped: 'message' } };
  const found = await readTask(db, message.chantier_id);
  if (!found) return { status: 200, body: { skipped: 'chantier' } };
  const result = await deliver(deps, config, message.owner_id, reportMessage(found.task, found.projectName));
  return { status: 200, body: result };
}

/** Le Master a posé une question (bloc « question » exécuté) : Antoine doit répondre. */
async function onQuestion(deps: PushDeps, config: Config, id: string): Promise<PushResponse> {
  const { db } = deps;
  const { data, error } = await db
    .from('chat_messages')
    .select('id, owner_id, chat_id, role, status, actions')
    .eq('id', id)
    .limit(1);
  fail(error);
  const message = data[0];
  if (!message || message.role !== 'assistant' || message.status !== 'done') {
    return { status: 200, body: { skipped: 'message' } };
  }
  const question = latestQuestion(message.actions);
  if (question === null) return { status: 200, body: { skipped: 'question' } };
  const { data: chats, error: chatError } = await db
    .from('chats')
    .select('kind, project_id')
    .eq('id', message.chat_id)
    .limit(1);
  fail(chatError);
  const chat = chats[0];
  if (!chat || chat.kind !== 'master' || !chat.project_id) return { status: 200, body: { skipped: 'discussion' } };
  const { data: projects, error: projectError } = await db
    .from('projects')
    .select('name')
    .eq('id', chat.project_id)
    .limit(1);
  fail(projectError);
  const result = await deliver(
    deps,
    config,
    message.owner_id,
    questionMessage(question, projects[0]?.name ?? null, chat.project_id),
  );
  return { status: 200, body: result };
}

/** Prend chaque changement en base, puis envoie sa notification s'il y en a une ; renvoie le nombre d'envois. */
async function applyChanges(deps: PushDeps, config: Config, ownerId: string, changes: StateChange[]): Promise<number> {
  let sent = 0;
  for (const change of changes) {
    const { data: claimed, error } = await deps.db.rpc('claim_notification_state', {
      p_owner: ownerId,
      p_key: change.key,
      p_from: change.from,
      p_to: change.to,
    });
    fail(error);
    if (claimed !== true || !change.message) continue;
    sent += (await deliver(deps, config, ownerId, change.message)).sent;
  }
  return sent;
}

/**
 * Vérification d'un utilisateur : pannes, retours, limites atteintes et remises à zéro, puis rappels des questions du
 * Master restées sans réponse.
 * Chaque changement est « pris » en base avant l'envoi : si deux vérifications se chevauchent,
 * une seule envoie. L'état avance même quand le réglage est coupé, pour ne pas rattraper de vieilles alertes.
 */
async function tickOwner(deps: PushDeps, config: Config, ownerId: string): Promise<{ changes: number; sent: number }> {
  const { db } = deps;
  const [engines, readings, states] = await Promise.all([
    db.from('engines').select('*').eq('owner_id', ownerId),
    db.from('quota_readings').select('*').eq('owner_id', ownerId),
    db.from('notification_state').select('key, state').eq('owner_id', ownerId),
  ]);
  fail(engines.error);
  fail(readings.error);
  fail(states.error);

  const memory = Object.fromEntries(states.data.map((s) => [s.key, s.state]));
  const now = (deps.now ?? Date.now)();
  const changes = planAlerts({ engines: engines.data, readings: readings.data, states: memory, now });
  let sent = await applyChanges(deps, config, ownerId, changes);

  // Un souci de lecture ne doit pas priver les autres utilisateurs de leurs alertes : les rappels attendent le prochain tour.
  const questions = await db.from('open_questions').select('*').eq('owner_id', ownerId);
  if (questions.error) {
    console.error(`Rappels des questions : ${questions.error.message}`);
    return { changes: changes.length, sent };
  }
  const reminders = planReminders({ questions: questions.data, states: memory, now });
  sent += await applyChanges(deps, config, ownerId, reminders);
  return { changes: changes.length + reminders.length, sent };
}

async function onTick(deps: PushDeps, config: Config, ownerId: string | null): Promise<PushResponse> {
  let owners: string[];
  if (ownerId) {
    owners = [ownerId];
  } else {
    const { data, error } = await deps.db.from('push_subscriptions').select('owner_id');
    fail(error);
    const ids = data.map((s) => s.owner_id);
    if (deps.fcm) {
      const { data: devices, error: devicesError } = await deps.db.from('fcm_tokens').select('owner_id');
      fail(devicesError);
      ids.push(...devices.map((d) => d.owner_id));
    }
    owners = [...new Set(ids)];
  }
  let changes = 0;
  let sent = 0;
  for (const owner of owners) {
    const r = await tickOwner(deps, config, owner);
    changes += r.changes;
    sent += r.sent;
  }
  return { status: 200, body: { owners: owners.length, changes, sent } };
}

function text(value: unknown, max = 200): string | null {
  return typeof value === 'string' && value.length > 0 && value.length <= max ? value : null;
}

/** Appel de l'app : clé publique pour s'abonner, ou notification de test. */
async function handleUser(deps: PushDeps, userId: string, body: unknown): Promise<PushResponse> {
  const action = (body as { action?: unknown } | null)?.action;
  const config = await ensureConfig(deps);
  if (action === 'key') return { status: 200, body: { publicKey: config.publicKey } };
  if (action === 'test') {
    const endpoint = text((body as { endpoint?: unknown }).endpoint, 2000) ?? undefined;
    const token = text((body as { token?: unknown }).token, 4096) ?? undefined;
    if (token && !deps.fcm) {
      const error = 'Les notifications Android ne sont pas encore prêtes côté serveur.';
      return { status: 503, body: { error, sent: 0, failed: 0, removed: 0, total: 0 } };
    }
    const result = await deliver(deps, config, userId, testMessage(), { endpoint, token });
    if (result.total === 0) {
      const error = 'Cet appareil n’est pas abonné. Active d’abord les notifications.';
      return { status: 404, body: { error, ...result } };
    }
    return { status: 200, body: result };
  }
  return { status: 400, body: { error: 'Action inconnue.' } };
}

/** Appel de la base (pg_net) : le secret partagé fait foi. */
async function handleInternal(deps: PushDeps, secret: string | null, body: unknown): Promise<PushResponse> {
  const denied: PushResponse = { status: 401, body: { error: 'Non autorisé.' } };
  if (!secret) return denied;
  const row = await readConfigRow(deps.db);
  if (!row || !sameSecret(secret, row.trigger_secret)) return denied;

  const config = await ensureConfig(deps);
  const event = (body ?? {}) as { type?: unknown; id?: unknown; owner_id?: unknown };
  if (event.type === 'reply' && text(event.id, 64)) return onReply(deps, config, event.id as string);
  if (event.type === 'review' && text(event.id, 64)) return onReview(deps, config, event.id as string);
  if (event.type === 'report' && text(event.id, 64)) return onReport(deps, config, event.id as string);
  if (event.type === 'merged' && text(event.id, 64)) return onMerged(deps, config, event.id as string);
  if (event.type === 'question' && text(event.id, 64)) return onQuestion(deps, config, event.id as string);
  if (event.type === 'tick') return onTick(deps, config, text(event.owner_id, 64));
  return { status: 400, body: { error: 'Événement inconnu.' } };
}

export function handlePush(deps: PushDeps, request: PushRequest): Promise<PushResponse> {
  return request.mode === 'user'
    ? handleUser(deps, request.userId, request.body)
    : handleInternal(deps, request.secret, request.body);
}
