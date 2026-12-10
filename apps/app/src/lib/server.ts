// Serveur IA dans le cloud : script d'installation (cloud-init) et commandes à distance
// (connexion des comptes Claude et Google via leurs pages officielles).
import {
  buildCloudInit,
  randomKeyringPassword,
  type ApiTool,
  type EngineCommand,
} from '@ia-master/core';

import { supabase } from '@/lib/supabase';

function client() {
  if (!supabase) throw new Error('Supabase n’est pas configuré');
  return supabase;
}

/** Crée un code d'appairage (usage unique, 7 jours) et le script à coller chez l'hébergeur. */
export async function createServerSetup(o: { claudeAccounts: number; gemini: boolean }): Promise<string> {
  const url = process.env.EXPO_PUBLIC_SUPABASE_URL ?? '';
  const publishableKey = process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? '';
  const { data, error } = await client().rpc('create_engine_pairing');
  if (error) throw error;
  return buildCloudInit({
    supabaseUrl: url,
    pairingCode: data,
    keyringPassword: randomKeyringPassword(),
    publishableKey,
    claudeAccounts: o.claudeAccounts,
    gemini: o.gemini,
    name: 'Serveur IA (cloud)',
  });
}

export async function listCommands(engineIds: string[]): Promise<EngineCommand[]> {
  if (engineIds.length === 0) return [];
  const since = new Date(Date.now() - 60 * 60_000).toISOString();
  const { data, error } = await client()
    .from('engine_commands')
    .select('*')
    .in('engine_id', engineIds)
    .gte('created_at', since)
    .order('created_at', { ascending: false });
  if (error) throw error;
  return data;
}

export async function sendCommand(engineId: string, kind: EngineCommand['kind'], profileId: string | null = null) {
  const db = client();
  // Une seule connexion à la fois par compte : les précédentes inachevées sont annulées.
  if (profileId) {
    await db
      .from('engine_commands')
      .update({ status: 'cancelled', code: null })
      .eq('engine_id', engineId)
      .eq('profile_id', profileId)
      .in('status', ['pending', 'running', 'waiting_code']);
  }
  const { error } = await db.from('engine_commands').insert({ engine_id: engineId, kind, profile_id: profileId });
  if (error) throw error;
}

export async function sendLoginCode(commandId: string, code: string) {
  const { error } = await client().from('engine_commands').update({ code: code.trim() }).eq('id', commandId);
  if (error) throw error;
}

const SERVER_OUTDATED = 'Ton serveur n’a pas répondu comme prévu. Clique « Mettre à jour », attends une minute puis recommence.';

/**
 * Ajoute une IA gratuite avec sa clé. La clé n'est écrite dans la commande que lorsque le moteur la demande
 * (« waiting_code » sans lien) : un serveur éteint ou trop ancien ne la reçoit jamais, et le moteur l'efface aussitôt.
 */
export async function addAi(engineId: string, ai: ApiTool, key: string): Promise<void> {
  const db = client();
  const { data: created, error } = await db
    .from('engine_commands')
    .insert({ engine_id: engineId, kind: 'add_ai', profile_id: ai })
    .select('id')
    .single();
  if (error) throw error;
  const id = created.id;

  const waitUntil = async (done: (status: EngineCommand['status']) => boolean, timeoutMs: number) => {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      const { data, error } = await db.from('engine_commands').select('status, url, message').eq('id', id).single();
      if (error) throw error;
      if (done(data.status)) return data;
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    return null;
  };

  try {
    const asked = await waitUntil((s) => s !== 'pending' && s !== 'running', 45_000);
    if (asked?.status !== 'waiting_code' || asked.url) throw new Error(SERVER_OUTDATED);
    const sent = await db.from('engine_commands').update({ code: key.trim() }).eq('id', id).eq('status', 'waiting_code');
    if (sent.error) throw sent.error;
    const result = await waitUntil((s) => s === 'done' || s === 'error', 90_000);
    if (!result) throw new Error('Le serveur met trop de temps à répondre. Clique « Vérifier les comptes ».');
    if (result.status === 'error') throw new Error(result.message ?? 'L’ajout a échoué. Recommence.');
  } catch (e) {
    // Rien ne doit rester en base : la commande inachevée est annulée et la clé effacée.
    await db
      .from('engine_commands')
      .update({ status: 'cancelled', code: null })
      .eq('id', id)
      .in('status', ['pending', 'running', 'waiting_code', 'code_sent']);
    throw e;
  }
}

export async function cancelCommand(commandId: string) {
  const { error } = await client().from('engine_commands').update({ status: 'cancelled', code: null }).eq('id', commandId);
  if (error) throw error;
}

export function watchCommands(onChange: () => void): () => void {
  const db = client();
  const channel = db
    .channel(`commandes-${Math.random().toString(36).slice(2)}`)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'engine_commands' }, () => onChange())
    .subscribe();
  return () => {
    db.removeChannel(channel);
  };
}

/** Dernier script créé : s'il n'a jamais servi après plusieurs minutes, le serveur n'a sans doute pas Internet. */
export type PairingStatus = {
  created_at: string;
  used_at: string | null;
  last_report: string | null;
  reported_at: string | null;
};

export async function latestPairing(): Promise<PairingStatus | null> {
  const { data, error } = await client()
    .from('engine_pairings')
    .select('created_at, used_at, last_report, reported_at')
    .order('created_at', { ascending: false })
    .limit(20);
  if (error) throw error;
  return pickPairing(data ?? []);
}

/**
 * Script à suivre : le dernier créé, sauf si un script plus ancien encore en attente a donné des
 * nouvelles de son serveur (un script recréé après coup ne doit pas masquer le suivi du serveur).
 */
export function pickPairing(rows: PairingStatus[]): PairingStatus | null {
  if (!rows.length) return null;
  const latest = rows[0];
  if (latest.used_at) return latest;
  const reported = rows
    .filter((r) => !r.used_at && r.last_report && r.reported_at)
    .sort((a, b) => Date.parse(b.reported_at!) - Date.parse(a.reported_at!))[0];
  return reported ?? latest;
}

/** Annule les scripts pas encore utilisés (partagés par erreur). */
export async function revokePairings(): Promise<number> {
  const { data, error } = await client().rpc('revoke_engine_pairings');
  if (error) throw error;
  return data;
}
