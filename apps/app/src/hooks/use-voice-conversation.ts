// Conversation vocale : écoute → envoi → attente → lecture → écoute, en boucle, sans toucher l'écran.
// Tout est gratuit et sur l'appareil : la dictée existante écoute (useDictation), la synthèse vocale lit (voice-speech).
// Fin de phrase : ~2 s sans nouveau mot, plus après un mot de liaison (web, Android), ou ~1,5 s sans voix au niveau du
// micro (PC, Whisper) — voir @ia-master/core.
// Le micro est coupé pendant l'envoi, l'attente et la lecture. Tout se coupe à la fermeture de l'écran.
import {
  cleanForSpeech,
  createEndpointDetector,
  dictationFailureText,
  INITIAL_VOICE_STATE,
  micShouldBeOpen,
  pickVoice,
  shouldSendUtterance,
  SPOKEN_ERROR_TEXT,
  takeSpeechChunks,
  VOICE_SPEED_RATES,
  voicePhaseLabel,
  voiceReducer,
  type DeviceVoice,
  type VoiceEvent,
  type VoiceState,
} from '@ia-master/core';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Platform } from 'react-native';

import { getVoicePreferences } from '@/hooks/use-voice-preferences';
import { desktopVersion } from '@/lib/bureau';
import { useDictation } from '@/lib/dictation';
import { cancelSpeech, listDeviceVoices, speakNow } from '@/lib/voice-speech';

export type VoiceMessage = { id: string; role: string; content: string; status?: string | null };

type Options = {
  messages: readonly VoiceMessage[];
  /** Envoie le texte dit par le même chemin que le bouton Envoyer. false : refusé (pas d'IA prête, envoi déjà en cours…). */
  onSend: (text: string) => boolean;
  /** Message d'erreur d'envoi de la discussion (null : aucun). Dit à voix haute si la réponse n'arrive jamais. */
  sendError: string | null;
};

const SILENCE_TEXT = dictationFailureText('silence');
const MAX_RESTARTS = 6;
const RESTART_WINDOW_MS = 12_000;

export function useVoiceConversation({ messages, onSend, sendError }: Options) {
  const stateRef = useRef<VoiceState>(INITIAL_VOICE_STATE);
  const [state, setState] = useState<VoiceState>(INITIAL_VOICE_STATE);
  const [live, setLive] = useState('');
  const [said, setSaid] = useState('');
  const [reply, setReply] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [fatal, setFatal] = useState(false);

  const go = useCallback((event: VoiceEvent) => {
    const next = voiceReducer(stateRef.current, event);
    if (next !== stateRef.current) {
      stateRef.current = next;
      setState(next);
    }
    return next;
  }, []);

  const desktop = Platform.OS === 'web' && desktopVersion() !== null;
  const liveRef = useRef('');
  /** Instants des premiers et des derniers mots de la phrase en cours. */
  const heardAt = useRef({ first: 0, last: 0 });
  const restarts = useRef<number[]>([]);
  const latest = useRef({ messages, onSend, sendError });
  /** Relecture de la phrase (Android) : branchée plus bas, une fois la dictée créée. */
  const reviewer = useRef<{ canReview: () => boolean; finish: () => Promise<string | null> } | null>(null);
  useEffect(() => {
    latest.current = { messages, onSend, sendError };
  });

  // Lecture : file des phrases, position déjà lue dans le texte nettoyé, réponse suivie.
  const speaker = useRef({
    queue: [] as string[],
    busy: false,
    next: 0,
    final: false,
    replyId: null as string | null,
    baseline: null as string | null,
    ignored: new Set<string>(),
    failures: 0,
  });
  const voices = useRef<DeviceVoice[]>([]);
  useEffect(() => {
    let alive = true;
    void listDeviceVoices().then((v) => {
      if (alive) voices.current = v;
    });
    return () => {
      alive = false;
    };
  }, []);

  const resetSpeaker = useCallback(() => {
    const sp = speaker.current;
    sp.queue = [];
    sp.busy = false;
    sp.next = 0;
    sp.final = false;
    sp.replyId = null;
    sp.failures = 0;
  }, []);

  const finishSpeaking = useCallback(() => {
    resetSpeaker();
    go({ type: 'speak-end' });
  }, [go, resetSpeaker]);

  const pumpRef = useRef<() => void>(() => {});
  const pump = useCallback(() => {
    const sp = speaker.current;
    if (sp.busy) return;
    const chunk = sp.queue.shift();
    if (chunk === undefined) {
      if (sp.final) finishSpeaking();
      return;
    }
    const prefs = getVoicePreferences();
    sp.busy = true;
    speakNow(chunk, {
      voiceId: pickVoice(voices.current, prefs.voice)?.id ?? null,
      rate: VOICE_SPEED_RATES[prefs.speed],
      onDone: (ok) => {
        sp.busy = false;
        if (!ok) {
          sp.failures += 1;
          if (sp.failures === 1) setNotice('La lecture à voix haute a échoué. La réponse reste écrite dans la discussion.');
          sp.queue = [];
          sp.final = true;
        }
        pumpRef.current();
      },
    });
  }, [finishSpeaking]);
  useEffect(() => {
    pumpRef.current = pump;
  }, [pump]);

  const enqueue = useCallback(
    (chunks: string[], final: boolean) => {
      const sp = speaker.current;
      if (chunks.length > 0) {
        sp.queue.push(...chunks);
        go({ type: 'speak-start' });
      }
      if (final) sp.final = true;
      pump();
    },
    [go, pump],
  );

  // Envoi de la phrase reconnue, par le chemin du bouton Envoyer.
  const dispatch = useCallback((spoken: string) => {
    if (go({ type: 'utterance', text: spoken }).phase !== 'sending') return;
    liveRef.current = '';
    setLive('');
    setSaid(spoken);
    setNotice(null);
    const msgs = latest.current.messages;
    const lastAssistant = [...msgs].reverse().find((m) => m.role === 'assistant');
    const sp = speaker.current;
    resetSpeaker();
    sp.baseline = lastAssistant?.id ?? null;
    if (latest.current.onSend(spoken)) {
      setReply('');
      go({ type: 'sent' });
    } else {
      setNotice('Je n’ai pas pu envoyer ton message pour l’instant. Réessaie dans un instant.');
      go({ type: 'send-failed' });
    }
  }, [go, resetSpeaker]);

  const commit = useCallback(() => {
    const spoken = liveRef.current.replace(/\s+/g, ' ').trim();
    if (!spoken) return;
    const review = reviewer.current;
    if (!review?.canReview()) {
      dispatch(spoken);
      return;
    }
    if (go({ type: 'review' }).phase !== 'reviewing') return;
    setSaid(spoken);
    setNotice(null);
    void review.finish().then((text) => {
      // null : pause ou écran quitté. La phase vérifiée évite tout second envoi.
      if (text === null || stateRef.current.phase !== 'reviewing') return;
      dispatch(text.replace(/\s+/g, ' ').trim() || spoken);
    });
  }, [dispatch, go]);

  const onText = useCallback(
    (text: string) => {
      if (!micShouldBeOpen(stateRef.current)) return;
      if (text !== liveRef.current) {
        const now = Date.now();
        if (!liveRef.current.trim()) heardAt.current.first = now;
        heardAt.current.last = now;
      }
      liveRef.current = text;
      setLive(text);
      // PC : le texte n'arrive qu'à la fin de la transcription, on l'envoie tout de suite.
      if (desktop && text.trim()) commit();
    },
    [commit, desktop],
  );

  const onError = useCallback(
    (message: string | null) => {
      if (message === null) return;
      // La phrase est dite et en cours de relecture : une erreur à l'arrêt du micro ne la perd pas.
      if (stateRef.current.phase === 'reviewing') return;
      if (message === SILENCE_TEXT) return; // rien entendu : on réécoute
      setNotice(message);
      setFatal(true);
      go({ type: 'pause' });
    },
    [go],
  );

  // `text: live` : si l'écoute est relancée au milieu d'une phrase, les mots déjà reconnus sont gardés.
  const dictation = useDictation({ text: live, onChangeText: onText, onError, reviewOnFinishOnly: true });
  const { start: startMic, detach: detachMic, stop: stopMic, level, listening, transcribing, supported, activity } = dictation;
  const { canReview, finish } = dictation;
  useEffect(() => {
    reviewer.current = { canReview, finish };
  }, [canReview, finish]);

  // Le micro : ouvert seulement en écoute (hors pause), fermé le reste du temps.
  useEffect(() => {
    // Relecture en cours : le micro s'arrête de lui-même, le couper ici abandonnerait la phrase.
    if (state.phase === 'reviewing' && !fatal) return;
    if (!micShouldBeOpen(state) || fatal) {
      detachMic();
      return;
    }
    if (listening || transcribing) return;
    // Le moteur s'est arrêté seul : on le relance. Une phrase en cours attend son délai de silence, comme d'habitude.
    const timer = setTimeout(() => {
      const now = Date.now();
      restarts.current = restarts.current.filter((t) => now - t < RESTART_WINDOW_MS);
      if (restarts.current.length >= MAX_RESTARTS) {
        setNotice('Le micro ne répond pas. Appuie sur le micro pour réessayer.');
        setFatal(true);
        go({ type: 'pause' });
        return;
      }
      restarts.current.push(now);
      startMic();
    }, 350);
    return () => clearTimeout(timer);
  }, [state, fatal, listening, transcribing, startMic, detachMic, go]);

  // Envoi quand l'utilisateur a fini de parler (web et téléphone).
  const pending = !desktop && micShouldBeOpen(state) && live.trim() !== '';
  useEffect(() => {
    if (!pending) return;
    const timer = setInterval(() => {
      const { first, last } = heardAt.current;
      const check = { now: Date.now(), text: liveRef.current, firstAt: first, textAt: last, ...activity() };
      if (shouldSendUtterance(check)) commit();
    }, 200);
    return () => clearInterval(timer);
  }, [pending, activity, commit]);

  // PC : la fin de phrase se lit sur le niveau du micro ; puis l'enregistrement part en transcription.
  useEffect(() => {
    if (!desktop || !listening || !micShouldBeOpen(state)) return;
    const detector = createEndpointDetector();
    const timer = setInterval(() => {
      if (detector.feed(level.current, Date.now()) === 'end') {
        clearInterval(timer);
        stopMic();
      }
    }, 80);
    return () => clearInterval(timer);
  }, [desktop, listening, state, level, stopMic]);

  // Réponse de l'IA : lue phrase par phrase dès qu'elle arrive.
  useEffect(() => {
    const phase = state.phase;
    if (phase !== 'waiting' && phase !== 'speaking') return;
    const sp = speaker.current;
    const lastAssistant = [...messages].reverse().find((m) => m.role === 'assistant');
    if (!lastAssistant || lastAssistant.id === sp.baseline || sp.ignored.has(lastAssistant.id)) {
      // Pas de réponse : l'envoi a échoué côté discussion ? On le dit, puis on réécoute.
      if (phase === 'waiting' && sendError && !sp.final) {
        setNotice(sendError);
        enqueue([SPOKEN_ERROR_TEXT], true);
      }
      return;
    }
    if (sp.replyId !== lastAssistant.id) {
      resetSpeaker();
      sp.replyId = lastAssistant.id;
    }
    const status = lastAssistant.status ?? null;
    if (status === 'cancelled' || status === 'cancel_requested') {
      sp.ignored.add(lastAssistant.id);
      cancelSpeech();
      finishSpeaking();
      return;
    }
    if (status === 'error') {
      if (!sp.final) {
        setReply('');
        sp.queue = [];
        enqueue([SPOKEN_ERROR_TEXT], true);
      }
      return;
    }
    if (sp.final) return;
    const clean = cleanForSpeech(lastAssistant.content);
    setReply(clean);
    const done = status === 'done';
    const { chunks, next } = takeSpeechChunks(clean, sp.next, done);
    sp.next = next;
    enqueue(chunks, done);
  }, [messages, sendError, state.phase, enqueue, finishSpeaking, resetSpeaker]);

  /** Appui pendant que l'IA parle : on la coupe et on se remet à écouter. */
  const interrupt = useCallback(() => {
    if (stateRef.current.phase !== 'speaking') return;
    const sp = speaker.current;
    if (sp.replyId) sp.ignored.add(sp.replyId);
    cancelSpeech();
    resetSpeaker();
    go({ type: 'interrupt' });
  }, [go, resetSpeaker]);

  /** Bouton micro : pause, ou reprise (et nouvel essai si le micro avait échoué). */
  const togglePause = useCallback(() => {
    if (stateRef.current.paused) {
      setFatal(false);
      setNotice(null);
      restarts.current = [];
      // Une phrase gardée après une panne : le délai de silence repart de maintenant.
      heardAt.current = { first: Date.now(), last: Date.now() };
      go({ type: 'resume' });
    } else {
      liveRef.current = '';
      setLive('');
      go({ type: 'pause' });
    }
  }, [go]);

  // Fermeture de l'écran : plus de voix (le micro et les minuteries se coupent avec leurs effets).
  useEffect(() => () => cancelSpeech(), []);

  const stopAll = useCallback(() => {
    cancelSpeech();
    detachMic();
  }, [detachMic]);

  const label = voicePhaseLabel(state);
  return {
    supported,
    state,
    label,
    /** PC : transcription en cours (ou téléchargement du modèle), à montrer sous l'état. */
    transcribingText: state.phase === 'reviewing' ? null : dictation.statusText,
    live,
    said,
    reply,
    notice,
    /** Le micro ou le service a échoué : le bouton micro sert à réessayer. */
    failed: fatal,
    /** Envoie la phrase reconnue sans attendre le silence. */
    sendNow: commit,
    level,
    togglePause,
    interrupt,
    stopAll,
  };
}
