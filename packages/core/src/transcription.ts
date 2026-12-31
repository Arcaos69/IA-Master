// Reconnaissance améliorée : la voix dictée sur Android est relue par Whisper (chez Groq) par le moteur, avec le texte
// de la reconnaissance du téléphone en secours. Ici, la logique pure : quel moteur, quel texte, quel délai, quel
// filtre, et l'assemblage des morceaux audio. Ni réseau, ni fichiers, ni clé.
import { isEngineOnline } from './chat.ts';
import type { Engine, TranscriptionErrorCode } from './database.ts';
import { DICTATION_SAMPLE_RATE } from './dictation.ts';

/** Espace de stockage privé des enregistrements à transcrire. */
export const TRANSCRIPTIONS_BUCKET = 'transcriptions';
/** Attente maximale du texte de Whisper (envoi compris) ; au-delà, on garde le texte du téléphone. */
export const TRANSCRIPTION_DEADLINE_MS = 6000;
/** Taille maximale d'un enregistrement (environ 5 minutes en WAV 16 kHz mono) : même limite que dans la base. */
export const TRANSCRIPTION_MAX_BYTES = 10 * 1024 * 1024;
/** Vocabulaire soufflé à Whisper pour qu'il écrive correctement les noms propres. */
export const TRANSCRIPTION_PROMPT =
  'Vocabulaire : IA Master, Claude, Gemini, chantier, Supabase, Vercel, GitHub, Expo, Opus, Sonnet.';
export const TRANSCRIPTION_WAIT_LABEL = 'Je relis ta phrase…';

/** Chemin d'un enregistrement : dans le dossier du compte, comme les pièces jointes. */
export function transcriptionPath(ownerId: string, unique: string): string {
  return `${ownerId}/${unique.replace(/[^A-Za-z0-9-]/g, '')}.wav`;
}

// ---------------------------------------------------------------- Quel moteur

export type TranscriptionStatus =
  | { state: 'ready'; engineId: string }
  /** no_key : aucune clé Groq ; key_refused : Groq la refuse ; old_engine : moteur à mettre à jour. */
  | { state: 'no_key' | 'key_refused' | 'old_engine' | 'offline' };

type EngineSeen = Pick<Engine, 'id' | 'kind' | 'last_seen_at' | 'profiles'>;

/** Le moteur à qui confier l'audio : en ligne et qui annonce savoir transcrire (le serveur d'abord). */
export function transcriptionStatus(engines: readonly EngineSeen[], now = Date.now()): TranscriptionStatus {
  const online = engines
    .filter((e) => isEngineOnline(e, now))
    .sort((a, b) => Number(b.kind === 'server') - Number(a.kind === 'server'));
  if (!online.length) return { state: 'offline' };
  const groq = online.flatMap((e) => {
    const profile = e.profiles.find((p) => p.tool === 'groq');
    return profile ? [{ id: e.id, can: profile.transcription }] : [];
  });
  const ready = groq.find((g) => g.can === true);
  if (ready) return { state: 'ready', engineId: ready.id };
  if (!groq.length) return { state: 'no_key' };
  return { state: groq.some((g) => g.can === false) ? 'key_refused' : 'old_engine' };
}

/** Après une erreur, durée pendant laquelle on n'enregistre plus (le téléphone seul sert). 0 : on réessaie aussitôt. */
export function transcriptionCooldownMs(code: TranscriptionErrorCode | 'unavailable', retryAfterSeconds?: number | null): number {
  if (code === 'rate_limit') return Math.min(3600, Math.max(1, retryAfterSeconds ?? 60)) * 1000;
  // unavailable : base pas encore migrée ou espace de stockage absent.
  if (code === 'no_key' || code === 'bad_key' || code === 'unavailable') return 10 * 60_000;
  return 0;
}

// ---------------------------------------------------------------- Quel texte

/**
 * Attend au plus `ms` un résultat. Délai dépassé, annulation ou échec : null, et `work` est prévenu par son signal.
 * Une réponse arrivée ensuite est ignorée : la promesse ne se résout qu'une fois.
 */
export function withDeadline<T>(
  work: (signal: AbortSignal) => Promise<T | null>,
  ms: number,
  cancel?: AbortSignal,
): Promise<T | null> {
  return new Promise((resolve) => {
    const abort = new AbortController();
    let done = false;
    const finish = (value: T | null, giveUp: boolean) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      cancel?.removeEventListener('abort', onCancel);
      if (giveUp) abort.abort();
      resolve(value);
    };
    const onCancel = () => finish(null, true);
    const timer = setTimeout(() => finish(null, true), ms);
    if (cancel?.aborted) return onCancel();
    cancel?.addEventListener('abort', onCancel);
    work(abort.signal).then(
      (value) => finish(value, false),
      () => finish(null, false),
    );
  });
}

/** Le texte à utiliser : celui de Whisper s'il existe, sinon celui du téléphone. Rien d'entendu : rien. */
export function chooseTranscript(phone: string, whisper: string | null): string {
  const heard = phone.trim();
  if (!heard) return '';
  return whisper?.trim() || heard;
}

/**
 * Remplacement dans la zone de saisie : seulement si elle contient encore exactement ce que la dictée y a mis
 * (`shown`). Sinon Antoine a tapé ou modifié quelque chose : null, on garde son texte.
 */
export function correctedDraft(current: string, shown: string, corrected: string): string | null {
  return current === shown && corrected !== shown ? corrected : null;
}

// ---------------------------------------------------------------- Filtre des inventions

/** Phrases que Whisper invente sur du silence ou du bruit (génériques de vidéos). */
const KNOWN_INVENTIONS =
  /amara\.org|soustitreur|sous-titr(es|age)\s+(réalisés?|par\b|st\b|st')|merci d'avoir regardé|abonnez-vous à (la|ma) chaîne/i;

const plain = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const number = (value: unknown, fallback: number) => (typeof value === 'number' && Number.isFinite(value) ? value : fallback);

/**
 * Réponse verbose_json de Whisper → texte fiable, ou '' (le texte du téléphone servira).
 * Seuils prudents : un segment jugé silencieux est retiré ; un segment très incertain ou répétitif fait écarter toute
 * la réponse, pour ne pas perdre une partie de la phrase.
 */
export function cleanTranscription(body: unknown): string {
  const segments = (body as { segments?: unknown } | null)?.segments;
  if (!Array.isArray(segments)) return '';
  const kept: string[] = [];
  for (const raw of segments) {
    const s = (raw ?? {}) as Record<string, unknown>;
    const logprob = number(s.avg_logprob, 0);
    if (number(s.no_speech_prob, 0) > 0.6 && logprob < -0.5) continue;
    if (logprob < -1 || number(s.compression_ratio, 1) > 2.4) return '';
    if (typeof s.text === 'string') kept.push(s.text);
  }
  const text = kept.join('').replace(/\s+/g, ' ').trim();
  if (!plain(text)) return '';
  if (KNOWN_INVENTIONS.test(text.replace(/’/g, "'"))) return '';
  // Le vocabulaire soufflé, recopié tel quel : rien n'a été entendu.
  if (plain(TRANSCRIPTION_PROMPT).includes(plain(text)) && plain(text).split(' ').length > 5) return '';
  return text;
}

// ---------------------------------------------------------------- Assemblage WAV

const WAV_HEADER = 44;

/** Données PCM d'un WAV 16 kHz mono 16 bits, ou null si le fichier est incomplet ou d'un autre format. */
function wavData(file: Uint8Array): Uint8Array | null {
  if (file.length < WAV_HEADER) return null;
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  const tag = (at: number) => String.fromCharCode(file[at], file[at + 1], file[at + 2], file[at + 3]);
  if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE') return null;
  let format = false;
  for (let at = 12; at + 8 <= file.length; ) {
    const size = view.getUint32(at + 4, true);
    if (tag(at) === 'fmt ' && at + 24 <= file.length) {
      format =
        view.getUint16(at + 8, true) === 1 &&
        view.getUint16(at + 10, true) === 1 &&
        view.getUint32(at + 12, true) === DICTATION_SAMPLE_RATE &&
        view.getUint16(at + 22, true) === 16;
    }
    if (tag(at) === 'data') {
      if (!format || at + 8 + size > file.length) return null;
      return file.subarray(at + 8, at + 8 + size);
    }
    at += 8 + size + (size % 2);
  }
  return null;
}

/**
 * Plusieurs enregistrements d'une même phrase (la reconnaissance a redémarré) → un seul WAV, dans l'ordre.
 * null : rien à envoyer, un morceau illisible (la phrase serait incomplète) ou trop gros.
 */
export function assembleWav(parts: readonly Uint8Array[], maxBytes = TRANSCRIPTION_MAX_BYTES): Uint8Array<ArrayBuffer> | null {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (const part of parts) {
    const data = wavData(part);
    if (!data) return null;
    chunks.push(data);
    size += data.length;
  }
  if (!size || size + WAV_HEADER > maxBytes) return null;
  const out = new Uint8Array(WAV_HEADER + size);
  const view = new DataView(out.buffer);
  const write = (at: number, text: string) => {
    for (let i = 0; i < text.length; i++) out[at + i] = text.charCodeAt(i);
  };
  write(0, 'RIFF');
  view.setUint32(4, 36 + size, true);
  write(8, 'WAVE');
  write(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, DICTATION_SAMPLE_RATE, true);
  view.setUint32(28, DICTATION_SAMPLE_RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  write(36, 'data');
  view.setUint32(40, size, true);
  let at = WAV_HEADER;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}
