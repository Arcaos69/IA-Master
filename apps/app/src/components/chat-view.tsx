import {
  ACCEPTED_FILE_TYPES,
  attachmentKind,
  defaultChoice,
  findModel,
  formatSize,
  MAX_ATTACHMENTS,
  type Attachment,
  type Chat,
  type ChatMessage,
  type ChatTarget,
} from '@ia-master/core';
import * as DocumentPicker from 'expo-document-picker';
import { Link } from 'expo-router';
import * as WebBrowser from 'expo-web-browser';
import { useCallback, useEffect, useMemo, useRef, useState, type ComponentRef } from 'react';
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

import { OnlineDot } from '@/components/engine-status';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Button } from '@/components/ui/button';
import { Chip } from '@/components/ui/chip';
import { Accent, BottomTabInset, MaxContentWidth, Spacing } from '@/constants/theme';
import { useEngines } from '@/hooks/use-engines';
import { useTheme } from '@/hooks/use-theme';
import { attachmentUrl, getChat, listMessages, sendMessage, stopReply, uploadAttachment, watchChat } from '@/lib/chat';
import { errorMessage } from '@/lib/errors';

const isWeb = Platform.OS === 'web';
const ACTIVE = ['pending', 'running', 'cancel_requested'];

const targetKey = (t: ChatTarget) => `${t.engineId}/${t.profile.id}`;

function upsert(list: ChatMessage[], message: ChatMessage): ChatMessage[] {
  const i = list.findIndex((m) => m.id === message.id);
  const next = i >= 0 ? list.map((m, j) => (j === i ? { ...m, ...message } : m)) : [...list, message];
  return next.sort((a, b) => a.created_at.localeCompare(b.created_at));
}

export function ChatView({ chatId, recommendedModelId }: { chatId: string; recommendedModelId?: string }) {
  const theme = useTheme();
  const { targets, engines, isOnline, loading: enginesLoading } = useEngines();
  const [chat, setChat] = useState<Chat | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [files, setFiles] = useState<Attachment[]>([]);
  const [uploading, setUploading] = useState(0);
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);

  const reload = useCallback(async () => {
    try {
      const [c, m] = await Promise.all([getChat(chatId), listMessages(chatId)]);
      setChat(c);
      setMessages(m);
    } catch (e) {
      setError(errorMessage(e));
    }
  }, [chatId]);

  useEffect(() => {
    const first = setTimeout(reload, 0);
    const stop = watchChat(chatId, (m) => setMessages((list) => upsert(list, m)));
    return () => {
      clearTimeout(first);
      stop();
    };
  }, [chatId, reload]);

  const active = messages.find((m) => m.role === 'assistant' && ACTIVE.includes(m.status));

  // Filet de sécurité si le temps réel décroche : on relit pendant qu'une réponse s'écrit.
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => listMessages(chatId).then(setMessages).catch(() => {}), 4000);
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
  const severalEngines = new Set(targets.map((t) => t.engineId)).size > 1;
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

  async function send() {
    const content = text.trim();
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
      setText('');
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
          contentContainerStyle={styles.messages}
          onContentSizeChange={() => scroll.current?.scrollToEnd({ animated: true })}
          keyboardShouldPersistTaps="handled">
          {isWeb && (
            <Link href="/discussions">
              <ThemedText type="linkPrimary">← Discussions</ThemedText>
            </Link>
          )}
          {isWeb && chat && <ThemedText type="subtitle">{chat.title}</ThemedText>}
          {chat?.system_context ? (
            <ThemedText type="small" themeColor="textSecondary">
              Le contexte {chat.task_id ? 'de la tâche' : 'du projet'} est transmis à l’IA au début de la discussion.
            </ThemedText>
          ) : null}
          {messages.length === 0 && chat && (
            <ThemedText themeColor="textSecondary">Écris ton premier message ci-dessous.</ThemedText>
          )}
          {messages.map((m) => (
            <Bubble
              key={m.id}
              message={m}
              label={profileLabel(m.profile_id, m.engine_id)}
              engineOnline={engineOnlineById(m.engine_id)}
            />
          ))}
        </ScrollView>

        <View style={styles.composer}>
          {error && <ThemedText style={styles.error}>{error}</ThemedText>}
          {!enginesLoading && targets.length === 0 ? (
            <ThemedText type="small" themeColor="textSecondary">
              Aucune IA prête : installe ou relance le moteur IA Master sur ton PC.{' '}
              <Link href="/reglages">
                <ThemedText type="linkPrimary">Voir dans Réglages →</ThemedText>
              </Link>
            </ThemedText>
          ) : (
            <View style={styles.row}>
              {targets.map((t) => (
                <Chip
                  key={targetKey(t)}
                  label={`${t.profile.label}${severalEngines ? ` · ${t.engineName}` : ''}${t.online ? '' : ' (hors ligne)'}`}
                  selected={choice?.key === targetKey(t)}
                  onPress={() => setChoice({ key: targetKey(t), model: t.profile.models[0]?.id ?? '' })}
                />
              ))}
            </View>
          )}
          {target && target.profile.models.length > 1 && (
            <View style={styles.row}>
              {target.profile.models.map((m) => (
                <Chip
                  key={m.id || 'defaut'}
                  label={m.label}
                  selected={choice?.model === m.id}
                  onPress={() => choice && setChoice({ ...choice, model: m.id })}
                />
              ))}
            </View>
          )}
          {target && !target.online && (
            <View style={styles.row}>
              <OnlineDot online={false} />
              <ThemedText type="small" themeColor="textSecondary">
                {target.engineName} est hors ligne : ton message partira quand le moteur sera relancé.
              </ThemedText>
            </View>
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
            <Button
              variant="secondary"
              label="📎"
              aria-label="Joindre une photo ou un fichier"
              onPress={pickFiles}
              disabled={!chat || files.length >= MAX_ATTACHMENTS}
            />
            <TextInput
              aria-label="Ton message"
              value={text}
              onChangeText={setText}
              onKeyPress={onKeyPress}
              placeholder={target ? `Écris à ${target.profile.label}…` : 'Écris ton message…'}
              placeholderTextColor={theme.textSecondary}
              multiline
              style={[
                styles.input,
                { color: theme.text, backgroundColor: theme.background, borderColor: theme.backgroundSelected },
              ]}
            />
            {active ? (
              <Button variant="secondary" label="Arrêter" onPress={stop} />
            ) : (
              <Button
                label="Envoyer"
                onPress={send}
                loading={sending}
                disabled={(!text.trim() && files.length === 0) || uploading > 0 || !target}
              />
            )}
          </View>
        </View>
      </ThemedView>
    </KeyboardAvoidingView>
  );
}

function Bubble({ message, label, engineOnline }: { message: ChatMessage; label: string; engineOnline: boolean }) {
  const mine = message.role === 'user';
  const status = message.status;
  let note: string | null = null;
  if (status === 'pending') {
    note = engineOnline ? 'Ton PC prépare la réponse…' : 'En attente de ton PC (hors ligne).';
  } else if (status === 'running' && !message.content) note = 'L’IA réfléchit…';
  else if (status === 'cancel_requested') note = 'Arrêt en cours…';
  else if (status === 'cancelled') note = 'Réponse arrêtée.';

  return (
    <View style={[styles.bubbleRow, mine && styles.mineRow]}>
      <ThemedView
        type={mine ? undefined : 'backgroundElement'}
        style={[styles.bubble, mine && styles.mine]}>
        {!mine && (
          <ThemedText type="small" themeColor="textSecondary">
            {label}
            {message.model ? ` · ${message.model}` : ''}
          </ThemedText>
        )}
        {message.attachments?.length ? (
          <View style={styles.row}>
            {message.attachments.map((a) => (
              <AttachmentView key={a.path} attachment={a} mine={mine} />
            ))}
          </View>
        ) : null}
        {message.content ? (
          <ThemedText selectable style={mine ? styles.mineText : undefined}>
            {message.content}
            {status === 'running' ? ' ▍' : ''}
          </ThemedText>
        ) : null}
        {note && (
          <ThemedText type="small" themeColor="textSecondary">
            {note}
          </ThemedText>
        )}
        {status === 'error' && <ThemedText style={styles.error}>{message.error ?? 'La réponse a échoué.'}</ThemedText>}
      </ThemedView>
    </View>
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
  messages: {
    width: '100%',
    maxWidth: MaxContentWidth,
    alignSelf: 'center',
    padding: Spacing.four,
    paddingTop: isWeb ? Spacing.six + Spacing.four : Spacing.four,
    gap: Spacing.three,
  },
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
  inputRow: { flexDirection: 'row', alignItems: 'flex-end', gap: Spacing.two },
  input: {
    flex: 1,
    minHeight: 44,
    maxHeight: 200,
    borderRadius: Spacing.two,
    borderWidth: 1,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two,
    fontSize: 16,
  },
  bubbleRow: { flexDirection: 'row' },
  mineRow: { justifyContent: 'flex-end' },
  bubble: { maxWidth: '88%', padding: Spacing.three, borderRadius: Spacing.three, gap: Spacing.one },
  mine: { backgroundColor: Accent.primary },
  mineText: { color: Accent.onPrimary },
  thumb: { width: 160, height: 160, borderRadius: Spacing.two },
  error: { color: Accent.danger },
});
