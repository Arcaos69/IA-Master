// Dictée vocale de l'application Android (et iOS) : même interface que useDictation (dictation.ts, web et PC).
// Metro choisit ce fichier à la place de dictation.ts sur téléphone ; le bundle web ne le voit jamais.
// Reconnaissance : celle du téléphone (service Google) par expo-speech-recognition. Le module est chargé avec un
// require protégé : dans Expo Go (module natif absent), `supported` vaut false et rien ne plante au démarrage.
import {
  addResult,
  chooseTranscript,
  closeSegment,
  correctedDraft,
  dictationFailureText,
  EMPTY_TRANSCRIPT,
  isNoSpeechCode,
  speechErrorFailure,
  TRANSCRIPTION_DEADLINE_MS,
  TRANSCRIPTION_WAIT_LABEL,
  transcriptText,
  VOICE_LOUD_RMS,
  withDeadline,
  type Transcript,
  type VoiceActivity,
} from '@ia-master/core';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Platform } from 'react-native';

import { appendDictation, type LevelRef } from './dictation.ts';
import { askMicAccess } from './mic-permission.ts';
import { refreshTranscriptionStatus, transcribeOnEngine, transcriptionWorthRecording } from './transcription.ts';
import { discardRecordings, readRecording, RECORDING_PREFIX, sweepRecordings } from './voice-recording.ts';

export { appendDictation, type LevelRef };

type Subscription = { remove: () => void };
type SpeechModule = {
  start: (options: Record<string, unknown>) => void;
  stop: () => void;
  abort: () => void;
  getPermissionsAsync: () => Promise<{ granted: boolean }>;
  requestPermissionsAsync: () => Promise<{ granted: boolean }>;
  isRecognitionAvailable: () => boolean;
  supportsRecording?: () => boolean;
  addListener: (event: string, listener: (event: never) => void) => Subscription;
};

function loadSpeechModule(): SpeechModule | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require('expo-speech-recognition') as { ExpoSpeechRecognitionModule?: SpeechModule };
    return mod.ExpoSpeechRecognitionModule ?? null;
  } catch {
    return null; // Expo Go, ou APK construit sans le module
  }
}

const speech = loadSpeechModule();

/** Branche un écouteur typé sur le module (le type du module est volontairement lâche, voir SpeechModule). */
function on<E>(name: string, listener: (event: E) => void): Subscription {
  return (speech as SpeechModule).addListener(name, listener as (event: never) => void);
}

/** Écoute continue : Android 13 et plus (en dessous, le module ne la gère pas) ; iOS la gère. */
function canListenContinuously(): boolean {
  return Platform.OS === 'ios' || (typeof Platform.Version === 'number' && Platform.Version >= 33);
}

/** Mots que la reconnaissance écorche sans indice. */
const CONTEXT_WORDS = [
  'IA Master', 'Claude', 'Gemini', 'chantier', 'Supabase', 'Vercel', 'GitHub', 'Expo', 'Android', 'Opus', 'Sonnet',
];

/**
 * Écoute courte (Android 12 et moins) : on demande au service de tolérer les hésitations. En mode continu, les segments
 * ne dépendent pas de ces délais, on n'y touche pas.
 */
const SHORT_SESSION_OPTIONS = {
  EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS: 2000,
  EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS: 2000,
};

type ResultEvent = { isFinal: boolean; results: { transcript: string }[] };
type ErrorEvent = { error: string };
type VolumeEvent = { value: number };
type AudioEvent = { uri: string | null };

/** Reconnaissance améliorée : Android seulement, quand le module sait enregistrer (Android 13 et plus). */
export function canRecordSpeech(): boolean {
  try {
    return Platform.OS === 'android' && !!speech?.supportsRecording?.();
  } catch {
    return false;
  }
}

type Options = {
  text: string;
  onChangeText: (text: string) => void;
  onError: (message: string | null) => void;
  /** Conversation vocale : on ne relit la phrase qu'à la demande (finish), jamais quand l'écoute s'arrête seule. */
  reviewOnFinishOnly?: boolean;
};

export function useDictation({ text, onChangeText, onError, reviewOnFinishOnly = false }: Options) {
  const [supported] = useState(() => speech !== null);
  const [listening, setListening] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const level = useRef(0);

  const s = useRef({
    /** Numéro de la session en cours : les événements d'une session abandonnée sont ignorés. */
    session: 0,
    active: false,
    wanted: false,
    base: '',
    heard: EMPTY_TRANSCRIPT as Transcript,
    lastLoudAt: 0,
    lastStart: 0,
    quickEnds: 0,
    failed: false,
    speaking: false,
    lastResult: 0,
    lastVolume: 0,
    timer: 0 as ReturnType<typeof setInterval> | 0,
    subs: [] as Subscription[],
    /** Ce que la dictée a mis en dernier dans la zone de saisie. */
    shown: '',
    record: false,
    /** Fichiers demandés au module, puis rendus par lui (null : morceau perdu). */
    names: [] as string[],
    files: [] as (string | null)[],
    audioStarts: 0,
    stoppedAt: 0,
    review: null as AbortController | null,
    /** Qui attend le texte final (finish) ; null reçu : annulé. */
    waiter: null as ((text: string | null) => void) | null,
  });
  const latest = useRef({ text, onChangeText, onError });
  useEffect(() => {
    latest.current = { text, onChangeText, onError };
  });

  const show = useCallback(() => {
    const st = s.current;
    st.shown = appendDictation(st.base, transcriptText(st.heard));
    latest.current.onChangeText(st.shown);
  }, []);

  const settle = useCallback((value: string | null) => {
    const waiter = s.current.waiter;
    s.current.waiter = null;
    waiter?.(value);
  }, []);

  const abortReview = useCallback(() => {
    s.current.review?.abort();
    s.current.review = null;
    setReviewing(false);
  }, []);

  const unsubscribe = useCallback(() => {
    const st = s.current;
    st.subs.forEach((sub) => sub.remove());
    st.subs = [];
    if (st.timer) clearInterval(st.timer);
    st.timer = 0;
  }, []);

  /** Libère tout : plus d'écouteur, onde à plat. Le brouillon n'est pas touché. */
  const release = useCallback(() => {
    const st = s.current;
    st.active = false;
    st.wanted = false;
    st.speaking = false;
    st.lastLoudAt = 0;
    st.session += 1;
    unsubscribe();
    level.current = 0;
    setListening(false);
  }, [unsubscribe]);

  const begin = useCallback((): boolean => {
    const st = s.current;
    if (!speech) return false;
    st.lastStart = Date.now();
    const continuous = canListenContinuously();
    const options = {
      lang: 'fr-FR',
      interimResults: true,
      maxAlternatives: 1,
      continuous,
      contextualStrings: CONTEXT_WORDS,
      ...(!continuous && Platform.OS === 'android' ? { androidIntentOptions: SHORT_SESSION_OPTIONS } : {}),
      volumeChangeEventOptions: { enabled: true, intervalMillis: 90 },
    };
    if (st.record) {
      // Un fichier par redémarrage du service : un même nom écraserait le début de la phrase.
      const outputFileName = `${RECORDING_PREFIX}${st.lastStart}-${st.names.length}.wav`;
      st.names.push(outputFileName);
      try {
        speech.start({ ...options, recordingOptions: { persist: true, outputFileName } });
        return true;
      } catch {
        st.record = false; // enregistrement impossible : le téléphone seul
      }
    }
    try {
      speech.start(options);
      return true;
    } catch {
      return false;
    }
  }, []);

  /** Relit la phrase avec Whisper ; au-delà du délai ou en cas d'échec, le texte du téléphone reste. */
  const review = useCallback(
    async (base: string, phone: string, shown: string, names: string[], files: string[]) => {
      const st = s.current;
      const abort = new AbortController();
      st.review = abort;
      setReviewing(true);
      const left = TRANSCRIPTION_DEADLINE_MS - (st.stoppedAt ? Date.now() - st.stoppedAt : 0);
      const whisper = await withDeadline(
        async (signal) => {
          const wav = await readRecording(files);
          discardRecordings(names, files);
          return wav && !signal.aborted ? transcribeOnEngine(wav, signal) : null;
        },
        left,
        abort.signal,
      );
      // Délai dépassé ou annulation avant la fin de la lecture : l'audio ne reste pas dans le cache.
      discardRecordings(names, files);
      if (st.review !== abort) return; // annulée ou remplacée : une réponse tardive ne change rien
      st.review = null;
      setReviewing(false);
      if (st.waiter) {
        settle(appendDictation(base, chooseTranscript(phone, whisper)));
      } else if (whisper) {
        const next = correctedDraft(latest.current.text, shown, appendDictation(base, whisper));
        if (next !== null) latest.current.onChangeText(next);
      }
    },
    [settle],
  );

  /** Fin de la dictée. `complete` : le service a signalé la fin, les enregistrements sont entiers. */
  const conclude = useCallback(
    (complete: boolean) => {
      const st = s.current;
      const phone = transcriptText(st.heard);
      const { base, names, files, record, audioStarts } = st;
      show();
      release();
      const whole = files.filter((uri): uri is string => !!uri);
      const eligible =
        complete &&
        record &&
        !!phone.trim() && // aucun mot reconnu : pas de Whisper sur du silence
        (!reviewOnFinishOnly || !!st.waiter) &&
        whole.length > 0 &&
        whole.length === files.length &&
        files.length >= audioStarts &&
        transcriptionWorthRecording();
      if (eligible) {
        void review(base, phone, st.shown, names, whole);
        return;
      }
      setReviewing(false);
      if (record) discardRecordings(names, files);
      settle(st.shown);
    },
    [release, review, reviewOnFinishOnly, settle, show],
  );

  const start = useCallback(async () => {
    const st = s.current;
    if (st.active) return;
    abortReview();
    settle(null);
    if (!speech) {
      latest.current.onError(dictationFailureText('no-service'));
      return;
    }
    latest.current.onError(null);
    st.active = true; // verrou pendant la demande d'autorisation
    st.base = latest.current.text; // pour que ✕ rende le brouillon d'avant, même pendant la demande
    const id = ++st.session;
    // La permission RECORD_AUDIO se demande ici, au premier appui, pas au lancement de l'application.
    const access = await askMicAccess(speech);
    if (st.session !== id) return; // détaché ou annulé pendant la demande
    if (access !== 'granted') {
      release();
      if (access === 'denied') latest.current.onError(dictationFailureText('denied-phone'));
      return;
    }
    let available = false;
    try {
      available = speech.isRecognitionAvailable();
    } catch {
      available = false;
    }
    if (!available) {
      release();
      latest.current.onError(dictationFailureText('no-service'));
      return;
    }

    Object.assign(st, {
      wanted: true,
      heard: EMPTY_TRANSCRIPT,
      lastLoudAt: 0,
      quickEnds: 0,
      failed: false,
      speaking: false,
      lastResult: 0,
      lastVolume: 0,
      record: canRecordSpeech() && transcriptionWorthRecording(),
      names: [],
      files: [],
      audioStarts: 0,
      stoppedAt: 0,
    });
    if (canRecordSpeech()) sweepRecordings();
    // L'état du moteur sera connu à la fin de la phrase : repli sans attente s'il ne peut pas transcrire.
    if (st.record) void refreshTranscriptionStatus(10_000);

    st.subs = [
      on('audiostart', () => {
        if (st.session === id && st.record) st.audioStarts += 1;
      }),
      // Le fichier n'est complet qu'à « audioend », émis avant « end ».
      on('audioend', (e: AudioEvent) => {
        if (st.session === id && st.record) st.files.push(e.uri);
      }),
      on('result', (e: ResultEvent) => {
        if (st.session !== id) return;
        st.lastResult = Date.now();
        st.heard = addResult(st.heard, e.results[0]?.transcript ?? '', e.isFinal);
        // Segment confirmé : la parole signalée est terminée, même sans « speechend ».
        if (e.isFinal) st.speaking = false;
        show();
      }),
      on('speechstart', () => {
        if (st.session === id) st.speaking = true;
      }),
      on('speechend', () => {
        if (st.session === id) st.speaking = false;
      }),
      on('volumechange', (e: VolumeEvent) => {
        if (st.session !== id) return;
        st.lastVolume = Date.now();
        if (e.value >= VOICE_LOUD_RMS) st.lastLoudAt = st.lastVolume;
        // Le module donne une valeur de -2 à 10 (en dessous de 0 : inaudible) ; l'onde attend 0 à 1.
        level.current = Math.min(1, Math.max(0.04, e.value / 8));
      }),
      on('error', (e: ErrorEvent) => {
        if (st.session !== id) return;
        const failure = speechErrorFailure(e.error);
        if (failure) {
          st.failed = true;
          st.wanted = false;
          latest.current.onError(dictationFailureText(failure));
        } else if (isNoSpeechCode(e.error) && !st.wanted && !transcriptText(st.heard)) {
          st.failed = true;
          latest.current.onError(dictationFailureText('silence'));
        }
        // no-speech pendant l'écoute : l'événement « end » qui suit relance l'écoute.
      }),
      on('end', () => {
        if (st.session !== id) return;
        // Les mots non confirmés à la fin de la session restent dans le brouillon.
        st.heard = closeSegment(st.heard);
        st.speaking = false;
        if (st.wanted) {
          // Fin après une phrase ou un silence : on relance, sauf si le service s'arrête en boucle aussitôt.
          st.quickEnds = Date.now() - st.lastStart < 1000 ? st.quickEnds + 1 : 0;
          if (st.quickEnds < 3 && begin()) return;
          if (!st.heard.committed && st.quickEnds >= 3) {
            st.failed = true;
            latest.current.onError(dictationFailureText('no-service'));
          }
        }
        const silent = !st.failed && !st.heard.committed;
        conclude(true);
        if (silent) latest.current.onError(dictationFailureText('silence'));
      }),
    ];

    // Niveau simulé quand le téléphone ne donne pas le volume du micro.
    st.timer = setInterval(() => {
      if (Date.now() - st.lastVolume < 400) return;
      const active = st.speaking || Date.now() - st.lastResult < 500;
      level.current = active ? 0.35 + Math.random() * 0.6 : 0.04 + Math.random() * 0.05;
    }, 90);

    if (!begin()) {
      release();
      latest.current.onError(dictationFailureText('no-service'));
      return;
    }
    setListening(true);
  }, [abortReview, begin, conclude, release, settle, show]);

  /** Arrête l'écoute et garde le texte (les derniers mots arrivent juste après). */
  const stop = useCallback(() => {
    const st = s.current;
    if (!st.wanted) return;
    st.wanted = false;
    setListening(false);
    level.current = 0;
    st.stoppedAt = Date.now();
    if (st.record && !reviewOnFinishOnly && transcriptText(st.heard) && transcriptionWorthRecording()) setReviewing(true);
    const id = st.session;
    try {
      speech?.stop();
    } catch {
      // déjà arrêtée
    }
    // Garde-fou : si le service ne signale jamais la fin, on libère quand même.
    setTimeout(() => {
      if (st.session === id && st.active) conclude(false);
    }, 5000);
  }, [conclude, reviewOnFinishOnly]);

  /** Coupe tout sans toucher au brouillon (envoi pendant la dictée, fermeture de l'écran). */
  const detach = useCallback(() => {
    const st = s.current;
    const wasActive = st.active;
    const { names, files, record } = st;
    abortReview();
    release();
    settle(null);
    if (!wasActive) return;
    try {
      speech?.abort();
    } catch {
      // déjà arrêtée
    }
    // Le module finit d'écrire après l'abandon : on efface un instant plus tard.
    if (record) setTimeout(() => discardRecordings(names, files), 1500);
  }, [abortReview, release, settle]);

  /** Abandonne la dictée : le brouillon redevient ce qu'il était avant, sauf s'il a été modifié après l'arrêt. */
  const cancel = useCallback(() => {
    const st = s.current;
    const base = st.base;
    const restore = st.wanted || ((st.active || st.review !== null) && latest.current.text === st.shown);
    detach();
    if (restore) latest.current.onChangeText(base);
  }, [detach]);

  /** La phrase en cours est-elle enregistrée et peut-elle être relue ? */
  const canReview = useCallback(() => {
    const st = s.current;
    return st.active && st.wanted && st.record && transcriptionWorthRecording();
  }, []);

  /** Arrête l'écoute et rend le texte à utiliser (Whisper, sinon téléphone). null : annulé. */
  const finish = useCallback((): Promise<string | null> => {
    if (!s.current.wanted) return Promise.resolve(null);
    return new Promise((resolve) => {
      s.current.waiter = resolve;
      stop();
    });
  }, [stop]);

  useEffect(() => detach, [detach]);

  /** Signes de parole en cours, pour ne pas envoyer pendant que l'utilisateur parle encore. */
  const activity = useCallback((): VoiceActivity => ({ speaking: s.current.speaking, lastLoudAt: s.current.lastLoudAt }), []);

  // Le texte arrive en direct ; la seule attente est la relecture par Whisper.
  const transcribing = reviewing;
  const statusText = reviewing ? TRANSCRIPTION_WAIT_LABEL : null;

  return { supported, listening, transcribing, statusText, level, start, stop, cancel, detach, activity, canReview, finish };
}
