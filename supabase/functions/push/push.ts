// Notifications web push : réception des événements de la base (réponse terminée, partie à relire,
// vérification chaque minute) et des demandes de l'app (clé publique, notification de test).
// Les décisions (que dire, qui prévenir, sans doublon) sont dans packages/core ; ici, la base et l'envoi.
//
// Aucun secret à fournir : la paire de clés VAPID est générée au premier appel et rangée dans push_config
// (table réservée au service_role) ; le secret qui authentifie la base est généré par la migration.
import {
  type Database,
  planAlerts,
  type PushMessage,
  replyMessage,
  resolvePrefs,
  reviewMessage,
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

export type PushDeps = {
  db: Db;
  /** Adresse du projet Supabase (SUPABASE_URL). */
  projectUrl: string;
  webPush: WebPush;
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

/** Envoie une notification à tous les appareils d'Antoine (ou à un seul) et retire ceux dont l'abonnement a expiré. */
async function deliver(
  deps: PushDeps,
  config: Config,
  ownerId: string,
  message: PushMessage,
  only?: string,
): Promise<Delivery> {
  const { db } = deps;
  const none: Delivery = { sent: 0, failed: 0, removed: 0, total: 0 };

  if (message.type !== 'test') {
    const { data, error } = await db.from('notification_prefs').select('type, enabled').eq('owner_id', ownerId);
    fail(error);
    if (!resolvePrefs(data)[message.type]) return { ...none, skipped: 'reglage' };
  }

  let query = db.from('push_subscriptions').select('id, endpoint, p256dh, auth_secret').eq('owner_id', ownerId);
  if (only) query = query.eq('endpoint', only);
  const { data: targets, error } = await query;
  fail(error);
  if (targets.length === 0) return none;

  const send = deps.webPush.sender(config.keys, contactFor(deps.projectUrl));
  const payload = JSON.stringify(message);
  const results = await Promise.all(targets.map((t) => send(t, payload).catch((): SendResult => 'failed')));

  const goneIds = targets.filter((_, i) => results[i] === 'gone').map((t) => t.id);
  if (goneIds.length > 0) {
    const { error: deleteError } = await db.from('push_subscriptions').delete().in('id', goneIds);
    fail(deleteError);
  }
  return {
    sent: results.filter((r) => r === 'sent').length,
    failed: results.filter((r) => r === 'failed').length,
    removed: goneIds.length,
    total: targets.length,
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
  if (!chats[0]) return { status: 200, body: { skipped: 'discussion' } };
  const result = await deliver(deps, config, message.owner_id, replyMessage(chats[0], message.content));
  return { status: 200, body: result };
}

async function onReview(deps: PushDeps, config: Config, id: string): Promise<PushResponse> {
  const { db } = deps;
  const { data: tasks, error } = await db
    .from('tasks')
    .select('id, owner_id, project_id, title, status')
    .eq('id', id)
    .limit(1);
  fail(error);
  const task = tasks[0];
  if (!task || task.status !== 'review') return { status: 200, body: { skipped: 'partie' } };
  const { data: projects, error: projectError } = await db
    .from('projects')
    .select('name')
    .eq('id', task.project_id)
    .limit(1);
  fail(projectError);
  const result = await deliver(deps, config, task.owner_id, reviewMessage(task, projects[0]?.name ?? null));
  return { status: 200, body: result };
}

/**
 * Vérification d'un utilisateur : pannes, retours, limites atteintes et remises à zéro.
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

  const changes = planAlerts({
    engines: engines.data,
    readings: readings.data,
    states: Object.fromEntries(states.data.map((s) => [s.key, s.state])),
    now: (deps.now ?? Date.now)(),
  });

  let sent = 0;
  for (const change of changes) {
    const { data: claimed, error } = await db.rpc('claim_notification_state', {
      p_owner: ownerId,
      p_key: change.key,
      p_from: change.from,
      p_to: change.to,
    });
    fail(error);
    if (claimed !== true || !change.message) continue;
    sent += (await deliver(deps, config, ownerId, change.message)).sent;
  }
  return { changes: changes.length, sent };
}

async function onTick(deps: PushDeps, config: Config, ownerId: string | null): Promise<PushResponse> {
  let owners: string[];
  if (ownerId) {
    owners = [ownerId];
  } else {
    const { data, error } = await deps.db.from('push_subscriptions').select('owner_id');
    fail(error);
    owners = [...new Set(data.map((s) => s.owner_id))];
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
    const result = await deliver(deps, config, userId, testMessage(), endpoint);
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
  if (event.type === 'tick') return onTick(deps, config, text(event.owner_id, 64));
  return { status: 400, body: { error: 'Événement inconnu.' } };
}

export function handlePush(deps: PushDeps, request: PushRequest): Promise<PushResponse> {
  return request.mode === 'user'
    ? handleUser(deps, request.userId, request.body)
    : handleInternal(deps, request.secret, request.body);
}
