import {
  attachmentKind,
  compareMessages,
  defaultChoice,
  steerClaudeChoice,
  draftKey,
  enqueue,
  nextToSend,
  parseQueue,
  queueKey,
  removeFromQueue,
  restoreToDraft,
  serializeQueue,
  type QueuedMessage,
  findModel,
  splitCodeBlocks,
  shortModelLabel,
  shortProfileLabel,
  formatSize,
  messageCopyText,
  MAX_ATTACHMENTS,
  bottomInset,
  mergeMessage,
  mergeMessages,
  nextShown,
  olderToFetch,
  previousLabel,
  hiddenCount,
  latestQuestion,
  MESSAGES_LOAD,
  MESSAGES_PAGE,
  masterEffortFor,
  masterInitialChoice,
  questionState,
  savedChoice,
  type Attachment,
  type Chat,
  type ChatMessage,
  type QuestionState,
  visibleFrom,
  windowStartId,
} from '@ia-master/core';
import { Link, useRouter } from 'expo-router';
import * as WebBrowser from 'expo-web-browser';
import { memo, useCallback, useEffect, useMemo, useRef, useState, type ComponentRef, type ReactNode } from 'react';
import {
  Image,
  KeyboardAvoidingView,
  Linking,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { targetKey } from '@/components/ai-picker';
import { CodeBlock } from '@/components/code-block';
import { ConversationBackdrop, textZoneProps } from '@/components/conversation-backdrop';
import { MarkdownView } from '@/components/markdown-view';
import { Composer, type PendingFile, type QuickAction } from '@/components/composer';
import { CopyButton } from '@/components/copy-button';
import { AutoNote, MasterContent, type QuestionAnswer, ReportCard } from '@/components/master-parts';
import { QuestionPanel } from '@/components/question-parts';
import { SendQueueList } from '@/components/send-queue-list';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { ConfirmDelete } from '@/components/ui/confirm-delete';
import { Accent, BottomTabInset, LinkTap, MaxContentWidth, Spacing, Radius, Tap } from '@/constants/theme';
import { useAndroidKeyboardGap } from '@/hooks/use-android-keyboard-gap';
import { useEngines } from '@/hooks/use-engines';
import { useQuotas } from '@/hooks/use-quotas';
import { useRevealedText } from '@/hooks/use-reveal';
import { useTheme } from '@/hooks/use-theme';
import { useAiChoice } from '@/lib/ai-choices';
import {
  attachmentUrl,
  deleteChat,
  getChat,
  listMessages,
  sendMessage,
  stopReply,
  uploadAttachment,
  watchChat,
  type PickedFile,
} from '@/lib/chat';
import { errorMessage } from '@/lib/errors';
import { useOpenQuestions } from '@/lib/open-questions';
import { useFileDrop } from '@/lib/web-files';

export type { QuickAction };

const isWeb = Platform.OS === 'web';

/** Libère un aperçu local (blob:) ; les autres adresses ne demandent rien. */
function forgetPreview(url?: string) {
  if (url?.startsWith('blob:')) URL.revokeObjectURL(url);
}

/** Brouillon d'une discussion dans le stockage local (absent pendant le rendu statique du web). */
function readDraft(chatId: string): string {
  try {
    return (typeof localStorage !== 'undefined' && localStorage.getItem(draftKey(chatId))) || '';
  } catch {
    return '';
  }
}
function writeDraft(chatId: string, text: string) {
  try {
    if (typeof localStorage === 'undefined') return;
    if (text) localStorage.setItem(draftKey(chatId), text);
    else localStorage.removeItem(draftKey(chatId));
  } catch {
    // Stockage plein ou refusé : le brouillon n'est simplement pas gardé.
  }
}
/** File d'attente d'une discussion dans le stockage local (même mécanisme que le brouillon). */
function readQueue(chatId: string): QueuedMessage[] {
  try {
    return parseQueue(typeof localStorage !== 'undefined' ? localStorage.getItem(queueKey(chatId)) : null);
  } catch {
    return [];
  }
}
function writeQueue(chatId: string, items: QueuedMessage[]) {
  try {
    if (typeof localStorage === 'undefined') return;
    if (items.length > 0) localStorage.setItem(queueKey(chatId), serializeQueue(items));
    else localStorage.removeItem(queueKey(chatId));
  } catch {
    // Stockage plein ou refusé : la file n'est simplement pas gardée.
  }
}
const ACTIVE = ['pending', 'running', 'cancel_requested'];

type ChatViewProps = {
  chatId: string;
  recommendedModelId?: string;
  /** Remplace le lien de retour et le titre en haut de la discussion. */
  header?: ReactNode;
  /** Ancienne conversation de pilotage : comptes Claude seulement, modèle imposé (le Master, lui, suit le choix de l'utilisateur). */
  pilot?: { model: string; effortLabel: string };
  quickActions?: readonly QuickAction[];
  /** Le Master d'un projet : les blocs d'action de ses réponses s'affichent comme des cartes avec leur état. */
  master?: boolean;
  /** Conversation en lecture seule (session de Claude Code) : pas de zone de saisie, cette phrase la remplace. */
  readOnly?: string;
  /** Nom affiché au-dessus des messages « de l'utilisateur » (ex. « Prompt du Master » dans une session de travail). */
  userLabel?: string;
  /** Texte d'une conversation encore vide. */
  emptyText?: string;
  /** Défile jusqu'au dernier message à chaque nouveauté (désactivé quand l'en-tête est long et doit rester visible). */
  stickToEnd?: boolean;
  /** Pas de place réservée en haut pour la barre d'onglets flottante du web (une autre barre est déjà posée au-dessus). */
  compactTop?: boolean;
  /** Couleur du fond animé (celle du projet) ; vermillon par défaut. */
  tint?: string;
};

export function ChatView({
  chatId,
  recommendedModelId,
  header,
  pilot,
  quickActions,
  master,
  readOnly,
  userLabel,
  emptyText,
  stickToEnd = true,
  compactTop = false,
  tint,
}: ChatViewProps) {
  const theme = useTheme();
  const router = useRouter();
  const engineState = useEngines();
  const { engines, isOnline, loading: enginesLoading } = engineState;
  // Ancien pilotage : seulement les comptes Claude, avec le seul modèle prévu. Le Master propose toutes les IA prêtes.
  const targets = useMemo(
    () =>
      pilot
        ? engineState.targets
            .filter((t) => t.profile.tool === 'claude')
            .map((t) => ({ ...t, profile: { ...t.profile, models: t.profile.models.filter((m) => m.id === pilot.model) } }))
        : engineState.targets,
    [engineState.targets, pilot],
  );
  // Master : l'IA choisie par l'utilisateur dans Réglages (rien de choisi : Claude Opus, comme avant).
  const aiChoice = useAiChoice(!!master);
  const input = useRef<ComponentRef<typeof TextInput>>(null);
  const [chat, setChat] = useState<Chat | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  /** Premier message affiché : seuls les derniers sont montés (les anciens se déplient par paquets), la fenêtre ne glisse pas. */
  const [firstId, setFirstId] = useState<string | null>(null);
  /** Messages plus anciens encore sur le serveur (non lus). */
  const [olderOnServer, setOlderOnServer] = useState(0);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const messagesRef = useRef<ChatMessage[]>([]);
  const olderRef = useRef(0);
  const firstIdRef = useRef<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [files, setFiles] = useState<Attachment[]>([]);
  const [pending, setPending] = useState<PendingFile[]>([]);
  // Aperçus locaux des images jointes (avant l'envoi), par chemin de fichier.
  const [previews, setPreviews] = useState<Record<string, string>>({});
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  /** Antoine est en bas de la conversation : la réponse qui s'écrit reste visible. S'il remonte lire, on ne le dérange pas. */
  const atEnd = useRef(true);
  /** Hauteur précédente du contenu : seul un contenu qui grandit fait suivre (replier un en-tête ne fait pas défiler). */
  const lastHeight = useRef(0);
  /** Position de lecture et hauteur du contenu avant l'ajout de messages plus anciens (pour ne pas sauter). */
  const offsetY = useRef(0);
  const anchor = useRef<{ height: number; y: number } | null>(null);
  /** Antoine a remonté : bouton « ↓ » ; `fresh` : du nouveau est arrivé pendant qu'il lisait plus haut. */
  const [away, setAway] = useState(false);
  const [fresh, setFresh] = useState(false);
  const root = useRef<ComponentRef<typeof View>>(null);
  const insets = useSafeAreaInsets();
  const frame = useRef<ComponentRef<typeof View>>(null);
  const kbGap = useAndroidKeyboardGap(frame);

  // Brouillon : le texte non envoyé revient si on change d'écran ou recharge la page.
  const draftReady = useRef<string | null>(null);
  useEffect(() => {
    draftReady.current = null;
    const timer = setTimeout(() => {
      setText(readDraft(chatId));
      draftReady.current = chatId;
    }, 0);
    return () => clearTimeout(timer);
  }, [chatId]);
  useEffect(() => {
    // Tant que le brouillon n'est pas relu, on n'écrit rien (sinon le texte vide l'effacerait).
    if (draftReady.current === chatId) writeDraft(chatId, text);
  }, [chatId, text]);

  // File d'attente : gardée par discussion, comme le brouillon. L'état porte l'id de sa discussion : jamais de mélange.
  const [queueState, setQueueState] = useState<{ chatId: string; items: QueuedMessage[] } | null>(null);
  const queue = useMemo(() => (queueState?.chatId === chatId ? queueState.items : []), [queueState, chatId]);
  const [paused, setPaused] = useState(false);
  const queueReady = useRef<string | null>(null);
  const cancelHandled = useRef<string | null>(null);
  const updateQueue = useCallback(
    (fn: (q: QueuedMessage[]) => QueuedMessage[]) =>
      setQueueState((s) => ({ chatId, items: fn(s?.chatId === chatId ? s.items : []) })),
    [chatId],
  );
  useEffect(() => {
    queueReady.current = null;
    cancelHandled.current = null;
    const timer = setTimeout(() => {
      setQueueState({ chatId, items: readQueue(chatId) });
      setPaused(false);
      queueReady.current = chatId;
    }, 0);
    return () => clearTimeout(timer);
  }, [chatId]);
  useEffect(() => {
    if (queueReady.current === chatId && queueState?.chatId === chatId) writeQueue(chatId, queueState.items);
  }, [chatId, queueState]);

  // Aperçus locaux (blob:) libérés au démontage : on garde la liste à jour dans une référence (écrite dans un effet).
  const liveUrls = useRef<(string | undefined)[]>([]);
  useEffect(() => {
    liveUrls.current = [...Object.values(previews), ...pending.map((p) => p.preview)];
  });
  useEffect(() => {
    const live = liveUrls;
    return () => live.current.forEach(forgetPreview);
  }, []);

  /** Relit les derniers messages (les plus anciens déjà affichés sont gardés). */
  const readLatest = useCallback(async () => {
    const page = await listMessages(chatId, MESSAGES_LOAD);
    const oldest = page.messages[0];
    const kept = oldest ? messagesRef.current.filter((m) => compareMessages(m, oldest) < 0).length : 0;
    setMessages((list) => mergeMessages(list, page.messages, true));
    setOlderOnServer(Math.max(0, page.older - kept));
  }, [chatId]);

  const reload = useCallback(async () => {
    try {
      const [c] = await Promise.all([getChat(chatId), readLatest()]);
      setChat(c);
    } catch (e) {
      setError(errorMessage(e));
    }
  }, [chatId, readLatest]);

  useEffect(() => {
    // Autre conversation : on repart de zéro (les 30 derniers messages seulement).
    const first = setTimeout(() => {
      setMessages([]);
      setFirstId(null);
      setOlderOnServer(0);
      anchor.current = null;
      reload();
    }, 0);
    const stop = watchChat(chatId, (m) => setMessages((list) => mergeMessage(list, m)));
    return () => {
      clearTimeout(first);
      stop();
    };
  }, [chatId, reload]);

  useEffect(() => {
    messagesRef.current = messages;
    olderRef.current = olderOnServer;
    firstIdRef.current = firstId;
  });

  // Fenêtre d'affichage : épinglée au premier chargement pour que l'arrivée d'un message ne décale pas la lecture.
  const visible = useMemo(() => visibleFrom(messages, firstId, MESSAGES_PAGE), [messages, firstId]);
  useEffect(() => {
    if (firstId === null && messages.length > 0) {
      const timer = setTimeout(() => setFirstId(windowStartId(messages, MESSAGES_PAGE)), 0);
      return () => clearTimeout(timer);
    }
  }, [firstId, messages]);
  const hidden = hiddenCount(messages.length, visible.length, olderOnServer);

  /** Ajoute 30 messages plus anciens en haut ; lit d'abord le serveur s'il n'en reste pas assez en mémoire. */
  const showEarlier = useCallback(async () => {
    if (loadingOlder) return;
    const list = messagesRef.current;
    const shown = visibleFrom(list, firstIdRef.current, MESSAGES_PAGE).length;
    const target = nextShown(shown, list.length, olderRef.current);
    const need = olderToFetch(list.length, target, olderRef.current);
    // Position de lecture avant l'ajout : la hauteur gagnée en haut est ajoutée au défilement pour ne pas sauter.
    anchor.current = { height: lastHeight.current, y: offsetY.current };
    let all = list;
    if (need > 0 && list[0]) {
      setLoadingOlder(true);
      try {
        // +1 : le message le plus ancien déjà lu revient (même date incluse) et sert de recoupement.
        const page = await listMessages(chatId, need + 1, list[0].created_at);
        for (const m of page.messages) all = mergeMessage(all, m);
        setMessages((cur) => page.messages.reduce((acc, m) => mergeMessage(acc, m), cur));
        setOlderOnServer(page.older);
      } catch (e) {
        anchor.current = null;
        setError(errorMessage(e));
        return;
      } finally {
        setLoadingOlder(false);
      }
    }
    setFirstId(windowStartId(all, target));
  }, [chatId, loadingOlder]);

  const active = messages.find((m) => m.role === 'assistant' && ACTIVE.includes(m.status));

  // Question du Master en attente : la liste partagée fait foi ; les messages déjà reçus la retirent sans attendre.
  const { questions, refresh: refreshQuestions } = useOpenQuestions();
  const waiting = master ? questions.find((q) => q.chat_id === chatId) : undefined;
  const pinned = waiting && questionState(messages, waiting.message_id) === 'open' ? waiting : undefined;
  // Une question vient d'arriver dans la conversation : on relit tout de suite, sans attendre la relecture régulière.
  const lastAsked = master
    ? [...messages].reverse().find((m) => m.role === 'assistant' && m.status === 'done' && latestQuestion(m.actions) !== null)?.id
    : undefined;
  useEffect(() => {
    if (lastAsked) refreshQuestions();
  }, [lastAsked, refreshQuestions]);
  // État de la question de chaque réponse du Master, calculé une fois (valeurs stables : les bulles ne se redessinent pas).
  const questionById = useMemo(() => {
    const map = new Map<string, QuestionState>();
    if (master) for (const m of messages) if (latestQuestion(m.actions) !== null) map.set(m.id, questionState(messages, m.id));
    return map;
  }, [master, messages]);
  /** Un seul envoi à la fois, même si deux appuis arrivent avant que l'écran se mette à jour. */
  const sendLock = useRef(false);

  // Ouverture d'une conversation : on arrive en bas une fois (le suivi se fait ensuite seulement si Antoine reste en bas).
  useEffect(() => {
    atEnd.current = true;
    lastHeight.current = 0;
    const timer = setTimeout(() => {
      setAway(false);
      setFresh(false);
    }, 0);
    return () => clearTimeout(timer);
  }, [chatId]);

  // La conversation a avancé (nouveau message, réponse qui s'écrit, actions écrites).
  const last = messages[messages.length - 1];
  const progress = `${last?.id ?? ''}:${last?.status ?? ''}:${last?.content?.length ?? 0}:${last?.actions?.length ?? 0}`;
  useEffect(() => {
    // Antoine lit plus haut : sa position ne bouge pas, on lui signale seulement qu'il y a du nouveau.
    if (!atEnd.current) {
      const timer = setTimeout(() => setFresh(true), 0);
      return () => clearTimeout(timer);
    }
  }, [progress]);

  function goToEnd(animated: boolean) {
    atEnd.current = true;
    setAway(false);
    setFresh(false);
    scroll.current?.scrollToEnd({ animated });
  }

  // Filet de sécurité si le temps réel décroche : on relit pendant qu'une réponse s'écrit.
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => readLatest().catch(() => {}), 4000);
    return () => clearInterval(timer);
  }, [active, readLatest]);

  // Choix d'IA : celui d'Antoine, sinon le choix par défaut (dernier utilisé, IA conseillée, première en ligne). Pour
  // Claude, le compte conseillé d'après le % utilisé et la remise à zéro (discussion déjà commencée : gardé sauf s'il est
  // nettement moins bon).
  const [picked, setChoice] = useState<{ key: string; model: string } | null>(null);
  const { readings: quotaReadings, now: quotaNow } = useQuotas();
  const fallback = useMemo(() => {
    if (!chat || enginesLoading) return null;
    if (master) {
      if (aiChoice.loading) return null;
      // Le choix enregistré fixe l'outil et le modèle ; le compte Claude suit toujours les limites.
      const c = masterInitialChoice(targets, chat, savedChoice(aiChoice.data, 'master'), quotaReadings, quotaNow);
      return c ? { key: targetKey(c.target), model: c.model } : null;
    }
    const route = findModel(recommendedModelId)?.routes.find((r) => r.channel === 'local_engine');
    const d = defaultChoice(targets, { engineId: chat.engine_id, profileId: chat.profile_id, model: chat.model }, route);
    if (!d) return null;
    const steered = steerClaudeChoice(targets, d, quotaReadings, !chat.profile_id, quotaNow);
    return { key: targetKey(steered.target), model: steered.model };
  }, [chat, enginesLoading, recommendedModelId, targets, quotaReadings, quotaNow, master, aiChoice.loading, aiChoice.data]);
  const choice = picked ?? fallback;

  const target = useMemo(() => targets.find((t) => targetKey(t) === choice?.key), [targets, choice]);
  const engineOnlineById = useCallback(
    (id: string | null) => {
      const e = engines.find((x) => x.id === id);
      return e ? isOnline(e) : false;
    },
    [engines, isOnline],
  );
  const profileLabel = useCallback(
    (profileId: string | null, engineId: string | null) =>
      engines.find((e) => e.id === engineId)?.profiles.find((p) => p.id === profileId)?.label ?? profileId ?? 'IA',
    [engines],
  );

  /** Chemin unique des fichiers : bouton « + », glisser-déposer et coller (mêmes limites, mêmes messages). */
  async function addFiles(picked: PickedFile[]) {
    if (!chat || picked.length === 0) return;
    setError(null);
    const room = Math.max(0, MAX_ATTACHMENTS - files.length - pending.length);
    if (picked.length > room) setError(`10 fichiers au plus par message : les ${picked.length - room} derniers sont ignorés.`);
    const chosen = picked.slice(0, room).map((f) => {
      const image = attachmentKind(f.name, f.type) === 'image';
      const preview = image ? (f.file && isWeb ? URL.createObjectURL(f.file) : f.uri || undefined) : undefined;
      return { f, item: { id: `${Date.now()}-${Math.random()}`, name: f.name, type: f.type, size: f.size, preview } };
    });
    setPending((list) => [...list, ...chosen.map((c) => c.item)]);
    for (const { f, item } of chosen) {
      try {
        const att = await uploadAttachment(chat.id, f);
        setFiles((list) => [...list, att]);
        const url = item.preview;
        if (url) setPreviews((p) => ({ ...p, [att.path]: url }));
      } catch (e) {
        setError(errorMessage(e));
        forgetPreview(item.preview);
      } finally {
        setPending((list) => list.filter((x) => x.id !== item.id));
      }
    }
  }
  // Les crochets du web gardent eux-mêmes la dernière version de cette fonction (écouteurs posés une seule fois).
  const onFiles = (list: PickedFile[]) => void addFiles(list);

  function removeFile(path: string) {
    forgetPreview(previews[path]);
    setFiles((list) => list.filter((x) => x.path !== path));
    setPreviews((p) => Object.fromEntries(Object.entries(p).filter(([key]) => key !== path)));
  }

  const dragging = useFileDrop(root, !readOnly && !!chat, onFiles);

  /** `answer` : réponse à une question d'un seul appui, sans toucher au brouillon ni aux fichiers joints. */
  async function send(preset?: string, answer = false, queued?: QueuedMessage): Promise<boolean> {
    const content = (queued ? queued.text : (preset ?? text)).trim();
    const attached = queued ? queued.files : answer ? [] : files;
    if ((!content && attached.length === 0) || (!answer && !queued && pending.length > 0) || !chat || !target || !choice) return false;
    if (sendLock.current) return false;
    sendLock.current = true;
    // Antoine envoie lui-même (pas la file) : la pause de la file est levée.
    if (!queued && !answer) setPaused(false);
    // Antoine envoie lui-même : on le ramène en bas pour voir son message et la réponse.
    atEnd.current = true;
    setAway(false);
    setFresh(false);
    setSending(true);
    setError(null);
    try {
      await sendMessage({
        chat,
        content,
        engineId: target.engineId,
        profileId: target.profile.id,
        model: choice.model,
        isFirst: messages.length === 0,
        attachments: attached,
      });
      if (queued) updateQueue((q) => removeFromQueue(q, queued.id));
      else {
        if (preset === undefined) setText('');
        if (!answer) {
          Object.values(previews).forEach((u) => forgetPreview(u));
          setPreviews({});
          setFiles([]);
        }
      }
      refreshQuestions();
      await reload();
      if (stickToEnd) scroll.current?.scrollToEnd({ animated: false });
      return true;
    } catch (e) {
      setError(errorMessage(e));
      // Message de la file refusé : il reste en tête, la file attend qu'Antoine la relance.
      if (queued) setPaused(true);
      return false;
    } finally {
      sendLock.current = false;
      setSending(false);
    }
  }

  /** Pendant une réponse ou un envoi : le texte et les fichiers déjà téléversés partent dans la file. */
  function enqueueDraft() {
    if (!chat || pending.length > 0) return;
    const content = text.trim();
    if (!content && files.length === 0) return;
    updateQueue((q) => enqueue(q, { id: `${Date.now()}-${Math.random()}`, text: content, files }));
    Object.values(previews).forEach((u) => forgetPreview(u));
    setPreviews({});
    setFiles([]);
    setText('');
    setError(null);
  }

  function editQueued(id: string) {
    const item = queue.find((q) => q.id === id);
    if (!item) return;
    const back = restoreToDraft(text, files, item);
    updateQueue((q) => removeFromQueue(q, id));
    setText(back.text);
    setFiles(back.files);
    input.current?.focus();
  }

  function resumeQueue() {
    setPaused(false);
    const first = queue[0];
    // Rien d'actif : le premier part tout de suite (sinon il part à la fin de la réponse en cours).
    if (first && !active && !sending && target && choice) void send(undefined, false, first);
  }

  // Réponse d'un appui : fonction et objet stables (la dernière version de `send` est lue au moment de l'appui).
  const sendRef = useRef(send);
  useEffect(() => {
    sendRef.current = send;
  });
  const onAnswer = useCallback((message: string) => void sendRef.current(message, true), []);

  // Pourquoi les boutons de réponse sont désactivés (null : on peut répondre).
  const answerBlocked = sending
    ? 'Envoi en cours…'
    : active
      ? 'Le Master écrit : attends la fin de sa réponse.'
      : !chat || enginesLoading
        ? 'Recherche de ton IA…'
        : !target || !choice
          ? master
            ? 'Aucune IA prête : connecte-en une dans Réglages.'
            : 'Aucune IA Claude disponible : vérifie ton serveur dans Réglages.'
          : null;

  const answerProps = useMemo(() => ({ blocked: answerBlocked, onAnswer }), [answerBlocked, onAnswer]);

  // Arrêter met la file en pause ; une réponse qui finit « cancelled » aussi (une seule fois par réponse).
  const lastReply = [...messages].reverse().find((m) => m.role === 'assistant');
  const lastStatus = lastReply?.status ?? null;
  const cancelledId = lastReply?.status === 'cancelled' ? lastReply.id : null;
  useEffect(() => {
    if (!cancelledId || cancelHandled.current === cancelledId) return;
    cancelHandled.current = cancelledId;
    const timer = setTimeout(() => setPaused(true), 0);
    return () => clearTimeout(timer);
  }, [cancelledId]);

  const ready = !!chat && chat.id === chatId && !enginesLoading && !!target && !!choice;
  const next = nextToSend(queue, { active: !!active, sending, paused, lastStatus, ready });
  // Départ automatique : un seul message à la fois, par le même chemin que l'envoi d'Antoine (sendLock en garde-fou).
  useEffect(() => {
    if (next) void sendRef.current(undefined, false, next);
  }, [next?.id, sending]); // eslint-disable-line react-hooks/exhaustive-deps
  const queueNote =
    queue.length > 0 && !paused && !ready && !!chat && !enginesLoading ? 'En attente d’une IA prête pour envoyer.' : null;

  async function stop() {
    if (!active) return;
    setPaused(true);
    try {
      await stopReply(active, engineOnlineById(active.engine_id));
      await reload();
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  return (
    // Android (bord à bord) : le clavier recouvre l'écran, on laisse sous la conversation la marge calculée.
    <View ref={frame} style={[styles.flex, kbGap > 0 && { paddingBottom: kbGap }]}>
    <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ThemedView style={styles.flex}>
        <ConversationBackdrop hostRef={root} tint={tint}>
        <ScrollView
          ref={scroll}
          style={styles.flex}
          contentContainerStyle={[
            styles.messages,
            // Web : la barre d'onglets flottante descend de la hauteur de l'encoche, le contenu aussi.
            isWeb && { paddingTop: Spacing.six + Spacing.four + insets.top },
            compactTop && styles.messagesCompact,
          ]}
          scrollEventThrottle={64}
          // Clavier du téléphone qui s'ouvre : la liste rétrécit, le dernier message reste en vue.
          onLayout={() => {
            if (stickToEnd && atEnd.current) scroll.current?.scrollToEnd({ animated: false });
          }}
          onScroll={(e) => {
            const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
            offsetY.current = contentOffset.y;
            const near = contentSize.height - contentOffset.y - layoutMeasurement.height < 120;
            atEnd.current = near;
            setAway(!near);
            if (near) setFresh(false);
          }}
          onContentSizeChange={(_w, h) => {
            // Messages plus anciens ajoutés en haut : la hauteur gagnée est ajoutée au défilement, on reste sur le même message.
            const before = anchor.current;
            if (before) {
              anchor.current = null;
              lastHeight.current = h;
              if (h > before.height) scroll.current?.scrollTo({ y: before.y + (h - before.height), animated: false });
              return;
            }
            const grew = h > lastHeight.current;
            lastHeight.current = h;
            // Suivi du texte qui s'écrit (sans animation, pas d'à-coups) seulement si Antoine est en bas.
            if (stickToEnd && grew && atEnd.current) scroll.current?.scrollToEnd({ animated: false });
          }}
          keyboardShouldPersistTaps="handled">
          {header ?? (
            <>
              {isWeb && (
                <Link href="/atelier/discussions" style={LinkTap}>
                  <ThemedText type="linkPrimary">← Discussions</ThemedText>
                </Link>
              )}
              {chat && (
                <View style={styles.titleRow}>
                  <ThemedText type="subtitle" style={styles.title}>
                    {isWeb ? chat.title : ''}
                  </ThemedText>
                  <ConfirmDelete
                    label="Supprimer la discussion"
                    onConfirm={async () => {
                      try {
                        await deleteChat(chat.id);
                        router.replace('/atelier/discussions');
                      } catch (e) {
                        setError(errorMessage(e));
                      }
                    }}
                  />
                </View>
              )}
              {chat?.system_context ? (
                <ThemedText type="small" themeColor="textSecondary">
                  Le contexte {chat.task_id ? 'du chantier' : 'du projet'} est transmis à l’IA au début de la discussion.
                </ThemedText>
              ) : null}
            </>
          )}
          {messages.length === 0 && chat && (
            <ThemedText themeColor="textSecondary">
              {emptyText ?? (readOnly ? 'Rien pour l’instant.' : 'Écris ton premier message ci-dessous.')}
            </ThemedText>
          )}
          {hidden > 0 ? (
            <Pressable
              role="button"
              aria-label={previousLabel(hidden)}
              disabled={loadingOlder}
              onPress={showEarlier}
              style={[styles.earlier, { borderColor: theme.border }]}>
              <ThemedText type="small" themeColor="textSecondary">
                {loadingOlder ? 'Chargement…' : previousLabel(hidden)}
              </ThemedText>
            </Pressable>
          ) : null}
          {visible.map((m) =>
            m.kind === 'report' ? (
              <ReportCardMemo key={m.id} message={m} />
            ) : m.kind === 'event' ? (
              <AutoNoteMemo key={m.id} message={m} />
            ) : (
              <Bubble
                key={m.id}
                message={m}
                label={profileLabel(m.profile_id, m.engine_id)}
                engineOnline={engineOnlineById(m.engine_id)}
                master={master}
                userLabel={userLabel}
                showActions={m.id === last?.id}
                question={questionById.get(m.id)}
                answer={readOnly || !questionById.has(m.id) ? undefined : answerProps}
              />
            ),
          )}
        </ScrollView>

        {/* Hauteur nulle : le bouton flotte juste au-dessus de la zone de saisie sans la recouvrir. */}
        {away && stickToEnd ? (
          <View pointerEvents="box-none" style={styles.jumpHost}>
            <Pressable
              role="button"
              aria-label={fresh ? 'Nouveau message, descendre en bas' : 'Descendre en bas'}
              onPress={() => goToEnd(true)}
              style={[styles.jump, { backgroundColor: theme.backgroundElement, borderColor: theme.border }]}>
              <ThemedText type="smallBold" style={{ color: Accent.primary }}>
                {fresh ? '↓ Nouveau message' : '↓'}
              </ThemedText>
            </Pressable>
          </View>
        ) : null}

        {pinned && !readOnly ? (
          <QuestionPanel
            key={pinned.message_id}
            text={pinned.question}
            blocked={answerBlocked}
            note={target && !target.online ? 'Ton serveur IA est hors ligne : ta réponse partira à son retour.' : null}
            onAnswer={(message) => send(message, true)}
          />
        ) : null}

        {readOnly ? (
          <View style={styles.composer}>
            <ThemedText type="small" themeColor="textSecondary">
              {readOnly}
            </ThemedText>
          </View>
        ) : (
          // Web : barre du bas du téléphone (encoche) ajoutée à la marge.
          <View style={[styles.composer, isWeb && { paddingBottom: Spacing.three + insets.bottom }]}>
            <SendQueueList
              queue={queue}
              paused={paused}
              note={queueNote}
              onEdit={editQueued}
              onRemove={(id) => updateQueue((q) => removeFromQueue(q, id))}
              onResume={resumeQueue}
            />
            <Composer
              inputRef={input}
              text={text}
              onChangeText={setText}
              onSend={() => (active || sending ? enqueueDraft() : void send())}
              onStop={stop}
              active={!!active}
              sending={sending}
              canSend={(!!text.trim() || files.length > 0) && pending.length === 0 && (!!target || !!active || sending)}
              disabled={!chat}
              files={files}
              pending={pending}
              previews={previews}
              onRemoveFile={removeFile}
              onFiles={onFiles}
              onError={setError}
              error={error}
              targets={targets}
              enginesLoading={enginesLoading}
              choice={choice}
              onChoice={setChoice}
              effortLabel={
                master
                  ? target?.profile.tool === 'claude'
                    ? masterEffortFor(choice?.model) === 'high'
                      ? 'Réflexion élevée'
                      : 'Réflexion moyenne'
                    : undefined
                  : pilot?.effortLabel
              }
              canAddAi={!pilot}
              // Question en attente : les raccourcis laissent la place (et n'y répondent pas par mégarde).
              quickActions={pinned ? undefined : quickActions}
              onQuickAction={(a) => {
                if (a.send) send(a.send);
                else if (a.prefill !== undefined) {
                  setText(a.prefill);
                  input.current?.focus();
                }
              }}
            />
          </View>
        )}
        {dragging && (
          <View
            pointerEvents="none"
            role="status"
            aria-label="Dépose tes fichiers ici"
            style={[styles.dropOverlay, { backgroundColor: theme.background }]}>
            <View style={[styles.dropBox, { borderColor: Accent.primary }]}>
              <ThemedText type="subtitle">Dépose tes fichiers ici</ThemedText>
              <ThemedText themeColor="textSecondary">Photos, PDF et fichiers texte, 10 au plus.</ThemedText>
            </View>
          </View>
        )}
        </ConversationBackdrop>
      </ThemedView>
    </KeyboardAvoidingView>
    </View>
  );
}

const ReportCardMemo = memo(ReportCard);
const AutoNoteMemo = memo(AutoNote);

/** Une bulle ne se redessine que si son message ou ses réglages changent : pendant qu'une réponse s'écrit, seule la dernière bouge. */
const Bubble = memo(function Bubble({
  message,
  label,
  engineOnline,
  master,
  userLabel,
  showActions,
  question,
  answer,
}: {
  message: ChatMessage;
  label: string;
  engineOnline: boolean;
  master?: boolean;
  userLabel?: string;
  /** Dernier message de la discussion : sa barre d'actions reste visible sur le web. */
  showActions?: boolean;
  /** Où en est la question posée par ce message du Master. */
  question?: QuestionState;
  /** Répondre d'un appui aux choix de la question de ce message. */
  answer?: QuestionAnswer;
}) {
  const [hover, setHover] = useState(false);
  const copyText = messageCopyText(message);
  const mine = message.role === 'user';
  const status = message.status;
  const content = useRevealedText(message.content ?? '', !mine && status === 'running');
  let note: string | null = null;
  if (status === 'pending') {
    note = engineOnline ? 'Préparation de la réponse…' : 'En attente de ton serveur IA (hors ligne).';
  } else if (status === 'running' && !message.content) note = 'L’IA réfléchit…';
  else if (status === 'cancel_requested') note = 'Arrêt en cours…';
  else if (status === 'cancelled') note = 'Réponse arrêtée.';

  // Sur le web, la barre d'actions apparaît au survol (et reste sur le dernier message) ; sur mobile, toujours là.
  const actionsVisible = !isWeb || hover || !!showActions;
  return (
    <Pressable
      accessible={false}
      focusable={false}
      onHoverIn={() => setHover(true)}
      onHoverOut={() => setHover(false)}
      style={[styles.bubbleRow, mine && styles.mineRow]}>
      <View style={[styles.bubbleColumn, master && !mine && styles.bubbleWide, mine && styles.mineColumn]}>
      <ThemedView
        type={mine ? undefined : 'backgroundElement'}
        style={[styles.bubble, mine && styles.mine]}
        {...textZoneProps()}>
        {!mine && (
          <ThemedText type="small" themeColor="textSecondary">
            {shortProfileLabel(label)}
            {message.model ? ` · ${shortModelLabel(message.model.charAt(0).toUpperCase() + message.model.slice(1))}` : ''}
          </ThemedText>
        )}
        {message.attachments?.length ? (
          <View style={styles.row}>
            {message.attachments.map((a) => (
              <AttachmentView key={a.path} attachment={a} mine={mine} />
            ))}
          </View>
        ) : null}
        {mine && userLabel ? (
          <ThemedText type="label" style={styles.mineText}>
            {userLabel}
          </ThemedText>
        ) : null}
        {content ? (
          mine ? (
            <ThemedText selectable style={styles.mineText}>
              {message.content}
            </ThemedText>
          ) : master ? (
            <MasterContent message={{ ...message, content }} writing={status === 'running'} question={question} answer={answer} />
          ) : (
            <MessageContent text={content} writing={status === 'running'} />
          )
        ) : null}
        {note && (
          <ThemedText type="small" themeColor="textSecondary">
            {note}
          </ThemedText>
        )}
        {message.notice && (
          <ThemedText type="small" themeColor="textSecondary">
            ↪ {message.notice}
          </ThemedText>
        )}
        {status === 'error' && <ThemedText style={styles.error}>{message.error ?? 'La réponse a échoué.'}</ThemedText>}
      </ThemedView>
      {copyText ? (
        <View style={[styles.actions, mine && styles.actionsMine, !actionsVisible && styles.actionsHidden]}>
          <CopyButton text={copyText} label={mine ? 'Copier ton message' : 'Copier le message'} />
        </View>
      ) : null}
      </View>
    </Pressable>
  );
});

/** Texte de l'IA : les blocs de code (et surtout les prompts pour Claude Code) ont un bouton Copier. */
function MessageContent({ text, writing }: { text: string; writing: boolean }) {
  const parts = splitCodeBlocks(text);
  return (
    <>
      {parts.map((p, i) =>
        p.kind === 'text' ? (
          <MarkdownView key={i} text={p.text} cursor={writing && i === parts.length - 1} />
        ) : (
          <CodeBlock key={i} lang={p.lang} code={p.text} />
        ),
      )}
    </>
  );
}

function openUrl(url: string) {
  if (isWeb) Linking.openURL(url);
  else WebBrowser.openBrowserAsync(url);
}

/** Pièce jointe dans la discussion : vignette pour une image, nom et taille sinon. Toucher l'ouvre. */
function AttachmentView({ attachment, mine }: { attachment: Attachment; mine: boolean }) {
  const isImage = attachmentKind(attachment.name, attachment.type) === 'image';
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!isImage) return;
    let live = true;
    attachmentUrl(attachment.path)
      .then((u) => live && setUrl(u))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [attachment.path, isImage]);

  const open = () =>
    attachmentUrl(attachment.path)
      .then(openUrl)
      .catch(() => {});
  return (
    <Pressable onPress={open} aria-label={`Ouvrir ${attachment.name}`} accessibilityRole="link" style={styles.attachment}>
      {isImage && url ? (
        <Image source={{ uri: url }} style={styles.thumb} resizeMode="cover" accessibilityLabel={attachment.name} />
      ) : (
        <ThemedText type="small" style={mine ? styles.mineText : undefined}>
          📄 {attachment.name} · {formatSize(attachment.size)}
        </ThemedText>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  // Petit écran : « Supprimer la discussion » passe sous le titre au lieu de l'écraser.
  titleRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: Spacing.two },
  title: { flexGrow: 1, flexShrink: 1, flexBasis: 220, minWidth: 0 },
  messages: {
    width: '100%',
    maxWidth: MaxContentWidth,
    alignSelf: 'center',
    padding: Spacing.four,
    paddingTop: isWeb ? Spacing.six + Spacing.four : Spacing.four,
    gap: Spacing.three,
  },
  jumpHost: { height: 0, alignItems: 'center', zIndex: 2 },
  jump: {
    ...Tap,
    position: 'absolute',
    bottom: Spacing.two,
    alignItems: 'center',
    paddingHorizontal: Spacing.three,
    borderRadius: Radius.large,
    borderWidth: 1,
    shadowColor: '#000',
    shadowOpacity: 0.2,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 2 },
    elevation: 3,
  },
  earlier: { ...Tap, alignSelf: 'center', alignItems: 'center', paddingHorizontal: Spacing.three, borderRadius: Radius.large, borderWidth: 1 },
  messagesCompact: { paddingTop: Spacing.three },
  composer: {
    width: '100%',
    maxWidth: MaxContentWidth,
    alignSelf: 'center',
    paddingHorizontal: Spacing.four,
    paddingTop: Spacing.two,
    // Android : les onglets natifs placent déjà le contenu au-dessus de la barre (pas de marge en double).
    paddingBottom: isWeb ? Spacing.four : bottomInset(Platform.OS, BottomTabInset, Spacing.two),
    gap: Spacing.two,
  },
  row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: Spacing.two },
  dropOverlay: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    opacity: 0.95,
    alignItems: 'center',
    justifyContent: 'center',
    padding: Spacing.four,
  },
  dropBox: {
    alignSelf: 'stretch',
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.two,
    borderWidth: 2,
    borderStyle: 'dashed',
    borderRadius: Radius.large,
  },
  bubbleRow: { flexDirection: 'row' },
  mineRow: { justifyContent: 'flex-end' },
  bubbleColumn: { maxWidth: '88%' },
  mineColumn: { alignItems: 'flex-end' },
  // maxWidth : un long mot (adresse, chemin) dans ton message passe à la ligne au lieu de sortir de l'écran.
  bubble: { maxWidth: '100%', padding: Spacing.three, borderRadius: Radius.large, gap: Spacing.one },
  attachment: { ...Tap, maxWidth: '100%' },
  bubbleWide: { maxWidth: '100%', flex: 1 },
  actions: { flexDirection: 'row', paddingTop: Spacing.one },
  actionsMine: { justifyContent: 'flex-end' },
  actionsHidden: { opacity: 0 },
  mine: { backgroundColor: Accent.primary },
  mineText: { color: Accent.onPrimary },
  thumb: { width: 160, height: 160, borderRadius: Radius.medium },
  error: { color: Accent.danger },
});
