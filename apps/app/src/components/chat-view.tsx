import {
  attachmentKind,
  canEditMessage,
  createDraft,
  createLostSends,
  editNotices,
  contentMove,
  followScroll,
  messagesRemovedByEdit,
  applyLatest,
  chatSnapshot,
  chatSnapshotKey,
  readChatSnapshot,
  defaultChoice,
  steerClaudeChoice,
  focusFromChoice,
  urgenceFromChoice,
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
  messageCopyText,
  MAX_ATTACHMENTS,
  bottomInset,
  mergeMessage,
  nextShown,
  olderToFetch,
  previousLabel,
  hiddenCount,
  answerChoice,
  latestQuestion,
  parseQuestion,
  pausesQueue,
  isReactionOnly,
  reactionLabel,
  reactionsByMessage,
  type ReactionEmoji,
  MESSAGES_LOAD,
  masterEffort,
  masterInitialChoice,
  questionState,
  savedChoice,
  type Attachment,
  type Chat,
  type ChatEffort,
  type ChatMessage,
  type QuestionState,
  visibleFrom,
  windowStartId,
  retryDelay,
} from '@ia-master/core';
import { Link, useRouter } from 'expo-router';
import { memo, useCallback, useEffect, useMemo, useRef, useState, type ComponentRef, type ReactNode } from 'react';
import {
  AppState,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';
import Animated, { FadeInDown, FadeOutDown, ReduceMotion, useReducedMotion } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { targetKey } from '@/components/ai-picker';
import { CodeBlock } from '@/components/code-block';
import { ConversationBackdrop, textZoneProps } from '@/components/conversation-backdrop';
import { MarkdownView } from '@/components/markdown-view';
import { type PendingFile, type QuickAction } from '@/components/composer';
import { DraftComposer } from '@/components/draft-composer';
import { VoiceConversation } from '@/components/voice-conversation';
import { MessageAttachments } from '@/components/message-attachments';
import { MessageEntrance } from '@/components/message-entrance';
import { EditBox, EditButton } from '@/components/message-edit';
import { CopyButton } from '@/components/copy-button';
import { AutoNote, MasterContent, type QuestionAnswer, ReportCard } from '@/components/master-parts';
import { WaitingDots } from '@/components/waiting-dots';
import { type GivenAnswer, QuestionPanel } from '@/components/question-parts';
import { SendQueueList } from '@/components/send-queue-list';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { ConfirmDelete } from '@/components/ui/confirm-delete';
import { Accent, BottomTabInset, LinkTap, MaxContentWidth, Spacing, Radius, Tap } from '@/constants/theme';
import { useAndroidKeyboardGap } from '@/hooks/use-android-keyboard-gap';
import { useEngines } from '@/hooks/use-engines';
import { makeLocal, useOptimisticMessages, type LocalEntry } from '@/hooks/use-optimistic-messages';
import { useQuotas } from '@/hooks/use-quotas';
import { useRevealedText } from '@/hooks/use-reveal';
import { useScreenActive } from '@/hooks/use-screen-active';
import { useTheme } from '@/hooks/use-theme';
import { useAiChoice } from '@/lib/ai-choices';
import {
  deleteChat,
  editMessage,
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
import { relaisActif } from '@/lib/relais-web';
import { screenCache } from '@/lib/screen-cache';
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
/** Envois échoués après le départ de l'écran (partagé entre les écrans : la discussion a pu être rouverte). */
const lostSends = createLostSends(readDraft, writeDraft);

type ChatViewProps = {
  chatId: string;
  recommendedModelId?: string;
  /** Remplace le lien de retour et le titre en haut de la discussion. */
  header?: ReactNode;
  /** Ancienne conversation de pilotage : comptes Claude seulement, modèle imposé (le Master, lui, suit le choix de l'utilisateur). */
  pilot?: { model: string; effort: ChatEffort };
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

/** Messages dessinés à l'ouverture (30 de plus par appui sur « Voir les messages précédents »). */
const OPEN_MESSAGES = 20;

/** Une discussion = un écran neuf : aucun envoi, fichier ou choix d'IA ne passe de l'une à l'autre. */
export function ChatView(props: ChatViewProps) {
  return <ChatViewInner key={props.chatId} {...props} />;
}

function ChatViewInner({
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
  // Aussi lu hors Master : le mode focus (un seul compte Claude) s'applique à toutes les discussions.
  const aiChoice = useAiChoice();
  const focus = useMemo(() => focusFromChoice(aiChoice.data), [aiChoice.data]);
  const urgence = useMemo(() => urgenceFromChoice(aiChoice.data), [aiChoice.data]);
  const input = useRef<ComponentRef<typeof TextInput>>(null);
  // Réouverture : les derniers messages connus s'affichent tout de suite, puis la relecture les actualise. Tant qu'elle
  // n'a pas abouti (`synced` faux), rien qui dépende d'un état peut-être périmé n'est permis (envoi, modification).
  const [cacheTicket] = useState(() => screenCache.ticket());
  const [snapshot] = useState(() => readChatSnapshot(screenCache.get(chatSnapshotKey(chatId)), chatId));
  const [synced, setSynced] = useState(false);
  /** Échecs de suite tant que la discussion n'a jamais été relue en entier (0 : rien à réessayer). */
  const [failures, setFailures] = useState(0);
  const [retrying, setRetrying] = useState(false);
  const failed = useRef(false);
  const readOnce = useRef(false);
  /** Relectures en cours : un nouvel essai n'en double jamais une. */
  const reading = useRef(0);
  /** Discussion supprimée : plus rien n'est remis dans le cache. */
  const gone = useRef(false);
  const [chat, setChat] = useState<Chat | null>(snapshot?.chat ?? null);
  const [messages, setMessages] = useState<ChatMessage[]>(snapshot?.messages ?? []);
  /** Premier message affiché : seuls les derniers sont montés (les anciens se déplient par paquets), la fenêtre ne glisse pas. */
  const [firstId, setFirstId] = useState<string | null>(null);
  /** Messages plus anciens encore sur le serveur (non lus). */
  const [olderOnServer, setOlderOnServer] = useState(snapshot?.older ?? 0);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const messagesRef = useRef<ChatMessage[]>([]);
  const olderRef = useRef(0);
  const firstIdRef = useRef<string | null>(null);
  /** Identifiants déjà affichés ou chargés à l'ouverture : seuls les autres (les nouveaux) s'animent à leur arrivée. */
  const known = useRef<Set<string>>(new Set(snapshot?.messages.map((m) => m.id)));
  const loaded = useRef(false);
  const [error, setError] = useState<string | null>(null);
  // Conversation vocale : écran plein écran, fermé dès qu'on change de discussion.
  const [voiceChat, setVoiceChat] = useState<string | null>(null);
  const voiceOpen = voiceChat === chatId;
  const closeVoice = useCallback(() => setVoiceChat(null), []);
  const [draft] = useState(() => createDraft(readDraft, writeDraft));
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
  /** Ouverture pas encore stabilisée : collé en bas sans animation, jusqu'au calme ou au premier geste d'Antoine. */
  const sticking = useRef(stickToEnd);
  const settle = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** La liste a été masquée (panneau « Infos du projet ») : sa position est à remettre. */
  const wasHidden = useRef(false);
  /** La conversation reste invisible le temps de se placer en bas : pas de saut à l'écran. */
  const [revealed, setRevealed] = useState(!stickToEnd);
  const root =useRef<ComponentRef<typeof View>>(null);
  const insets = useSafeAreaInsets();
  // Téléphone : moins de marge autour de la zone de saisie, pour ne pas couper le nom de l'IA.
  const narrow = useWindowDimensions().width < 480;
  const reducedMotion = useReducedMotion();
  const frame = useRef<ComponentRef<typeof View>>(null);
  const kbGap = useAndroidKeyboardGap(frame);

  // Brouillon : le texte non envoyé revient si on change d'écran ou recharge la page. Il vit hors de l'état de cet
  // écran (taper ne redessine pas les messages) et ses écritures sont regroupées, puis forcées au moindre départ.
  useEffect(() => {
    draft.open(chatId);
    const background = AppState.addEventListener('change', (state) => {
      if (state !== 'active') draft.flush();
    });
    if (isWeb) window.addEventListener('pagehide', draft.flush);
    return () => {
      background.remove();
      if (isWeb) window.removeEventListener('pagehide', draft.flush);
      draft.flush();
    };
  }, [draft, chatId]);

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
    if (!loaded.current) {
      loaded.current = true;
      for (const m of page.messages) known.current.add(m.id);
    }
    const { older } = applyLatest(messagesRef.current, page);
    setMessages((list) => applyLatest(list, page).messages);
    setOlderOnServer(older);
    setSynced(true);
  }, [chatId]);

  const reload = useCallback(async () => {
    reading.current += 1;
    try {
      const [c] = await Promise.all([getChat(chatId), readLatest()]);
      setChat(c);
      readOnce.current = true;
      failed.current = false;
      setFailures(0);
    } catch (e) {
      // Discussion supprimée ailleurs : ce qui venait du cache est retiré.
      if ((e as { code?: string } | null)?.code === 'PGRST116') {
        gone.current = true;
        screenCache.set(chatSnapshotKey(chatId), null, cacheTicket);
        setChat(null);
        setMessages([]);
        setOlderOnServer(0);
        setError('Cette discussion n’existe plus.');
        failed.current = false;
        setFailures(0);
      } else if (readOnce.current) setError(errorMessage(e));
      else {
        failed.current = true;
        setFailures((n) => n + 1);
      }
    } finally {
      reading.current -= 1;
    }
  }, [chatId, readLatest, cacheTicket]);

  /** Nouvel essai après un échec : jamais écran caché, pendant une suppression ou par-dessus une relecture en cours. */
  const shown = useRef(false);
  const retryRead = useCallback(async () => {
    if (!failed.current || !shown.current || gone.current || reading.current > 0) return;
    setRetrying(true);
    await reload();
    setRetrying(false);
  }, [reload]);

  useEffect(() => {
    const first = setTimeout(reload, 0);
    const stop = watchChat(
      chatId,
      (m) => setMessages((list) => mergeMessage(list, m)),
      // Messages retirés par une modification (sur cet appareil ou un autre).
      (id) => setMessages((list) => (list.some((m) => m.id === id) ? list.filter((m) => m.id !== id) : list)),
      // Le temps réel revient : le réseau aussi (seul signal sur téléphone). Sans échec en cours, rien n'est relu.
      () => void retryRead(),
    );
    return () => {
      clearTimeout(first);
      stop();
    };
  }, [chatId, reload, retryRead]);

  useEffect(() => {
    messagesRef.current = messages;
    olderRef.current = olderOnServer;
    firstIdRef.current = firstId;
  });

  // Ce qui est affiché (relu au moins une fois) est gardé pour la prochaine ouverture.
  useEffect(() => {
    if (synced && chat && !gone.current)
      screenCache.set(chatSnapshotKey(chatId), chatSnapshot(chat, messages, olderOnServer), cacheTicket);
  }, [synced, chat, messages, olderOnServer, chatId, cacheTicket]);

  // Fenêtre d'affichage : épinglée au premier chargement pour que l'arrivée d'un message ne décale pas la lecture.
  const visible = useMemo(() => visibleFrom(messages, firstId, OPEN_MESSAGES), [messages, firstId]);
  useEffect(() => {
    // Aussi quand le message épinglé a disparu (supprimé, ou cache trop ancien pour se raccorder).
    if (messages.length > 0 && (firstId === null || !messages.some((m) => m.id === firstId))) {
      const timer = setTimeout(() => setFirstId(windowStartId(messages, OPEN_MESSAGES)), 0);
      return () => clearTimeout(timer);
    }
  }, [firstId, messages]);
  const hidden = hiddenCount(messages.length, visible.length, olderOnServer);
  const optimistic = useOptimisticMessages(chatId, messages, visible);
  const { items } = optimistic;
  // Envoi échoué et écran quitté (avant ou après l'échec) : le message revient dans la zone de saisie de sa discussion.
  // Placé après le brouillon : au départ, il est d'abord enregistré, puis complété.
  const onScreen = useRef(true);
  const locals = useRef(optimistic.locals);
  useEffect(() => {
    locals.current = optimistic.locals;
  });
  useEffect(() => {
    onScreen.current = true;
    const leave = lostSends.attach(chatId, (lost) => {
      if (lost.text) draft.set(restoreToDraft(draft.get(), [], { id: '', ...lost, files: [] }).text);
      setFiles((list) => restoreToDraft('', list, { id: '', text: '', files: lost.files }).files);
    });
    return () => {
      onScreen.current = false;
      leave();
      for (const l of locals.current)
        if (l.state === 'failed') lostSends.recover(l.chatId, { text: l.content, files: l.attachments });
    };
  }, [chatId, draft]);
  // Ce qui est déjà affiché ne s'anime plus jamais (seuls les nouveaux messages entrent en glissant).
  useEffect(() => {
    for (const it of items) {
      known.current.add(it.key);
      known.current.add(it.message.id);
    }
  }, [items]);

  /** Ajoute 30 messages plus anciens en haut ; lit d'abord le serveur s'il n'en reste pas assez en mémoire. */
  const showEarlier = useCallback(async () => {
    if (loadingOlder) return;
    const list = messagesRef.current;
    const shown = visibleFrom(list, firstIdRef.current, OPEN_MESSAGES).length;
    const target = nextShown(shown, list.length, olderRef.current);
    const need = olderToFetch(list.length, target, olderRef.current);
    // Position de lecture avant l'ajout : la hauteur gagnée en haut est ajoutée au défilement pour ne pas sauter.
    sticking.current = false;
    anchor.current ={ height: lastHeight.current, y: offsetY.current };
    let all = list;
    if (need > 0 && list[0]) {
      setLoadingOlder(true);
      try {
        // +1 : le message le plus ancien déjà lu revient (même date incluse) et sert de recoupement.
        const page = await listMessages(chatId, need + 1, list[0].created_at);
        for (const m of page.messages) {
          all = mergeMessage(all, m);
          known.current.add(m.id);
        }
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
  // Réponses données par un choix : le message « Réponse à ta question… » n'est pas une bulle, le choix est marqué sur la carte
  // de la question la plus récente qui précède le message et dont le texte correspond (aucune migration : le texte seul fait foi).
  const answers = useMemo(() => {
    const given = new Map<string, GivenAnswer & { entry?: LocalEntry }>();
    const hiddenKeys = new Set<string>();
    if (!master) return { given, hiddenKeys };
    const asked: { id: string; question: string; labels: string[] }[] = [];
    for (const { key, message: m, local } of items) {
      if (m.role === 'assistant') {
        const t = m.status === 'done' ? latestQuestion(m.actions) : null;
        if (t !== null) {
          const parsed = parseQuestion(t);
          if (parsed.choices.length > 0) asked.push({ id: m.id, question: parsed.question, labels: parsed.choices.map((c) => c.label) });
        }
        continue;
      }
      if (m.role !== 'user' || m.kind !== 'text' || !m.content || m.attachments?.length) continue;
      for (let i = asked.length - 1; i >= 0; i--) {
        const choice = answerChoice(m.content, asked[i].question);
        if (choice === null || !asked[i].labels.includes(choice)) continue;
        // Une seule réponse par carte : une seconde reste une bulle normale.
        if (!given.has(asked[i].id)) {
          given.set(asked[i].id, {
            choice,
            state: local?.state === 'failed' ? 'failed' : local?.state === 'sending' ? 'sending' : 'sent',
            error: local?.error,
            entry: local ?? undefined,
          });
          hiddenKeys.add(key);
        }
        break;
      }
    }
    return { given, hiddenKeys };
  }, [items, master]);
  // Réactions du Master : l'emoji va sur le message d'Antoine ; une réponse qui n'est qu'une réaction n'a pas de bulle
  // (sauf si aucun message d'Antoine ne la précède : elle reste alors visible).
  // Interaction avec les réponses par choix : si le dernier message d'Antoine avant la réaction est une réponse à une
  // question (sans bulle, voir `answers`), la pastille n'a pas de bulle où se poser et n'est pas affichée ; la réponse du
  // Master, elle, reste masquée. Choix assumé : la carte de la question montre déjà « Ta réponse », rien à ajouter.
  const { reactions, reactionOnly } = useMemo(() => {
    const only = new Set<string>();
    if (!master) return { reactions: new Map<string, ReactionEmoji>(), reactionOnly: only };
    let seenUser = false;
    for (const m of messages) {
      if (m.role === 'user' && m.kind === 'text') seenUser = true;
      else if (seenUser && isReactionOnly(m)) only.add(m.id);
    }
    return { reactions: reactionsByMessage(messages), reactionOnly: only };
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

  /** Un geste d'Antoine : le suivi forcé de l'ouverture s'arrête tout de suite. */
  const release = useCallback(() => {
    sticking.current = false;
    setRevealed(true);
  }, []);
  /** L'ouverture est finie quand le contenu ne bouge plus depuis un moment. */
  const opened = chat !== null || error !== null || failures > 0;
  const armSettle = useCallback(() => {
    if (!sticking.current) return;
    if (settle.current) clearTimeout(settle.current);
    settle.current = setTimeout(() => {
      sticking.current = false;
    }, 700);
  }, []);
  useEffect(() => {
    // Au pire (réseau très lent), la conversation s'affiche quand même.
    const fallback = setTimeout(() => setRevealed(true), 1500);
    return () => {
      clearTimeout(fallback);
      if (settle.current) clearTimeout(settle.current);
    };
  }, []);
  useEffect(() => {
    if (!opened) return;
    armSettle();
    // Une image pour se placer en bas, la suivante pour montrer : pas de délai fixe.
    let shown = 0;
    const placed = requestAnimationFrame(() => {
      if (sticking.current) scroll.current?.scrollToEnd({ animated: false });
      shown = requestAnimationFrame(() => setRevealed(true));
    });
    return () => {
      cancelAnimationFrame(placed);
      cancelAnimationFrame(shown);
    };
  }, [opened, armSettle]);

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

  // Filet de sécurité si le temps réel décroche : on relit pendant qu'une réponse s'écrit. Derrière le relais Vercel
  // (réseau qui bloque le serveur), il n'y a pas de temps réel du tout : relecture chaque seconde, et toutes les 5 s
  // hors réponse pour voir arriver les nouveaux messages.
  // Écran caché : aucune relecture (sauf conversation vocale ou file d'attente en cours) ; une relecture au retour.
  const screenActive = useScreenActive();
  const listening = screenActive || voiceOpen || queue.length > 0;
  const missed = useRef(false);
  useEffect(() => {
    if (!listening) {
      missed.current = true;
      return;
    }
    const back = missed.current;
    missed.current = false;
    if (!active && !relaisActif()) return;
    const read = () => void readLatest().catch(() => {});
    if (back) read();
    const timer = setInterval(read, !active ? 5000 : relaisActif() ? 1000 : 4000);
    return () => clearInterval(timer);
  }, [active, readLatest, listening]);

  // Relecture échouée à l'ouverture : nouveaux essais espacés tant que la discussion est à l'écran, et aussitôt au
  // retour sur l'écran ou du réseau.
  useEffect(() => {
    const back = screenActive && !shown.current;
    shown.current = screenActive;
    if (back) void retryRead();
  }, [screenActive, retryRead]);
  useEffect(() => {
    if (!failures || !screenActive) return;
    const timer = setTimeout(() => void retryRead(), retryDelay(failures));
    return () => clearTimeout(timer);
  }, [failures, screenActive, retryRead]);
  useEffect(() => {
    if (!isWeb) return;
    const online = () => void retryRead();
    window.addEventListener('online', online);
    return () => window.removeEventListener('online', online);
  }, [retryRead]);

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
      const c = masterInitialChoice(targets, chat, savedChoice(aiChoice.data, 'master'), quotaReadings, quotaNow, focus, urgence);
      return c ? { key: targetKey(c.target), model: c.model } : null;
    }
    const route = findModel(recommendedModelId)?.routes.find((r) => r.channel === 'local_engine');
    const d = defaultChoice(targets, { engineId: chat.engine_id, profileId: chat.profile_id, model: chat.model }, route);
    if (!d) return null;
    const steered = steerClaudeChoice(targets, d, quotaReadings, !chat.profile_id, quotaNow, focus, urgence);
    return { key: targetKey(steered.target), model: steered.model };
  }, [chat, enginesLoading, recommendedModelId, targets, quotaReadings, quotaNow, master, aiChoice.loading, aiChoice.data, focus, urgence]);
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
  /** Les envois partent en arrière-plan, l'un après l'autre (l'ordre des messages est gardé). */
  const outbox = useRef<Promise<void>>(Promise.resolve());
  const inFlight = useRef(0);
  /** Message de la file en train de partir : il est déjà dans la conversation, plus dans « En file ». */
  const [outgoing, setOutgoing] = useState<string | null>(null);
  function deliver(entry: LocalEntry, queuedId?: string) {
    inFlight.current += 1;
    setSending(true);
    optimistic.patch(entry.id, { state: 'sending', error: null });
    outbox.current = outbox.current.then(async () => {
      try {
        await sendMessage({
          chat: entry.route.chat,
          content: entry.content,
          engineId: entry.route.engineId,
          profileId: entry.route.profileId,
          model: entry.route.model,
          isFirst: entry.isFirst,
          attachments: entry.attachments,
        });
        if (queuedId) {
          // Retiré du stockage tout de suite : si l'écran a été quitté pendant l'envoi, l'état ne s'écrit plus et le
          // message repartirait une seconde fois à la réouverture.
          writeQueue(entry.chatId, removeFromQueue(readQueue(entry.chatId), queuedId));
          updateQueue((q) => removeFromQueue(q, queuedId));
        }
        refreshQuestions();
        // Le vrai message est relu AVANT de passer le local à « sent » : un local « sent » sans vrai message en face n'est plus
        // affiché, et la carte d'une question perdait un instant son « Ta réponse » (choix tous grisés, aucun coché).
        // `reload` ne lève jamais d'erreur : l'envoi, déjà réussi, ne peut pas être marqué « Pas envoyé » par erreur.
        await reload();
        optimistic.patch(entry.id, { state: 'sent' });
      } catch (e) {
        if (queuedId) {
          // Message de la file refusé : il reste en tête de la file (le message local disparaît), la file attend qu'Antoine la relance.
          optimistic.remove(entry.id);
          setError(errorMessage(e));
          setPaused(true);
        } else if (onScreen.current) optimistic.patch(entry.id, { state: 'failed', error: errorMessage(e) });
        else lostSends.recover(entry.chatId, { text: entry.content, files: entry.attachments });
      } finally {
        if (queuedId) setOutgoing((id) => (id === queuedId ? null : id));
        inFlight.current -= 1;
        if (inFlight.current === 0) setSending(false);
      }
    });
  }

  function send(preset?: string, answer = false, queued?: QueuedMessage): boolean {
    const content = (queued ? queued.text : (preset ?? draft.get())).trim();
    const attached = queued ? queued.files : answer ? [] : files;
    if ((!content && attached.length === 0) || (!answer && !queued && pending.length > 0) || !chat || !target || !choice || !synced) return false;
    if (sendLock.current) return false;
    sendLock.current = true;
    // Antoine envoie lui-même (pas la file) : la pause de la file est levée.
    if (!queued && !answer) setPaused(false);
    // Antoine envoie lui-même : on le ramène en bas pour voir son message et la réponse.
    atEnd.current = true;
    setAway(false);
    setFresh(false);
    setError(null);
    // Le message apparaît tout de suite ; la zone de texte et les pièces jointes sont vidées aussitôt.
    // Les aperçus (blob:) restent vivants : le message local et le vrai message les réutilisent.
    // (Un message sorti de la file n'a plus d'aperçu local : ses photos se chargent depuis le serveur.)
    const lastMessage = messagesRef.current[messagesRef.current.length - 1];
    const entry = makeLocal({
      chatId: chat.id,
      content,
      attachments: attached,
      after: lastMessage ? { id: lastMessage.id, created_at: lastMessage.created_at, role: lastMessage.role } : null,
      previews: queued ? {} : previews,
      isFirst: messagesRef.current.length === 0,
      route: { chat, engineId: target.engineId, profileId: target.profile.id, model: choice.model },
    });
    optimistic.add(entry);
    if (queued) setOutgoing(queued.id);
    else {
      if (preset === undefined) draft.set('');
      if (!answer) {
        setPreviews({});
        setFiles([]);
      }
    }
    deliver(entry, queued?.id);
    // Un second appui avant le prochain affichage ne doit pas renvoyer le même message.
    setTimeout(() => {
      sendLock.current = false;
    }, 0);
    return true;
  }

  // Modifier un message d'Antoine : le serveur remplace le texte, retire la suite et relance la réponse.
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editBusy, setEditBusy] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const startEdit = useCallback((id: string) => {
    setEditError(null);
    setEditingId(id);
  }, []);
  const cancelEdit = useCallback(() => setEditingId(null), []);
  async function submitEdit(m: ChatMessage, content: string) {
    if (!target || !choice || editBusy) return;
    setEditBusy(true);
    setEditError(null);
    try {
      const removed = new Set(messagesRemovedByEdit(messagesRef.current, m.id).map((x) => x.id));
      await editMessage({
        messageId: m.id,
        content,
        engineId: target.engineId,
        profileId: target.profile.id,
        model: choice.model,
      });
      // Les messages retirés partent tout de suite (même ceux plus anciens que la fenêtre relue) ; le reste vient du serveur.
      setMessages((list) => list.filter((x) => !removed.has(x.id)));
      setEditingId(null);
      atEnd.current = true;
      setAway(false);
      setFresh(false);
      await reload();
    } catch (e) {
      setEditError(errorMessage(e));
    } finally {
      setEditBusy(false);
    }
  }

  function retry(entry: LocalEntry) {
    atEnd.current = true;
    deliver(entry);
  }

  function discard(entry: LocalEntry) {
    optimistic.remove(entry.id);
    // Le texte revient dans la zone de saisie (si elle est vide) pour être corrigé ou renvoyé.
    if (!draft.get().trim() && entry.content) {
      draft.set(entry.content);
      input.current?.focus();
    }
  }

  /** Pendant une réponse ou un envoi : le texte et les fichiers déjà téléversés partent dans la file. */
  function enqueueDraft() {
    if (!chat || pending.length > 0) return;
    const content = draft.get().trim();
    if (!content && files.length === 0) return;
    updateQueue((q) => enqueue(q, { id: `${Date.now()}-${Math.random()}`, text: content, files }));
    Object.values(previews).forEach((u) => forgetPreview(u));
    setPreviews({});
    setFiles([]);
    draft.set('');
    setError(null);
  }

  /**
   * Ctrl/Cmd + Entrée, Ctrl/Cmd + clic, appui long : toujours dans la file. Rien d'actif : la file l'envoie aussitôt
   * (nextToSend). Sauf si la file est en pause (réponse arrêtée) : elle ne partirait pas, on envoie directement.
   */
  function queueDraft() {
    if (!active && !sending && (paused || pausesQueue(lastStatus))) void send();
    else enqueueDraft();
  }

  function editQueued(id: string) {
    const item = queue.find((q) => q.id === id);
    if (!item) return;
    const back = restoreToDraft(draft.get(), files, item);
    updateQueue((q) => removeFromQueue(q, id));
    draft.set(back.text);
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
  function givenFor(id: string): GivenAnswer | undefined {
    const g = answers.given.get(id);
    if (!g) return undefined;
    const { entry, ...rest } = g;
    return entry && rest.state === 'failed' ? { ...rest, onRetry: () => retry(entry) } : rest;
  }
  const onAnswer = useCallback((message: string) => void sendRef.current(message, true), []);

  // Pourquoi les boutons de réponse sont désactivés (null : on peut répondre).
  const answerBlocked = sending
    ? 'Envoi en cours…'
    : active
      ? 'Le Master écrit : attends la fin de sa réponse.'
      : !chat || enginesLoading
        ? 'Recherche de ton IA…'
        : !synced
          ? 'Actualisation de la discussion…'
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
    if (!synced || !cancelledId || cancelHandled.current === cancelledId) return;
    cancelHandled.current = cancelledId;
    const timer = setTimeout(() => setPaused(true), 0);
    return () => clearTimeout(timer);
  }, [cancelledId, synced]);

  const ready = synced && !!chat && chat.id === chatId && !enginesLoading && !!target && !!choice;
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
          style={[styles.flex, !revealed && styles.unrevealed]}
          onScrollBeginDrag={release}
          // Web : ni molette ni barre de défilement ne passent par onScrollBeginDrag.
          {...(isWeb ? { onWheel: release, onTouchStart: release, onPointerDown: release } : null)}
          contentContainerStyle={[
            styles.messages,
            // Web : la barre d'onglets flottante descend de la hauteur de l'encoche, le contenu aussi.
            isWeb && { paddingTop: Spacing.six + Spacing.four + insets.top },
            compactTop && styles.messagesCompact,
          ]}
          // À chaque image : un début de remontée doit être vu avant que le texte qui arrive ne ramène en bas.
          scrollEventThrottle={16}
          // Clavier du téléphone qui s'ouvre : la liste rétrécit, le dernier message reste en vue.
          onLayout={(e) => {
            if (e.nativeEvent.layout.height <= 0) {
              wasHidden.current = true;
              return;
            }
            if (stickToEnd && atEnd.current) scroll.current?.scrollToEnd({ animated: false });
            else if (stickToEnd && wasHidden.current) scroll.current?.scrollTo({ y: offsetY.current, animated: false });
            wasHidden.current = false;
          }}
          onScroll={(e) => {
            const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
            const distance = contentSize.height - contentOffset.y - layoutMeasurement.height;
            // Liste masquée : sa position retombe à zéro, on garde celle de lecture.
            if (layoutMeasurement.height <= 0) return;
            atEnd.current = followScroll(
              atEnd.current,
              sticking.current,
              offsetY.current,
              contentOffset.y,
              distance,
              layoutMeasurement.height,
            );
            offsetY.current = contentOffset.y;
            // Défilement pendant le chargement des anciens messages : on gardera la position d'arrivée.
            if (anchor.current && contentSize.height === anchor.current.height) anchor.current.y = contentOffset.y;
            // L'état ne change que si la réponse change : défiler ne redessine pas l'écran.
            const next = !atEnd.current && distance > 24;
            if (next !== away) setAway(next);
            if (atEnd.current && fresh) setFresh(false);
          }}
          onContentSizeChange={(_w, h) => {
            if (h <= 0) return;
            if (opened) armSettle();
            // Messages plus anciens ajoutés en haut : la hauteur gagnée est ajoutée au défilement, on reste sur le même message.
            const before = anchor.current;
            if (before) {
              anchor.current = null;
              lastHeight.current = h;
              if (h > before.height) scroll.current?.scrollTo({ y: before.y + (h - before.height), animated: false });
              return;
            }
            const previous = lastHeight.current;
            lastHeight.current = h;
            // Suivi du texte qui s'écrit, seulement si Antoine est en bas : une nouvelle ligne glisse, l'ouverture
            // d'une discussion et les gros ajouts arrivent directement.
            const move = contentMove(sticking.current, atEnd.current, previous, h, reducedMotion);
            if (stickToEnd && (move === 'jump' || move === 'glide')) {
              scroll.current?.scrollToEnd({ animated: move === 'glide' });
            } else if (move === 'offer' && !away) {
              setAway(true); // Remonté de peu, et la réponse continue sous l'écran : proposer d'y revenir.
            }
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
                        gone.current = true;
                        await deleteChat(chat.id);
                        screenCache.set(chatSnapshotKey(chat.id), null, cacheTicket);
                        router.replace('/atelier/discussions');
                      } catch (e) {
                        gone.current = false;
                        setError(errorMessage(e));
                        // Un essai a pu être sauté pendant la suppression : on reprend.
                        void retryRead();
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
          {items.map(({ key, message: m, local }) => {
            if (answers.hiddenKeys.has(key)) return null;
            if (m.kind === 'report') return <ReportCardMemo key={key} message={m} />;
            if (m.kind === 'event') return <AutoNoteMemo key={key} message={m} />;
            if (reactionOnly.has(m.id)) return null;
            // Jamais sur un message automatique, une session de travail, ni pendant une réponse (voir canEditMessage).
            const canEdit = synced && !local && !readOnly && !!chat && !!target && !!choice && !active && !sending && canEditMessage(chat, m, messages);
            const editing = canEdit && editingId === m.id;
            return (
              <MessageEntrance key={key} known={known} ids={[key, m.id]} mine={m.role === 'user'}>
                <Bubble
                  message={m}
                  onEdit={canEdit ? startEdit : undefined}
                  edit={
                    editing && chat
                      ? {
                          notices: editNotices(chat, messagesRemovedByEdit(messages, m.id).length),
                          busy: editBusy,
                          error: editError,
                          onCancel: cancelEdit,
                          onSubmit: (t) => void submitEdit(m, t),
                        }
                      : undefined
                  }
                  label={profileLabel(m.profile_id, m.engine_id)}
                  engineOnline={engineOnlineById(m.engine_id)}
                  master={master}
                  userLabel={userLabel}
                  showActions={m.id === last?.id}
                  question={questionById.get(m.id)}
                  reaction={reactions.get(m.id)}
                  answer={readOnly || !questionById.has(m.id) ? undefined : answerProps}
                  given={givenFor(m.id)}
                  previews={m.attachments?.length ? optimistic.previews : undefined}
                  hidden={!screenActive && m.status === 'running'}
                  failed={local?.state === 'failed'}
                  onRetry={local?.state === 'failed' ? () => retry(local) : undefined}
                  onDiscard={local?.state === 'failed' ? () => discard(local) : undefined}
                />
              </MessageEntrance>
            );
          })}
        </ScrollView>

        {/* Hauteur nulle : le bouton flotte juste au-dessus de la zone de saisie sans la recouvrir. */}
        <View pointerEvents="box-none" style={styles.jumpHost}>
          {(away || fresh) && stickToEnd ? (
            <Animated.View
              entering={FadeInDown.duration(160).reduceMotion(ReduceMotion.System)}
              exiting={FadeOutDown.duration(140).reduceMotion(ReduceMotion.System)}
              style={styles.jumpSlot}>
              <Pressable
                role="button"
                aria-label={fresh ? 'Nouveau message, descendre en bas' : 'Descendre en bas'}
                onPress={() => goToEnd(!reducedMotion)}
                style={({ pressed }) => [
                  styles.jump,
                  { backgroundColor: theme.backgroundElement, borderColor: theme.border },
                  pressed && styles.jumpPressed,
                ]}>
                <ThemedText type="smallBold" style={{ color: Accent.primary }}>
                  {fresh ? '↓ Nouveau message' : '↓'}
                </ThemedText>
              </Pressable>
            </Animated.View>
          ) : null}
        </View>

        {failures > 0 ? (
          <View role="status" style={styles.stale}>
            <ThemedText type="small" themeColor="textSecondary" style={styles.staleText}>
              La discussion n’est pas à jour.
            </ThemedText>
            <Pressable
              role="button"
              aria-label="Réessayer d’actualiser la discussion"
              disabled={retrying}
              onPress={() => void retryRead()}
              style={({ pressed }) => [styles.earlier, { borderColor: theme.border }, pressed && styles.jumpPressed]}>
              <ThemedText type="smallBold" style={{ color: Accent.primary }}>
                {retrying ? 'Essai en cours…' : 'Réessayer'}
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
          <View style={[styles.composer, narrow && styles.composerNarrow, isWeb && { paddingBottom: Spacing.three + insets.bottom }]}>
            <SendQueueList
              queue={outgoing ? queue.filter((q) => q.id !== outgoing) : queue}
              paused={paused}
              note={queueNote}
              onEdit={editQueued}
              onRemove={(id) => updateQueue((q) => removeFromQueue(q, id))}
              onResume={resumeQueue}
            />
            <DraftComposer
              draft={draft}
              inputRef={input}
              onSend={() => (active || sending ? enqueueDraft() : void send())}
              onQueue={queueDraft}
              onStop={stop}
              active={!!active}
              sending={sending}
              hasFiles={files.length > 0}
              ready={pending.length === 0 && ((synced && !!target) || !!active || sending)}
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
              effort={
                master
                  ? target?.profile.tool === 'claude'
                    ? masterEffort(chat, choice?.model)
                    : undefined
                  : pilot?.effort
              }
              canAddAi={!pilot}
              // Question en attente : les raccourcis laissent la place (et n'y répondent pas par mégarde).
              quickActions={pinned ? undefined : quickActions}
              onVoice={() => setVoiceChat(chatId)}
              onQuickAction={(a) => {
                if (a.send) send(a.send);
                else if (a.prefill !== undefined) {
                  draft.set(a.prefill);
                  input.current?.focus();
                }
              }}
            />
          </View>
        )}
        {voiceOpen && !readOnly && (
          <VoiceConversation
            messages={messages}
            onSend={(t) => send(t)}
            sendError={error}
            onClose={closeVoice}
          />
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

/** Comme la comparaison par défaut, sauf la réponse donnée : l'objet est recréé à chaque fois, son contenu compte. */
function sameBubble<P extends { given?: GivenAnswer }>(a: P, b: P): boolean {
  return (Object.keys(b) as (keyof P)[]).every((k) =>
    k === 'given'
      ? a.given?.choice === b.given?.choice && a.given?.state === b.given?.state && a.given?.error === b.given?.error
      : Object.is(a[k], b[k]),
  );
}

/** Une bulle ne se redessine que si son message ou ses réglages changent : pendant qu'une réponse s'écrit, seule la dernière bouge. */
const Bubble = memo(function Bubble({
  message,
  label,
  engineOnline,
  master,
  userLabel,
  showActions,
  question,
  reaction,
  answer,
  given,
  previews,
  hidden,
  failed,
  onRetry,
  onDiscard,
  onEdit,
  edit,
}: {
  /** Réponse en cours sur un écran caché : l'écriture lettre par lettre attend. */
  hidden?: boolean;
  message: ChatMessage;
  /** Présent seulement si ce message d'Antoine peut être modifié. */
  onEdit?: (messageId: string) => void;
  /** Présent pendant la modification de ce message : le champ remplace la bulle. */
  edit?: {
    notices: string[];
    busy: boolean;
    error: string | null;
    onCancel: () => void;
    onSubmit: (text: string) => void;
  };
  /** Emoji posé par le Master sur ce message d'Antoine. */
  reaction?: ReactionEmoji;
  /** Aperçus locaux des photos qu'Antoine vient d'envoyer (affichées sans attendre le réseau). */
  previews?: Record<string, string>;
  /** Message local qui n'est pas parti : atténué, avec « Réessayer » et « Supprimer ». */
  failed?: boolean;
  onRetry?: () => void;
  onDiscard?: () => void;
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
  /** Réponse déjà donnée par un choix à la question de ce message. */
  given?: GivenAnswer;
}) {
  const theme = useTheme();
  const [hover, setHover] = useState(false);
  const copyText = messageCopyText(message);
  const mine = message.role === 'user';
  const status = message.status;
  const { content, revealing } = useRevealedText(message.content ?? '', !mine && status === 'running', !hidden);
  const writing = status === 'running' || revealing;
  // Tant que rien n'est écrit, trois points animés tiennent la place de la première ligne.
  let waiting: string | null = null;
  if (!mine && status === 'pending' && engineOnline) waiting = 'Préparation de la réponse…';
  else if (!mine && status === 'running' && !content) waiting = 'L’IA réfléchit…';
  let note: string | null = null;
  if (status === 'pending' && !engineOnline) note = 'En attente de ton serveur IA (hors ligne).';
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
      <View style={[styles.bubbleColumn, master && !mine && styles.bubbleWide, mine && styles.mineColumn, edit && styles.editColumn]}>
      {message.attachments?.length ? (
        <View style={failed && styles.dim}>
          <MessageAttachments attachments={message.attachments} mine={mine} previews={previews} />
        </View>
      ) : null}
      {edit ? (
        <EditBox
          initial={message.content ?? ''}
          attachmentCount={message.attachments?.length ?? 0}
          notices={edit.notices}
          busy={edit.busy}
          error={edit.error}
          onCancel={edit.onCancel}
          onSubmit={edit.onSubmit}
        />
      ) : /* Antoine qui n'envoie que des fichiers : pas de bulle vide sous les pièces jointes. */
      mine && !content && !userLabel ? null : (
      <ThemedView
        type={mine ? undefined : 'backgroundElement'}
        style={[styles.bubble, mine && styles.mine, failed && styles.dim]}
        {...textZoneProps()}>
        {!mine && (
          <ThemedText type="small" themeColor="textSecondary">
            {shortProfileLabel(label)}
            {message.model ? ` · ${shortModelLabel(message.model.charAt(0).toUpperCase() + message.model.slice(1))}` : ''}
          </ThemedText>
        )}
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
            <MasterContent
              content={content}
              actions={message.actions}
              status={message.status}
              writing={writing}
              question={question}
              answer={answer}
              given={given}
            />
          ) : (
            <MessageContent text={content} writing={writing} />
          )
        ) : null}
        {waiting ? <WaitingDots label={waiting} /> : null}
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
      )}
      {mine && reaction ? (
        <View
          role="img"
          aria-label={reactionLabel(reaction)}
          style={[styles.reaction, { backgroundColor: theme.backgroundElement, borderColor: theme.background }]}>
          <ThemedText style={styles.reactionEmoji}>{reaction}</ThemedText>
        </View>
      ) : null}
      {failed ? (
        <View style={styles.failedRow}>
          <ThemedText type="small" style={styles.error}>
            Pas envoyé
          </ThemedText>
          <Pressable role="button" aria-label="Réessayer d’envoyer" onPress={onRetry} style={styles.failedButton}>
            <ThemedText type="smallBold" style={{ color: Accent.primary }}>
              Réessayer
            </ThemedText>
          </Pressable>
          <Pressable role="button" aria-label="Supprimer ce message" onPress={onDiscard} style={styles.failedButton}>
            <ThemedText type="smallBold" themeColor="textSecondary">
              Supprimer
            </ThemedText>
          </Pressable>
        </View>
      ) : null}
      {!edit && !failed && (copyText || onEdit || message.edited_at) ? (
        <View style={[styles.actions, mine && styles.actionsMine, !actionsVisible && styles.actionsHidden]}>
          {mine && message.edited_at ? (
            <ThemedText type="small" themeColor="textSecondary" style={styles.edited}>
              modifié
            </ThemedText>
          ) : null}
          {onEdit ? <EditButton onPress={() => onEdit(message.id)} /> : null}
          {copyText ? <CopyButton text={copyText} label={mine ? 'Copier ton message' : 'Copier le message'} /> : null}
        </View>
      ) : null}
      </View>
    </Pressable>
  );
}, sameBubble);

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

const styles = StyleSheet.create({
  flex: { flex: 1 },
  unrevealed: { opacity: 0 },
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
  jumpSlot: { position: 'absolute', bottom: Spacing.two },
  jumpPressed: { opacity: 0.8, transform: [{ scale: 0.95 }] },
  jump: {
    ...Tap,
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
  stale: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'center', gap: Spacing.two, paddingHorizontal: Spacing.three },
  staleText: { flexShrink: 1 },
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
  composerNarrow: { paddingHorizontal: Spacing.three - Spacing.one },
  dim: { opacity: 0.55 },
  failedRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'flex-end', columnGap: Spacing.three },
  failedButton: { ...Tap, paddingHorizontal: Spacing.one },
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
  bubbleColumn: { maxWidth: '88%', gap: Spacing.one },
  mineColumn: { alignItems: 'flex-end' },
  // maxWidth : un long mot (adresse, chemin) dans ton message passe à la ligne au lieu de sortir de l'écran.
  bubble: { maxWidth: '100%', padding: Spacing.three, borderRadius: Radius.large, gap: Spacing.one },
  bubbleWide: { maxWidth: '100%', flex: 1 },
  // Pastille de réaction : posée sous le coin de la bulle d'Antoine (marge négative), bordure aux couleurs du fond.
  reaction: {
    alignSelf: 'flex-end',
    marginTop: -Spacing.three,
    marginRight: Spacing.two,
    minWidth: 28,
    height: 28,
    paddingHorizontal: Spacing.one,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: Radius.large,
    borderWidth: 2,
  },
  reactionEmoji: { fontSize: 15, lineHeight: 20 },
  actions: { flexDirection: 'row', alignItems: 'center', paddingTop: Spacing.one },
  edited: { marginRight: Spacing.two },
  editColumn: { width: '100%' },
  actionsMine: { justifyContent: 'flex-end' },
  actionsHidden: { opacity: 0 },
  mine: { backgroundColor: Accent.primary },
  mineText: { color: Accent.onPrimary },
  error: { color: Accent.danger },
});
