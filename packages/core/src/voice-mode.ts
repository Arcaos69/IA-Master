// Conversation vocale : seuils, détecteur de fin de phrase fondé sur le niveau du micro,
// petite machine à états (écoute → envoi → attente → lecture → écoute) et préférences de voix.
// Fonctions pures : le micro, la synthèse et le stockage restent dans l'application.

import { TRANSCRIPTION_WAIT_LABEL } from './transcription.ts';

/** Silence qui suit de la parole avant de considérer la phrase terminée. */
export const VOICE_END_SILENCE_MS = 1500;
/** Niveau du micro (0 à 1, comme dans la dictée) au-dessus duquel on considère que quelqu'un parle. */
export const VOICE_LEVEL_THRESHOLD = 0.12;
/** Durée minimale de parole pour que ce soit autre chose qu'un bruit (claquement, souffle). */
export const VOICE_MIN_SPEECH_MS = 300;
/** Une phrase ne dépasse jamais cette durée : au-delà, on la coupe et on l'envoie. */
export const VOICE_MAX_UTTERANCE_MS = 55_000;

export type EndpointEvent = 'idle' | 'speech' | 'end' | 'noise';

export interface EndpointDetector {
  /** Reçoit un niveau de micro à l'instant `now` (ms). `end` : la phrase est terminée. `noise` : bruit trop court, ignoré. */
  feed(level: number, now: number): EndpointEvent;
  /** Vrai si de la parole a été entendue depuis le début de la phrase. */
  hasSpeech(): boolean;
  reset(): void;
}

/** Détecteur de fin de phrase : de la parole assez longue, puis `silenceMs` de silence. */
export function createEndpointDetector(
  options: { threshold?: number; silenceMs?: number; minSpeechMs?: number; maxMs?: number } = {},
): EndpointDetector {
  const threshold = options.threshold ?? VOICE_LEVEL_THRESHOLD;
  const silenceMs = options.silenceMs ?? VOICE_END_SILENCE_MS;
  const minSpeechMs = options.minSpeechMs ?? VOICE_MIN_SPEECH_MS;
  const maxMs = options.maxMs ?? VOICE_MAX_UTTERANCE_MS;
  let speechStart: number | null = null;
  let lastLoud = 0;
  let confirmed = false;
  return {
    feed(level, now) {
      const loud = level >= threshold;
      if (loud) {
        if (speechStart === null) speechStart = now;
        lastLoud = now;
        if (now - speechStart >= minSpeechMs) confirmed = true;
        if (confirmed && now - speechStart >= maxMs) {
          speechStart = null;
          confirmed = false;
          return 'end';
        }
        return confirmed ? 'speech' : 'idle';
      }
      if (speechStart === null) return 'idle';
      if (now - lastLoud < silenceMs) return confirmed ? 'speech' : 'idle';
      const wasConfirmed = confirmed;
      speechStart = null;
      confirmed = false;
      return wasConfirmed ? 'end' : 'noise';
    },
    hasSpeech: () => confirmed,
    reset() {
      speechStart = null;
      confirmed = false;
      lastLoud = 0;
    },
  };
}

/** Les temps de la boucle : écoute → (relecture de la phrase) → envoi → attente de la réponse → lecture → écoute. */
export type VoicePhase = 'listening' | 'reviewing' | 'sending' | 'waiting' | 'speaking';

export interface VoiceState {
  phase: VoicePhase;
  /** Micro mis en pause par l'utilisateur : on n'écoute plus, mais la réponse en cours est lue. */
  paused: boolean;
}

export type VoiceEvent =
  /** Une phrase a été reconnue (texte vide : rien n'est envoyé). */
  | { type: 'utterance'; text: string }
  /** La phrase est finie, sa transcription améliorée est attendue : micro coupé. */
  | { type: 'review' }
  /** Le message est parti dans la discussion. */
  | { type: 'sent' }
  /** L'envoi a échoué ou a été refusé : retour à l'écoute. */
  | { type: 'send-failed' }
  /** La lecture de la réponse commence. */
  | { type: 'speak-start' }
  /** La lecture est terminée (ou la réponse n'a rien à lire, ou elle est en erreur après sa phrase). */
  | { type: 'speak-end' }
  /** Appui pendant que l'IA parle : on la coupe et on écoute. */
  | { type: 'interrupt' }
  | { type: 'pause' }
  | { type: 'resume' };

export const INITIAL_VOICE_STATE: VoiceState = { phase: 'listening', paused: false };

/** Transition. Un évènement qui n'a pas de sens dans l'état courant est ignoré. */
export function voiceReducer(state: VoiceState, event: VoiceEvent): VoiceState {
  switch (event.type) {
    case 'utterance':
      if ((state.phase !== 'listening' && state.phase !== 'reviewing') || state.paused) return state;
      return event.text.trim() ? { ...state, phase: 'sending' } : state;
    case 'review':
      return state.phase === 'listening' && !state.paused ? { ...state, phase: 'reviewing' } : state;
    case 'sent':
      return state.phase === 'sending' ? { ...state, phase: 'waiting' } : state;
    case 'send-failed':
      return state.phase === 'reviewing' || state.phase === 'sending' || state.phase === 'waiting'
        ? { ...state, phase: 'listening' }
        : state;
    case 'speak-start':
      return state.phase === 'waiting' || state.phase === 'listening' ? { ...state, phase: 'speaking' } : state;
    case 'speak-end':
      return state.phase === 'speaking' || state.phase === 'waiting' ? { ...state, phase: 'listening' } : state;
    case 'interrupt':
      return state.phase === 'speaking' ? { ...state, phase: 'listening' } : state;
    case 'pause':
      // En pause pendant la relecture : la phrase est abandonnée.
      return { phase: state.phase === 'reviewing' ? 'listening' : state.phase, paused: true };
    case 'resume':
      return { ...state, paused: false };
  }
}

/** Le micro doit-il être ouvert ? Seulement en écoute, hors pause : jamais pendant l'envoi, l'attente et la lecture. */
export function micShouldBeOpen(state: VoiceState): boolean {
  return state.phase === 'listening' && !state.paused;
}

/** Libellé de l'état affiché au centre de l'écran. */
export function voicePhaseLabel(state: VoiceState): string {
  if (state.paused && state.phase === 'listening') return 'Micro en pause';
  switch (state.phase) {
    case 'listening':
      return 'Je t’écoute';
    case 'reviewing':
      return TRANSCRIPTION_WAIT_LABEL;
    case 'sending':
      return 'J’envoie…';
    case 'waiting':
      return 'L’IA réfléchit…';
    case 'speaking':
      return 'L’IA parle';
  }
}

// ---------------------------------------------------------------- Voix et vitesse

export type VoiceSpeed = 'slow' | 'normal' | 'fast';
export const VOICE_SPEEDS: readonly VoiceSpeed[] = ['slow', 'normal', 'fast'];
export const VOICE_SPEED_LABELS: Record<VoiceSpeed, string> = { slow: 'Lente', normal: 'Normale', fast: 'Rapide' };
/** Coefficient de vitesse de la synthèse (1 = normal), identique sur le web et sur Android. */
export const VOICE_SPEED_RATES: Record<VoiceSpeed, number> = { slow: 0.8, normal: 1, fast: 1.25 };

export interface VoicePreferences {
  /** Identifiant de la voix choisie, ou null pour « la meilleure voix française ». */
  voice: string | null;
  speed: VoiceSpeed;
  /** Android : relire la voix avec Whisper chez Groq. Coupé, aucun audio n'est enregistré ni envoyé. */
  enhanced: boolean;
}

export const DEFAULT_VOICE_PREFERENCES: VoicePreferences = { voice: null, speed: 'normal', enhanced: true };

/** Clé du stockage local (localStorage). */
export const VOICE_STORAGE_KEY = 'ia-master:voix';

/** Valeur stockée (JSON) → préférences. Tout ce qui est absent ou invalide retombe sur la valeur par défaut. */
export function parseVoicePreferences(raw: unknown): VoicePreferences {
  if (typeof raw !== 'string' || !raw) return { ...DEFAULT_VOICE_PREFERENCES };
  try {
    const data: unknown = JSON.parse(raw);
    if (!data || typeof data !== 'object') return { ...DEFAULT_VOICE_PREFERENCES };
    const o = data as Record<string, unknown>;
    const speed = VOICE_SPEEDS.find((s) => s === o.speed) ?? DEFAULT_VOICE_PREFERENCES.speed;
    const voice = typeof o.voice === 'string' && o.voice ? o.voice : null;
    return { voice, speed, enhanced: o.enhanced !== false };
  } catch {
    return { ...DEFAULT_VOICE_PREFERENCES };
  }
}

export function serializeVoicePreferences(prefs: VoicePreferences): string {
  return JSON.stringify({ voice: prefs.voice, speed: prefs.speed, enhanced: prefs.enhanced });
}

/** Une voix de l'appareil, vue de la même façon sur le web et sur Android. */
export interface DeviceVoice {
  id: string;
  name: string;
  /** Code de langue, par exemple « fr-FR » ou « fr_FR ». */
  lang: string;
  /** Voix installée sur l'appareil (et non envoyée sur un serveur). Inconnu : undefined. */
  local?: boolean;
  /** Qualité annoncée par l'appareil (Android : 'Enhanced'). */
  enhanced?: boolean;
}

export function isFrenchVoice(voice: Pick<DeviceVoice, 'lang'>): boolean {
  return /^fr([-_]|$)/i.test(voice.lang.trim());
}

function voiceScore(v: DeviceVoice): number {
  let score = 0;
  if (/^fr[-_]fr$/i.test(v.lang.trim())) score += 20;
  if (v.enhanced) score += 10;
  if (/neural|natural|premium|enhanced|améliorée|wavenet|online/i.test(v.name)) score += 15;
  if (/google|microsoft|siri|apple/i.test(v.name)) score += 3;
  if (v.local) score += 1;
  return score;
}

/** Les voix françaises de l'appareil, les meilleures en premier. */
export function frenchVoices(voices: readonly DeviceVoice[]): DeviceVoice[] {
  return voices
    .filter(isFrenchVoice)
    .map((v, i) => ({ v, i }))
    .sort((a, b) => voiceScore(b.v) - voiceScore(a.v) || a.i - b.i)
    .map((x) => x.v);
}

/** La voix à utiliser : celle choisie si elle existe encore, sinon la meilleure voix française, sinon aucune (voix par défaut de l'appareil). */
export function pickVoice(voices: readonly DeviceVoice[], preferredId: string | null): DeviceVoice | null {
  if (preferredId) {
    const chosen = voices.find((v) => v.id === preferredId);
    if (chosen) return chosen;
  }
  return frenchVoices(voices)[0] ?? null;
}
