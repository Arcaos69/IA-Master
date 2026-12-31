// Dictée vocale de la zone de saisie, façon app Claude : gratuite, par la reconnaissance vocale du navigateur
// (Web Speech API : Chrome, Edge, Safari, Samsung Internet). Le texte dicté s'ajoute au brouillon, sans envoyer.
// Application PC (Electron) : la reconnaissance du navigateur ne répond pas ; on enregistre le micro, puis un
// Whisper local transcrit (dictation-desktop.ts). Ailleurs (Firefox…), `supported` vaut false et le bouton explique quoi faire.
import {
  dictationFailureText,
  isSilentAudio,
  micFailureKind,
  transcribingText,
  type VoiceActivity,
} from '@ia-master/core';
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { Platform } from 'react-native';

import { desktopVersion } from '@/lib/bureau';
import { startRecorder, transcribe, type Recorder } from '@/lib/dictation-desktop';

type Alternative = { transcript: string };
type Result = { isFinal: boolean; length: number; [i: number]: Alternative };
type ResultEvent = { results: { length: number; [i: number]: Result } };
type ErrorEvent = { error: string };
type Recognition = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((e: ResultEvent) => void) | null;
  onerror: ((e: ErrorEvent) => void) | null;
  onend: (() => void) | null;
  onspeechstart: (() => void) | null;
  onspeechend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
};
type RecognitionCtor = new () => Recognition;

/** Niveau du micro (0 à 1), lu par l'onde sans faire redessiner la zone de saisie. */
export type LevelRef = RefObject<number>;

function unsupportedMessage(): string {
  return "La dictée n'est pas disponible dans ce navigateur. Essaie Chrome, Edge ou Safari, ou le micro du clavier de ton téléphone.";
}

/** Application PC : enregistrer puis transcrire en local (micro et workers y sont disponibles). */
function isDesktopDictation(): boolean {
  return (
    Platform.OS === 'web' &&
    typeof window !== 'undefined' &&
    desktopVersion() !== null &&
    typeof Worker !== 'undefined' &&
    Boolean(navigator.mediaDevices?.getUserMedia)
  );
}

function recognitionCtor(): RecognitionCtor | null {
  // Application PC : la reconnaissance vocale du navigateur existe en apparence mais ne répond pas.
  if (Platform.OS !== 'web' || typeof window === 'undefined' || desktopVersion() !== null) return null;
  const w = window as unknown as { SpeechRecognition?: RecognitionCtor; webkitSpeechRecognition?: RecognitionCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

/** Téléphone ou tablette : on n'ouvre pas un 2e flux micro pour l'onde (Android le refuse pendant la dictée). */
function isMobile(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent;
  return /Android|iPhone|iPad|iPod/i.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
}

const isAndroid = () => typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent);

/** Ajoute le texte dicté au brouillon : espace entre les deux, majuscule en début de phrase. */
export function appendDictation(base: string, spoken: string): string {
  const words = spoken.replace(/\s+/g, ' ').trim();
  if (!words) return base;
  const head = base.replace(/[ \t]+$/, '');
  const sentenceStart = head.trim() === '' || /[.!?…:]$|\n$/.test(head);
  const piece = sentenceStart ? words.charAt(0).toLocaleUpperCase('fr-FR') + words.slice(1) : words;
  if (head === '') return piece;
  return /\n$/.test(head) ? head + piece : `${head} ${piece}`;
}

function errorText(code: string): string | null {
  switch (code) {
    case 'not-allowed':
    case 'service-not-allowed':
      return 'Micro refusé. Autorise le micro pour ce site dans les réglages du navigateur, puis réessaie.';
    case 'audio-capture':
      return 'Aucun micro trouvé sur cet appareil.';
    case 'network':
      return "La dictée n'a pas pu joindre le service de reconnaissance vocale. Vérifie ta connexion.";
    case 'language-not-supported':
      return "Ce navigateur ne reconnaît pas le français pour la dictée.";
    default:
      return null; // no-speech, aborted : rien à signaler
  }
}

type Options = {
  text: string;
  onChangeText: (text: string) => void;
  onError: (message: string | null) => void;
  /** Android seulement (voir dictation.native.ts) : sans effet ici. */
  reviewOnFinishOnly?: boolean;
};

/** La relecture par Whisper chez Groq n'existe que sur Android (dictation.native.ts). */
export function canRecordSpeech(): boolean {
  return false;
}

export function useDictation({ text, onChangeText, onError }: Options) {
  const [desktop] = useState(isDesktopDictation);
  const [supported] = useState(() => desktop || recognitionCtor() !== null);
  const [listening, setListening] = useState(false);
  // Application PC : enregistrement terminé, texte en cours de transcription (et téléchargement du modèle).
  const [transcribing, setTranscribing] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const level = useRef(0);

  // L'état vit dans une référence : les rappels du navigateur arrivent hors du cycle de rendu.
  const s = useRef({
    rec: null as Recognition | null,
    wanted: false,
    base: '',
    committed: '',
    session: '',
    lastStart: 0,
    quickEnds: 0,
    speaking: false,
    lastResult: 0,
    stream: null as MediaStream | null,
    audio: null as AudioContext | null,
    timer: 0 as ReturnType<typeof setInterval> | 0,
    recorder: null as Recorder | null,
    starting: false,
    cancelJob: null as (() => void) | null,
  });
  const latest = useRef({ text, onChangeText, onError });
  useEffect(() => {
    latest.current = { text, onChangeText, onError };
  });
  const relaunch = useRef<() => void>(() => {});

  const show = useCallback((interim: string) => {
    const st = s.current;
    latest.current.onChangeText(appendDictation(st.base, [st.committed, st.session, interim].join(' ')));
  }, []);

  const release = useCallback(() => {
    const st = s.current;
    st.rec = null;
    if (st.timer) clearInterval(st.timer);
    st.timer = 0;
    st.stream?.getTracks().forEach((t) => t.stop());
    st.stream = null;
    st.audio?.close().catch(() => {});
    st.audio = null;
    level.current = 0;
    setListening(false);
  }, []);

  /** Niveau du micro pour l'onde : vrai signal sur ordinateur, signal simulé (voix détectée) sur téléphone. */
  const startLevels = useCallback(async () => {
    const st = s.current;
    st.timer = setInterval(() => {
      if (st.stream) return;
      const active = st.speaking || Date.now() - st.lastResult < 500;
      level.current = active ? 0.35 + Math.random() * 0.6 : 0.04 + Math.random() * 0.05;
    }, 90);
    if (isMobile() || !navigator.mediaDevices?.getUserMedia) return;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!st.wanted) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const audio = new Ctx();
      const analyser = audio.createAnalyser();
      analyser.fftSize = 512;
      audio.createMediaStreamSource(stream).connect(analyser);
      const buf = new Uint8Array(analyser.fftSize);
      st.stream = stream;
      st.audio = audio;
      const tick = () => {
        if (st.stream !== stream) return;
        analyser.getByteTimeDomainData(buf);
        let sum = 0;
        for (const v of buf) sum += ((v - 128) / 128) ** 2;
        level.current = Math.min(1, Math.sqrt(sum / buf.length) * 5);
        requestAnimationFrame(tick);
      };
      tick();
    } catch {
      // Pas d'onde réelle : le signal simulé prend le relais.
    }
  }, []);

  const launch = useCallback(() => {
    const Ctor = recognitionCtor();
    const st = s.current;
    if (!Ctor) return;
    const rec = new Ctor();
    rec.lang = 'fr-FR';
    // Android répète les phrases en mode continu : on y relance une écoute courte à chaque fin de phrase.
    rec.continuous = !isAndroid();
    rec.interimResults = true;
    rec.maxAlternatives = 1;
    st.session = '';
    rec.onresult = (e) => {
      if (st.rec !== rec) return;
      let final = '';
      let interim = '';
      for (let i = 0; i < e.results.length; i++) {
        const r = e.results[i];
        if (r.isFinal) final += ` ${r[0].transcript}`;
        else interim += ` ${r[0].transcript}`;
      }
      st.session = final.trim();
      st.lastResult = Date.now();
      show(st.wanted ? interim : '');
    };
    rec.onspeechstart = () => (st.speaking = true);
    rec.onspeechend = () => (st.speaking = false);
    rec.onerror = (e) => {
      if (st.rec !== rec) return;
      const msg = errorText(e.error);
      if (msg) {
        st.wanted = false;
        latest.current.onError(msg);
      }
    };
    rec.onend = () => {
      if (st.rec !== rec) return;
      st.committed = [st.committed, st.session].join(' ').trim();
      st.session = '';
      st.speaking = false;
      if (st.wanted) {
        // Fin après un silence : on relance, sauf si le navigateur s'arrête en boucle aussitôt.
        st.quickEnds = Date.now() - st.lastStart < 1000 ? st.quickEnds + 1 : 0;
        if (st.quickEnds < 3) {
          try {
            relaunch.current();
            return;
          } catch {
            // relance impossible : on termine proprement
          }
        }
      }
      show('');
      release();
    };
    st.rec = rec;
    st.lastStart = Date.now();
    rec.start();
  }, [release, show]);
  useEffect(() => {
    relaunch.current = launch;
  }, [launch]);

  /** Application PC : coupe l'enregistrement et le travail en cours, sans toucher au brouillon. */
  const releaseDesktop = useCallback(() => {
    const st = s.current;
    st.starting = false;
    st.recorder?.discard();
    st.recorder = null;
    st.cancelJob?.();
    st.cancelJob = null;
    level.current = 0;
    setListening(false);
    setTranscribing(false);
    setProgress(null);
  }, []);

  const stopDesktop = useCallback(() => {
    const st = s.current;
    const recorder = st.recorder;
    if (!recorder) return;
    st.recorder = null;
    const samples = recorder.finish();
    setListening(false);
    if (isSilentAudio(samples)) {
      latest.current.onError(dictationFailureText('silence'));
      return;
    }
    setProgress(null);
    setTranscribing(true);
    st.cancelJob = transcribe(
      samples,
      (percent) => setProgress(percent),
      (result) => {
        st.cancelJob = null;
        setTranscribing(false);
        setProgress(null);
        if ('failure' in result) {
          latest.current.onError(dictationFailureText(result.failure));
        } else if (!result.text.trim()) {
          latest.current.onError(dictationFailureText('silence'));
        } else {
          // Le brouillon n'a pas bougé pendant l'enregistrement : le texte s'ajoute à ce qui est écrit à l'arrivée.
          latest.current.onChangeText(appendDictation(latest.current.text, result.text));
        }
      },
    );
  }, []);

  const startDesktop = useCallback(async () => {
    const st = s.current;
    if (st.recorder || st.starting || st.cancelJob) return;
    latest.current.onError(null);
    st.starting = true;
    try {
      const recorder = await startRecorder(
        (v) => (level.current = v),
        () => stopDesktop(), // 2 minutes atteintes : arrêt automatique puis transcription
      );
      if (!st.starting) {
        recorder.discard(); // annulé pendant l'ouverture du micro
        return;
      }
      st.starting = false;
      st.recorder = recorder;
      setListening(true);
    } catch (e) {
      st.starting = false;
      latest.current.onError(dictationFailureText(micFailureKind((e as { name?: string } | null)?.name)));
    }
  }, [stopDesktop]);

  const start = useCallback(() => {
    if (desktop) {
      void startDesktop();
      return;
    }
    if (!recognitionCtor()) {
      latest.current.onError(unsupportedMessage());
      return;
    }
    const st = s.current;
    if (st.rec) return;
    latest.current.onError(null);
    Object.assign(st, { wanted: true, base: latest.current.text, committed: '', session: '', quickEnds: 0, speaking: false });
    try {
      launch();
    } catch {
      latest.current.onError(unsupportedMessage());
      release();
      return;
    }
    setListening(true);
    void startLevels();
  }, [desktop, launch, release, startDesktop, startLevels]);

  /** Arrête l'écoute et garde le texte (les derniers mots arrivent juste après). */
  const stop = useCallback(() => {
    if (desktop) {
      stopDesktop();
      return;
    }
    const st = s.current;
    st.wanted = false;
    setListening(false);
    st.rec?.stop();
  }, [desktop, stopDesktop]);

  /** Coupe tout sans toucher au brouillon (envoi pendant la dictée, fermeture de l'écran). */
  const detach = useCallback(() => {
    if (desktop) {
      releaseDesktop();
      return;
    }
    const st = s.current;
    st.wanted = false;
    const rec = st.rec;
    release();
    rec?.abort();
  }, [desktop, release, releaseDesktop]);

  /** Abandonne la dictée : le brouillon redevient ce qu'il était avant. */
  const cancel = useCallback(() => {
    detach();
    // Application PC : le brouillon n'a pas été touché pendant l'enregistrement, rien à remettre.
    if (!desktop) latest.current.onChangeText(s.current.base);
  }, [desktop, detach]);

  useEffect(() => detach, [detach]);

  /** Web et PC : seul le texte reconnu décide de la fin de phrase (voir dictation.native.ts pour le téléphone). */
  const activity = useCallback((): VoiceActivity => ({ speaking: false, lastLoudAt: 0 }), []);

  /** Texte de la rangée pendant la transcription (ou le téléchargement du modèle) ; null sinon. */
  const statusText = transcribing ? transcribingText(progress) : null;

  const canReview = useCallback(() => false, []);
  const finish = useCallback(async (): Promise<string | null> => null, []);

  return { supported, listening, transcribing, statusText, level, start, stop, cancel, detach, activity, canReview, finish };
}
