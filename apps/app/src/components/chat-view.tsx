import {
  ACCEPTED_FILE_TYPES,
  attachmentKind,
  defaultChoice,
  findModel,
  splitCodeBlocks,
  shortModelLabel,
  shortProfileLabel,
  formatSize,
  MAX_ATTACHMENTS,
  mergeMessage,
  mergeMessages,
  type Attachment,
  type Chat,
  type ChatMessage,
} from '@ia-master/core';
import * as DocumentPicker from 'expo-document-picker';
import { Link, useRouter } from 'expo-router';
import * as WebBrowser from 'expo-web-browser';
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentRef, type ReactNode } from 'react';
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
  type TextInputKeyPressEvent,
} from 'react-native';

import { AiPicker, targetKey } from '@/components/ai-picker';
import { CodeBlock } from '@/components/code-block';
import { AutoNote, MasterContent, ReportCard } from '@/components/master-parts';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Button } from '@/components/ui/button';
import { Chip } from '@/components/ui/chip';
import { ConfirmDelete } from '@/components/ui/confirm-delete';
import { Accent, BottomTabInset, Fonts, MaxContentWidth, Spacing, Radius } from '@/constants/theme';
import { useEngines } from '@/hooks/use-engines';
import { useRevealedText } from '@/hooks/use-reveal';
import { useTheme } from '@/hooks/use-theme';
import { attachmentUrl, deleteChat, getChat, listMessages, sendMessage, stopReply, uploadAttachment, watchChat } from '@/lib/chat';
import { errorMessage } from '@/lib/errors';

const isWeb = Platform.OS === 'web';
const ACTIVE = ['pending', 'running', 'cancel_requested'];

export type QuickAction = {
  label: string;
  /** Envoyé tel quel. */
  send?: string;
  /** Placé dans la zone de saisie pour qu'Antoine complète (ex. : coller un rapport). */
  prefill?: string;
};

type ChatViewProps = {
  chatId: string;
  recommendedModelId?: string;
  /** Remplace le lien de retour et le titre en haut de la discussion. */
  header?: ReactNode;
  /** Conversation de pilotage ou du Master : comptes Claude seulement, modèle imposé. */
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
}: ChatViewProps) {
  const theme = useTheme();
  const router = useRouter();
  const engineState = useEngines();
  const { engines, isOnline, loading: enginesLoading } = engineState;
  // Pilotage : seulement les comptes Claude, avec le seul modèle prévu.
  const targets = useMemo(
    () =>
      pilot
        ? engineState.targets
            .filter((t) => t.profile.tool === 'claude')
            .map((t) => ({ ...t, profile: { ...t.profile, models: t.profile.models.filter((m) => m.id === pilot.model) } }))
        : engineState.targets,
    [engineState.targets, pilot],
  );
  const input = useRef<ComponentRef<typeof TextInput>>(null);
  const [chat, setChat] = useState<Chat | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [files, setFiles] = useState<Attachment[]>([]);
  const [uploading, setUploading] = useState(0);
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  /** Antoine est en bas de la conversation : la réponse qui s'écrit reste visible. S'il remonte lire, on ne le dérange pas. */
  const atEnd = useRef(true);

  const reload = useCallback(async () => {
    try {
      const [c, m] = await Promise.all([getChat(chatId), listMessages(chatId)]);
      setChat(c);
      setMessages((list) => mergeMessages(list, m));
    } catch (e) {
      setError(errorMessage(e));
    }
  }, [chatId]);

  useEffect(() => {
    const first = setTimeout(reload, 0);
    const stop = watchChat(chatId, (m) => setMessages((list) => mergeMessage(list, m)));
    return () => {
      clearTimeout(first);
      stop();
    };
  }, [chatId, reload]);

  const active = messages.find((m) => m.role === 'assistant' && ACTIVE.includes(m.status));

  // La conversation a avancé (nouveau message, réponse qui s'écrit, actions écrites) : on ira jusqu'en bas.
  const wantEnd = useRef(true);
  const last = messages[messages.length - 1];
  const progress = `${messages.length}:${last?.status ?? ''}:${last?.content?.length ?? 0}:${last?.actions?.length ?? 0}`;
  useEffect(() => {
    wantEnd.current = true;
  }, [progress]);

  // Filet de sécurité si le temps réel décroche : on relit pendant qu'une réponse s'écrit.
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => listMessages(chatId).then((m) => setMessages((list) => mergeMessages(list, m))).catch(() => {}), 4000);
    return () => clearInterval(timer);
  }, [active, chatId]);

  // Choix d'IA : celui d'Antoine, sinon le choix par défaut (dernier utilisé, IA conseillée, première en ligne).
  const [picked, setChoice] = useState<{ key: string; model: string } | null>(null);
  const fallback = useMemo(() => {
    if (!chat || enginesLoading) return null;
    const route = findModel(recommendedModelId)?.routes.find((r) => r.channel === 'local_engine');
    const d = defaultChoice(targets, { engineId: chat.engine_id, profileId: chat.profile_id, model: chat.model }, route);
    return d ? { key: targetKey(d.target), model: d.model } : null;
  }, [chat, enginesLoading, recommendedModelId, targets]);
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

  async function pickFiles() {
    if (!chat) return;
    setError(null);
    try {
      const res = await DocumentPicker.getDocumentAsync({
        type: isWeb ? ACCEPTED_FILE_TYPES : ['image/*', 'application/pdf', 'text/*'],
        multiple: true,
        copyToCacheDirectory: true,
      });
      if (res.canceled) return;
      const room = MAX_ATTACHMENTS - files.length;
      if (res.assets.length > room) setError(`10 fichiers au plus par message : les ${res.assets.length - room} derniers sont ignorés.`);
      const chosen = res.assets.slice(0, Math.max(0, room));
      setUploading((n) => n + chosen.length);
      for (const a of chosen) {
        try {
          const att = await uploadAttachment(chat.id, {
            name: a.name,
            type: a.mimeType ?? '',
            size: a.size ?? a.file?.size ?? 0,
            uri: a.uri,
            file: a.file,
          });
          setFiles((list) => [...list, att]);
        } catch (e) {
          setError(errorMessage(e));
        } finally {
          setUploading((n) => n - 1);
        }
      }
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  async function send(preset?: string) {
    const content = (preset ?? text).trim();
    if ((!content && files.length === 0) || uploading > 0 || !chat || !target || !choice) return;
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
        attachments: files,
      });
      if (preset === undefined) setText('');
      setFiles([]);
      await reload();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setSending(false);
    }
  }

  async function stop() {
    if (!active) return;
    try {
      await stopReply(active, engineOnlineById(active.engine_id));
      await reload();
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  function onKeyPress(e: TextInputKeyPressEvent) {
    const ev = e.nativeEvent as TextInputKeyPressEvent['nativeEvent'] & { shiftKey?: boolean };
    if (isWeb && ev.key === 'Enter' && !ev.shiftKey) {
      e.preventDefault();
      send();
    }
  }

  return (
    <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ThemedView style={styles.flex}>
        <ScrollView
          ref={scroll}
          style={styles.flex}
          contentContainerStyle={[styles.messages, compactTop && styles.messagesCompact]}
          scrollEventThrottle={64}
          onScroll={(e) => {
            const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
            atEnd.current = contentSize.height - contentOffset.y - layoutMeasurement.height < 120;
          }}
          onContentSizeChange={() => {
            if (!stickToEnd) return;
            // Une réponse s'écrit : on suit le texte sans animation (pas d'à-coups), si Antoine est resté en bas.
            if (active && atEnd.current) {
              wantEnd.current = false;
              scroll.current?.scrollToEnd({ animated: false });
              return;
            }
            // Sinon, seulement quand la conversation a avancé : replier ou déplier un en-tête ne fait pas défiler.
            if (!wantEnd.current) return;
            wantEnd.current = false;
            scroll.current?.scrollToEnd({ animated: true });
          }}
          keyboardShouldPersistTaps="handled">
          {header ?? (
            <>
              {isWeb && (
                <Link href="/atelier/discussions">
                  <ThemedText type="linkPrimary">← Discussions</ThemedText>
                </Link>
              )}
              {chat && (
                <View style={styles.titleRow}>
                  <ThemedText type="subtitle" style={styles.flex}>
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
          {messages.map((m) =>
            m.kind === 'report' ? (
              <ReportCard key={m.id} message={m} />
            ) : m.kind === 'event' ? (
              <AutoNote key={m.id} message={m} />
            ) : (
              <Bubble
                key={m.id}
                message={m}
                label={profileLabel(m.profile_id, m.engine_id)}
                engineOnline={engineOnlineById(m.engine_id)}
                master={master}
                userLabel={userLabel}
              />
            ),
          )}
        </ScrollView>

        {readOnly ? (
          <View style={styles.composer}>
            <ThemedText type="small" themeColor="textSecondary">
              {readOnly}
            </ThemedText>
          </View>
        ) : (
          <View style={styles.composer}>
            {error && <ThemedText style={styles.error}>{error}</ThemedText>}
            {!enginesLoading && targets.length === 0 ? (
              <ThemedText type="small" themeColor="textSecondary">
                Aucune IA prête pour l’instant.{' '}
                <Link href="/reglages">
                  <ThemedText type="linkPrimary">Voir dans Réglages →</ThemedText>
                </Link>
              </ThemedText>
            ) : (
              <View style={styles.pickerRow}>
                <AiPicker targets={targets} choice={choice} onChange={setChoice} />
                {pilot && (
                  <ThemedText type="label" themeColor="textSecondary">
                    {pilot.effortLabel}
                  </ThemedText>
                )}
              </View>
            )}
            {quickActions && quickActions.length > 0 && !active && (
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.quick}>
                {quickActions.map((a) => (
                  <Chip
                    key={a.label}
                    label={a.label}
                    onPress={() => {
                      if (a.send) send(a.send);
                      else if (a.prefill !== undefined) {
                        setText(a.prefill);
                        input.current?.focus();
                      }
                    }}
                  />
                ))}
              </ScrollView>
            )}
            {(files.length > 0 || uploading > 0) && (
              <View style={styles.row}>
                {files.map((f) => (
                  <Chip
                    key={f.path}
                    label={`${attachmentKind(f.name, f.type) === 'image' ? '🖼️' : '📄'} ${f.name} ✕`}
                    aria-label={`Retirer ${f.name}`}
                    onPress={() => setFiles((list) => list.filter((x) => x.path !== f.path))}
                  />
                ))}
                {uploading > 0 && (
                  <ThemedText type="small" themeColor="textSecondary">
                    Envoi de {uploading > 1 ? `${uploading} fichiers` : 'ton fichier'}…
                  </ThemedText>
                )}
              </View>
            )}
            <View style={styles.inputRow}>
              <Pressable
                role="button"
                aria-label="Joindre une photo ou un fichier"
                onPress={pickFiles}
                disabled={!chat || files.length >= MAX_ATTACHMENTS}
                style={({ pressed }) => [styles.iconButton, { borderColor: theme.border }, pressed && styles.pressed]}>
                <ThemedText type="heading" themeColor="textSecondary">
                  +
                </ThemedText>
              </Pressable>
              <TextInput
                ref={input}
                aria-label="Ton message"
                value={text}
                onChangeText={setText}
                onKeyPress={onKeyPress}
                placeholder="Ton message…"
                placeholderTextColor={theme.textSecondary}
                multiline
                style={[
                  styles.input,
                  { color: theme.text, backgroundColor: theme.backgroundElement, borderColor: theme.border },
                ]}
              />
              {active ? (
                <Button variant="secondary" label="Arrêter" onPress={stop} />
              ) : (
                <Button
                  label="Envoyer"
                  onPress={() => send()}
                  loading={sending}
                  disabled={(!text.trim() && files.length === 0) || uploading > 0 || !target}
                />
              )}
            </View>
          </View>
        )}
      </ThemedView>
    </KeyboardAvoidingView>
  );
}

function Bubble({
  message,
  label,
  engineOnline,
  master,
  userLabel,
}: {
  message: ChatMessage;
  label: string;
  engineOnline: boolean;
  master?: boolean;
  userLabel?: string;
}) {
  const mine = message.role === 'user';
  const status = message.status;
  const content = useRevealedText(message.content ?? '', !mine && status === 'running');
  let note: string | null = null;
  if (status === 'pending') {
    note = engineOnline ? 'Préparation de la réponse…' : 'En attente de ton serveur IA (hors ligne).';
  } else if (status === 'running' && !message.content) note = 'L’IA réfléchit…';
  else if (status === 'cancel_requested') note = 'Arrêt en cours…';
  else if (status === 'cancelled') note = 'Réponse arrêtée.';

  return (
    <View style={[styles.bubbleRow, mine && styles.mineRow]}>
      <ThemedView
        type={mine ? undefined : 'backgroundElement'}
        style={[styles.bubble, mine && styles.mine, master && !mine && styles.bubbleWide]}>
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
            <MasterContent message={{ ...message, content }} writing={status === 'running'} />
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
    </View>
  );
}

/** Texte de l'IA : les blocs de code (et surtout les prompts pour Claude Code) ont un bouton Copier. */
function MessageContent({ text, writing }: { text: string; writing: boolean }) {
  const parts = splitCodeBlocks(text);
  return (
    <>
      {parts.map((p, i) =>
        p.kind === 'text' ? (
          <ThemedText key={i} selectable>
            {p.text}
            {writing && i === parts.length - 1 ? ' ▍' : ''}
          </ThemedText>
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
    <Pressable onPress={open} aria-label={`Ouvrir ${attachment.name}`} accessibilityRole="link">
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
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two },
  messages: {
    width: '100%',
    maxWidth: MaxContentWidth,
    alignSelf: 'center',
    padding: Spacing.four,
    paddingTop: isWeb ? Spacing.six + Spacing.four : Spacing.four,
    gap: Spacing.three,
  },
  messagesCompact: { paddingTop: Spacing.three },
  composer: {
    width: '100%',
    maxWidth: MaxContentWidth,
    alignSelf: 'center',
    paddingHorizontal: Spacing.four,
    paddingTop: Spacing.two,
    paddingBottom: isWeb ? Spacing.four : BottomTabInset + Spacing.two,
    gap: Spacing.two,
  },
  row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: Spacing.two },
  pickerRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: Spacing.three },
  quick: { gap: Spacing.two },
  inputRow: { flexDirection: 'row', alignItems: 'flex-end', gap: Spacing.two },
  iconButton: {
    width: 44,
    height: 44,
    borderRadius: Radius.medium,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pressed: { opacity: 0.7 },
  input: {
    flex: 1,
    minHeight: 44,
    maxHeight: 200,
    borderRadius: Radius.medium,
    borderWidth: 1,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two,
    fontSize: 16,
    fontFamily: Fonts.body,
    minWidth: 0,
  },
  bubbleRow: { flexDirection: 'row' },
  mineRow: { justifyContent: 'flex-end' },
  bubble: { maxWidth: '88%', padding: Spacing.three, borderRadius: Radius.large, gap: Spacing.one },
  bubbleWide: { maxWidth: '100%', flex: 1 },
  mine: { backgroundColor: Accent.primary },
  mineText: { color: Accent.onPrimary },
  thumb: { width: 160, height: 160, borderRadius: Radius.medium },
  error: { color: Accent.danger },
});
