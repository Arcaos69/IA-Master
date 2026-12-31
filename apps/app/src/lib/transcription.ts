// Reconnaissance améliorée, côté app : quel moteur peut transcrire, puis dépôt de l'audio, demande, attente du texte.
// La clé Groq reste sur le serveur. Tout échec rend null : le texte du téléphone sert, rien ne bloque.
import {
  TRANSCRIPTIONS_BUCKET,
  transcriptionCooldownMs,
  transcriptionPath,
  transcriptionStatus,
  type TranscriptionStatus,
} from '@ia-master/core';

import { getVoicePreferences } from '@/hooks/use-voice-preferences';
import { listEngines } from '@/lib/chat';
import { supabase } from '@/lib/supabase';

/** Âge au-delà duquel l'état connu du moteur ne vaut plus rien. */
const FRESH_MS = 30_000;
const POLL_MS = 300;

let seen: { status: TranscriptionStatus; at: number } | null = null;
let loading: Promise<TranscriptionStatus> | null = null;
let blockedUntil = 0;

export function refreshTranscriptionStatus(maxAgeMs = 0): Promise<TranscriptionStatus> {
  if (seen && Date.now() - seen.at < maxAgeMs) return Promise.resolve(seen.status);
  loading ??= listEngines()
    .then((engines) => {
      const status = transcriptionStatus(engines);
      // Clé ajoutée ou remplacée depuis : on n'attend pas la fin de la mise en retrait.
      if (status.state === 'ready' && seen && seen.status.state !== 'ready') blockedUntil = 0;
      seen = { status, at: Date.now() };
      return status;
    })
    .catch((): TranscriptionStatus => ({ state: 'offline' }))
    .finally(() => {
      loading = null;
    });
  return loading;
}

/** Faut-il enregistrer ? Non si l'interrupteur est coupé, après une limite, ou si l'on sait déjà que c'est inutile. */
export function transcriptionWorthRecording(): boolean {
  if (!getVoicePreferences().enhanced || Date.now() < blockedUntil) return false;
  return !seen || Date.now() - seen.at > FRESH_MS || seen.status.state === 'ready';
}

/** Base pas encore migrée ou espace de stockage absent (les pannes de réseau n'en font pas partie). */
function notInstalled(error: { message?: string; code?: string }): boolean {
  return error.code === 'PGRST205' || error.code === '42P01' || /bucket not found/i.test(error.message ?? '');
}

export async function transcribeOnEngine(wav: Uint8Array<ArrayBuffer>, signal: AbortSignal): Promise<string | null> {
  const db = supabase;
  if (!db || !transcriptionWorthRecording()) return null;
  const status = await refreshTranscriptionStatus(FRESH_MS);
  if (status.state !== 'ready' || signal.aborted) return null;
  const { data: auth } = await db.auth.getSession();
  if (!auth.session || signal.aborted) return null;

  const bucket = db.storage.from(TRANSCRIPTIONS_BUCKET);
  const path = transcriptionPath(auth.session.user.id, `${Date.now()}-${Math.floor(Math.random() * 1e9)}`);
  const removeAudio = () => bucket.remove([path]).catch(() => null);
  const unavailable = (error: { message?: string; code?: string }) => {
    if (notInstalled(error)) blockedUntil = Date.now() + transcriptionCooldownMs('unavailable');
    return null;
  };

  const upload = await bucket.upload(path, wav.buffer, { contentType: 'audio/wav', upsert: false });
  if (upload.error) return unavailable(upload.error);
  if (signal.aborted) {
    await removeAudio();
    return null;
  }
  const table = () => db.from('transcription_requests');
  const created = await table().insert({ engine_id: status.engineId, audio_path: path }).select('id').single();
  if (created.error) {
    await removeAudio();
    return unavailable(created.error);
  }
  const id = created.data.id;

  while (!signal.aborted) {
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    if (signal.aborted) break;
    const { data, error } = await table().select('status, text, error_code, retry_after').eq('id', id).maybeSingle();
    if (signal.aborted) break;
    if (error) continue; // coupure passagère : le délai de l'appelant borne l'attente
    if (!data) return null;
    if (data.status === 'done' || data.status === 'error') {
      if (data.error_code) {
        const pause = transcriptionCooldownMs(data.error_code, data.retry_after);
        if (pause) blockedUntil = Date.now() + pause;
      }
      // Le texte est effacé de la base une fois lu.
      void table().delete().eq('id', id).then();
      return data.status === 'done' ? data.text : null;
    }
  }
  // Délai dépassé ou annulé : le moteur arrête, plus rien n'est attendu.
  await table().update({ status: 'cancelled' }).eq('id', id).in('status', ['pending', 'running']);
  // Déjà terminée entre-temps : le texte ne sera pas lu, on l'efface.
  await table().delete().eq('id', id).in('status', ['done', 'error']);
  await removeAudio();
  return null;
}
