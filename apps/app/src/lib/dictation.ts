// Dictée vocale de la zone de saisie, façon app Claude : gratuite, par la reconnaissance vocale du navigateur
// (Web Speech API : Chrome, Edge, Safari, Samsung Internet). Le texte dicté s'ajoute au brouillon, sans envoyer.
// Ailleurs (Firefox, appli native), `supported` vaut false et le bouton micro explique quoi faire.
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { Platform } from 'react-native';

import { desktopVersion } from '@/lib/bureau';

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
  return desktopVersion() !== null
    ? "La dictée d'IA Master n'existe pas dans l'application PC. Clique dans la zone de saisie, puis appuie sur Windows + H : Windows écrit ce que tu dis."
    : "La dictée n'est pas disponible dans ce navigateur. Essaie Chrome, Edge ou Safari, ou le micro du clavier de ton téléphone.";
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
};

export function useDictation({ text, onChangeText, onError }: Options) {
  const [supported] = useState(() => recognitionCtor() !== null);
  const [listening, setListening] = useState(false);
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

  const start = useCallback(() => {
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
  }, [launch, release, startLevels]);

  /** Arrête l'écoute et garde le texte (les derniers mots arrivent juste après). */
  const stop = useCallback(() => {
    const st = s.current;
    st.wanted = false;
    setListening(false);
    st.rec?.stop();
  }, []);

  /** Coupe tout sans toucher au brouillon (envoi pendant la dictée, fermeture de l'écran). */
  const detach = useCallback(() => {
    const st = s.current;
    st.wanted = false;
    const rec = st.rec;
    release();
    rec?.abort();
  }, [release]);

  /** Abandonne la dictée : le brouillon redevient ce qu'il était avant. */
  const cancel = useCallback(() => {
    detach();
    latest.current.onChangeText(s.current.base);
  }, [detach]);

  useEffect(() => detach, [detach]);

  return { supported, listening, level, start, stop, cancel, detach };
}
