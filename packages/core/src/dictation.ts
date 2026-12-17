// Dictée locale de l'application PC (Whisper) : fonctions pures sur l'audio et les textes affichés.
// L'enregistrement, le worker et l'interface vivent dans apps/app ; ici, ce qui se teste sans micro.

/** Whisper attend de l'audio mono à 16 kHz. */
export const DICTATION_SAMPLE_RATE = 16000;
/** Durée maximale d'un enregistrement : au-delà, arrêt automatique puis transcription. */
export const DICTATION_MAX_SECONDS = 120;

/** Sous ce niveau efficace (RMS, entre 0 et 1), l'enregistrement est considéré comme du silence. */
const SILENCE_RMS = 0.003;

/** Rééchantillonne de `fromRate` vers 16 kHz (interpolation linéaire). Renvoie une copie si la fréquence est déjà bonne. */
export function resampleTo16k(samples: Float32Array, fromRate: number): Float32Array {
  if (!(fromRate > 0) || fromRate === DICTATION_SAMPLE_RATE || samples.length === 0) return samples.slice();
  const ratio = fromRate / DICTATION_SAMPLE_RATE;
  const length = Math.max(1, Math.floor(samples.length / ratio));
  const out = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    const pos = i * ratio;
    const a = Math.floor(pos);
    const b = Math.min(a + 1, samples.length - 1);
    const frac = pos - a;
    out[i] = samples[a] * (1 - frac) + samples[b] * frac;
  }
  return out;
}

/** Colle les morceaux capturés l'un derrière l'autre. */
export function concatSamples(chunks: readonly Float32Array[]): Float32Array {
  const out = new Float32Array(chunks.reduce((n, c) => n + c.length, 0));
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

/** Nombre d'échantillons à 16 kHz pour la durée maximale. */
export const DICTATION_MAX_SAMPLES = DICTATION_SAMPLE_RATE * DICTATION_MAX_SECONDS;

/** Vrai si l'enregistrement est vide ou silencieux (Whisper invente du texte sur du silence). */
export function isSilentAudio(samples: Float32Array): boolean {
  if (samples.length === 0) return true;
  let sum = 0;
  for (const v of samples) sum += v * v;
  return Math.sqrt(sum / samples.length) < SILENCE_RMS;
}

/** Texte de la rangée de dictée pendant que le texte se prépare. `percent` : téléchargement du modèle (null = pas de téléchargement). */
export function transcribingText(percent: number | null): string {
  if (percent === null || !Number.isFinite(percent)) return 'Transcription…';
  const p = Math.min(100, Math.max(0, Math.round(percent)));
  return `Téléchargement du modèle de dictée (une seule fois) : ${p} %`;
}

export type DictationFailure =
  | 'denied'
  | 'no-mic'
  | 'download'
  | 'transcribe'
  | 'silence'
  | 'unavailable'
  | 'denied-phone'
  | 'no-service'
  | 'network';

/** Message d'erreur clair en français. */
export function dictationFailureText(kind: DictationFailure): string {
  switch (kind) {
    case 'denied':
      return "Micro refusé. Autorise le micro pour IA Master dans les réglages de confidentialité de Windows, puis réessaie.";
    case 'no-mic':
      return 'Aucun micro trouvé sur cet ordinateur.';
    case 'download':
      return 'Impossible de télécharger le modèle de dictée. Vérifie ta connexion à Internet, puis réessaie (le téléchargement n’a lieu qu’une fois).';
    case 'transcribe':
      return 'La transcription a échoué. Réessaie.';
    case 'silence':
      return "Je n'ai rien entendu.";
    case 'unavailable':
      return "La dictée n'est pas disponible sur cet ordinateur.";
    case 'denied-phone':
      return "Micro refusé. Ouvre les réglages Android, puis Applications, IA Master, Autorisations, Micro, et choisis « Autoriser ». Reviens ensuite et réessaie.";
    case 'no-service':
      return "Aucun service de reconnaissance vocale sur ce téléphone. Installe ou active l'application Google (ou Services vocaux Google) dans le Play Store, puis réessaie.";
    case 'network':
      return "La dictée n'a pas pu joindre le service de reconnaissance vocale. Vérifie ta connexion à Internet, puis réessaie.";
  }
}

/**
 * Classe un code d'erreur de la reconnaissance vocale du téléphone (expo-speech-recognition, mêmes codes que le web).
 * `null` : rien à signaler (rien entendu, arrêt volontaire). « rien entendu » est géré à part, selon qu'un texte a déjà été dicté.
 */
export function speechErrorFailure(code: string | undefined): DictationFailure | null {
  switch (code) {
    case 'not-allowed':
      return 'denied-phone';
    case 'service-not-allowed':
    case 'language-not-supported':
    case 'bad-grammar':
      return 'no-service';
    case 'network':
      return 'network';
    case 'audio-capture':
      return 'no-mic';
    case 'busy':
    case 'too-many-requests':
    case 'client':
    case 'unknown':
      return 'transcribe'; // « La transcription a échoué. Réessaie. »
    default:
      return null; // no-speech, speech-timeout, aborted, interrupted…
  }
}

/** Vrai pour les codes « rien entendu » (silence prolongé). */
export function isNoSpeechCode(code: string | undefined): boolean {
  return code === 'no-speech' || code === 'speech-timeout';
}

/** Classe l'erreur d'un getUserMedia refusé ou impossible. */
export function micFailureKind(errorName: string | undefined): DictationFailure {
  if (errorName === 'NotAllowedError' || errorName === 'SecurityError' || errorName === 'PermissionDeniedError') return 'denied';
  if (errorName === 'NotFoundError' || errorName === 'OverconstrainedError' || errorName === 'DevicesNotFoundError') return 'no-mic';
  return 'unavailable';
}
