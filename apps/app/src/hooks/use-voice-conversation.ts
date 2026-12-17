// Conversation vocale : écoute → envoi → attente → lecture → écoute, en boucle, sans toucher l'écran.
// Tout est gratuit et sur l'appareil : la dictée existante écoute (useDictation), la synthèse vocale lit (voice-speech).
// Fin de phrase : ~1,5 s sans nouveau mot (web, Android) ou sans voix au niveau du micro (PC, Whisper) — voir @ia-master/core.
// Le micro est coupé pendant l'envoi, l'attente et la lecture. Tout se coupe à la fermeture de l'écran.
import {
  cleanForSpeech,
  createEndpointDetector,
  dictationFailureText,
  INITIAL_VOICE_STATE,
  micShouldBeOpen,
  pickVoice,
  SPOKEN_ERROR_TEXT,
  takeSpeechChunks,
  VOICE_END_SILENCE_MS,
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
  const silenceTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const restarts = useRef<number[]>([]);
  const latest = useRef({ messages, onSend, sendError });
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

  const clearSilence = useCallback(() => {
    if (silenceTimer.current) clearTimeout(silenceTimer.current);
    silenceTimer.current = null;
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
  const commit = useCallback(() => {
    clearSilence();
    const spoken = liveRef.current.replace(/\s+/g, ' ').trim();
    if (!spoken) return;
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
  }, [clearSilence, go, resetSpeaker]);

  const onText = useCallback(
    (text: string) => {
      if (!micShouldBeOpen(stateRef.current)) return;
      liveRef.current = text;
      setLive(text);
      clearSilence();
      if (!text.trim()) return;
      // PC : le texte n'arrive qu'à la fin de la transcription, on l'envoie tout de suite.
      if (desktop) commit();
      else silenceTimer.current = setTimeout(commit, VOICE_END_SILENCE_MS);
    },
    [clearSilence, commit, desktop],
  );

  const onError = useCallback(
    (message: string | null) => {
      if (message === null) return;
      if (message === SILENCE_TEXT) return; // rien entendu : on réécoute
      setNotice(message);
      setFatal(true);
      go({ type: 'pause' });
    },
    [go],
  );

  const dictation = useDictation({ text: '', onChangeText: onText, onError });
  const { start: startMic, detach: detachMic, stop: stopMic, level, listening, transcribing, supported } = dictation;

  // Le micro : ouvert seulement en écoute (hors pause), fermé le reste du temps.
  useEffect(() => {
    if (!micShouldBeOpen(state) || fatal) {
      detachMic();
      clearSilence();
      return;
    }
    if (listening || transcribing) return;
    // Android et PC : le moteur s'arrête seul. Une phrase reconnue en cours part tout de suite.
    if (liveRef.current.trim() && !desktop) {
      commit();
      return;
    }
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
  }, [state, fatal, listening, transcribing, desktop, startMic, detachMic, clearSilence, commit, go]);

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
      go({ type: 'resume' });
    } else {
      clearSilence();
      liveRef.current = '';
      setLive('');
      go({ type: 'pause' });
    }
  }, [clearSilence, go]);

  // Fermeture de l'écran : plus de voix, plus de micro, plus de minuterie.
  useEffect(
    () => () => {
      cancelSpeech();
      if (silenceTimer.current) clearTimeout(silenceTimer.current);
    },
    [],
  );

  const stopAll = useCallback(() => {
    cancelSpeech();
    clearSilence();
    detachMic();
  }, [clearSilence, detachMic]);

  const label = voicePhaseLabel(state);
  return {
    supported,
    state,
    label,
    /** PC : transcription en cours (ou téléchargement du modèle), à montrer sous l'état. */
    transcribingText: dictation.statusText,
    live,
    said,
    reply,
    notice,
    level,
    togglePause,
    interrupt,
    stopAll,
  };
}
