// Zone de saisie d'une discussion, façon claude.ai : un seul cadre arrondi (pièces jointes, texte, puis la rangée
// « + », choix de l'IA, micro, Envoyer/Arrêter). Pendant la dictée, la rangée devient ✕, onde + chrono, ✓.
import {
  ACCEPTED_FILE_TYPES,
  attachmentKind,
  formatSize,
  MAX_ATTACHMENTS,
  type Attachment,
  type ChatTarget,
} from '@ia-master/core';
import * as DocumentPicker from 'expo-document-picker';
import { Link } from 'expo-router';
import { useEffect, type RefObject, type ComponentRef } from 'react';
import {
  ActivityIndicator,
  Image,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput,
  useWindowDimensions,
  View,
  type TextInputKeyPressEvent,
} from 'react-native';

import { AiPicker } from '@/components/ai-picker';
import { DictationWave, MicIcon } from '@/components/dictation-parts';
import { ThemedText } from '@/components/themed-text';
import { Chip } from '@/components/ui/chip';
import { Accent, Fonts, Radius, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import type { PickedFile } from '@/lib/chat';
import { useDictation } from '@/lib/dictation';
import { errorMessage } from '@/lib/errors';
import { useFilePaste } from '@/lib/web-files';

const isWeb = Platform.OS === 'web';
const FRAME_RADIUS = 18;
/** Le champ grandit avec le texte jusqu'à cette part de la hauteur de l'écran, puis défile. */
const MAX_HEIGHT_RATIO = 0.4;
const MIN_INPUT_HEIGHT = 28;

export type QuickAction = {
  label: string;
  /** Envoyé tel quel. */
  send?: string;
  /** Placé dans la zone de saisie pour qu'Antoine complète (ex. : coller un rapport). */
  prefill?: string;
};

/** Fichier en cours de téléversement : sa carte affiche « envoi… ». */
export type PendingFile = { id: string; name: string; type: string; size: number; preview?: string };

type Props = {
  inputRef: RefObject<ComponentRef<typeof TextInput> | null>;
  text: string;
  onChangeText: (text: string) => void;
  onSend: () => void;
  onStop: () => void;
  /** Une réponse s'écrit : le bouton Envoyer devient Arrêter. */
  active: boolean;
  sending: boolean;
  canSend: boolean;
  /** La discussion n'est pas encore chargée : pas de pièce jointe possible. */
  disabled: boolean;
  files: Attachment[];
  pending: PendingFile[];
  /** Aperçus locaux des images déjà téléversées, par chemin. */
  previews: Record<string, string>;
  onRemoveFile: (path: string) => void;
  /** Chemin unique des fichiers (bouton « + », glisser-déposer, coller). */
  onFiles: (files: PickedFile[]) => void;
  onError: (message: string | null) => void;
  error: string | null;
  targets: ChatTarget[];
  enginesLoading: boolean;
  choice: { key: string; model: string } | null;
  onChoice: (choice: { key: string; model: string }) => void;
  effortLabel?: string;
  /** Le choix de l'IA propose d'en ajouter une. */
  canAddAi?: boolean;
  quickActions?: readonly QuickAction[];
  onQuickAction: (action: QuickAction) => void;
};

export function Composer({ inputRef, ...p }: Props) {
  const theme = useTheme();
  const { height: screenHeight } = useWindowDimensions();
  const maxHeight = Math.round(screenHeight * MAX_HEIGHT_RATIO);
  const full = p.files.length + p.pending.length >= MAX_ATTACHMENTS;
  useFilePaste(inputRef, !p.disabled, p.onFiles);
  const dictation = useDictation({ text: p.text, onChangeText: p.onChangeText, onError: p.onError });

  // Web : le champ prend la hauteur de son texte (le navigateur ne le fait pas tout seul), avec défilement au-delà du maximum.
  useEffect(() => {
    if (!isWeb) return;
    const el = inputRef.current as unknown as { style: Record<string, string>; scrollHeight: number } | null;
    if (!el?.style) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(Math.max(el.scrollHeight, MIN_INPUT_HEIGHT), maxHeight)}px`;
    el.style.overflowY = el.scrollHeight > maxHeight ? 'auto' : 'hidden';
  }, [p.text, inputRef, maxHeight]);

  async function pickFiles() {
    p.onError(null);
    try {
      const res = await DocumentPicker.getDocumentAsync({
        type: isWeb ? ACCEPTED_FILE_TYPES : ['image/*', 'application/pdf', 'text/*'],
        multiple: true,
        copyToCacheDirectory: true,
      });
      if (res.canceled) return;
      p.onFiles(
        res.assets.map((a) => ({
          name: a.name,
          type: a.mimeType ?? '',
          size: a.size ?? a.file?.size ?? 0,
          uri: a.uri,
          file: a.file,
        })),
      );
    } catch (e) {
      p.onError(errorMessage(e));
    }
  }

  function onKeyPress(e: TextInputKeyPressEvent) {
    const ev = e.nativeEvent as TextInputKeyPressEvent['nativeEvent'] & { shiftKey?: boolean };
    if (isWeb && ev.key === 'Enter' && !ev.shiftKey) {
      e.preventDefault();
      send();
    }
  }

  function send() {
    // Le texte affiché part tel quel ; les derniers mots en route ne doivent pas réécrire la zone vidée.
    if (dictation.listening) dictation.detach();
    p.onSend();
  }

  const noTarget = !p.enginesLoading && p.targets.length === 0;

  return (
    <View style={styles.wrap}>
      {p.error ? <ThemedText style={styles.error}>{p.error}</ThemedText> : null}
      {p.quickActions && p.quickActions.length > 0 && !p.active && (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.quick}>
          {p.quickActions.map((a) => (
            <Chip key={a.label} label={a.label} onPress={() => p.onQuickAction(a)} />
          ))}
        </ScrollView>
      )}
      <View style={[styles.frame, { backgroundColor: theme.backgroundElement, borderColor: theme.border }]}>
        {(p.files.length > 0 || p.pending.length > 0) && (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.cards}>
            {p.files.map((f) => (
              <FileCard
                key={f.path}
                name={f.name}
                type={f.type}
                size={f.size}
                preview={p.previews[f.path]}
                onRemove={() => p.onRemoveFile(f.path)}
              />
            ))}
            {p.pending.map((f) => (
              <FileCard key={f.id} name={f.name} type={f.type} size={f.size} preview={f.preview} uploading />
            ))}
          </ScrollView>
        )}
        <TextInput
          ref={inputRef}
          aria-label="Ton message"
          value={p.text}
          onChangeText={p.onChangeText}
          onKeyPress={onKeyPress}
          placeholder="Ton message…"
          placeholderTextColor={theme.textSecondary}
          multiline
          style={[styles.input, { color: theme.text, maxHeight }, !isWeb && { minHeight: MIN_INPUT_HEIGHT }]}
        />
        {dictation.listening ? (
          <View style={styles.toolbar}>
            <Pressable
              role="button"
              aria-label="Annuler la dictée"
              onPress={dictation.cancel}
              style={({ pressed }) => [styles.round, { borderColor: theme.border }, pressed && styles.pressed]}>
              <ThemedText themeColor="textSecondary" style={styles.cross}>
                ✕
              </ThemedText>
            </Pressable>
            <DictationWave level={dictation.level} color={theme.text} />
            <Pressable
              role="button"
              aria-label="Arrêter la dictée"
              onPress={dictation.stop}
              style={({ pressed }) => [styles.send, pressed && styles.pressed]}>
              <ThemedText style={styles.check}>✓</ThemedText>
            </Pressable>
          </View>
        ) : (
          <View style={styles.toolbar}>
            <View style={styles.tools}>
              <Pressable
                role="button"
                aria-label="Joindre une photo ou un fichier"
                onPress={pickFiles}
                disabled={p.disabled || full}
                style={({ pressed }) => [
                  styles.round,
                  { borderColor: theme.border },
                  (p.disabled || full) && styles.off,
                  pressed && styles.pressed,
                ]}>
                <ThemedText type="heading" themeColor="textSecondary" style={styles.plus}>
                  +
                </ThemedText>
              </Pressable>
              {noTarget ? (
                <ThemedText type="small" themeColor="textSecondary" style={styles.noAi}>
                  Aucune IA prête.{' '}
                  <Link href="/reglages">
                    <ThemedText type="linkPrimary">Réglages →</ThemedText>
                  </Link>
                </ThemedText>
              ) : (
                <AiPicker compact targets={p.targets} choice={p.choice} onChange={p.onChoice} canAddAi={p.canAddAi} />
              )}
              {p.effortLabel ? (
                <ThemedText type="label" themeColor="textSecondary">
                  {p.effortLabel}
                </ThemedText>
              ) : null}
            </View>
            <View style={styles.actions}>
              {isWeb && (
                <Pressable
                  role="button"
                  aria-label="Dicter un message"
                  onPress={dictation.start}
                  style={({ pressed }) => [styles.mic, !dictation.supported && styles.off, pressed && styles.pressed]}>
                  <MicIcon color={theme.textSecondary} />
                </Pressable>
              )}
              {p.active ? (
                <Pressable
                  role="button"
                  aria-label="Arrêter la réponse"
                  onPress={p.onStop}
                  style={({ pressed }) => [styles.send, pressed && styles.pressed]}>
                  <View style={styles.stopSquare} />
                </Pressable>
              ) : (
                <Pressable
                  role="button"
                  aria-label="Envoyer le message"
                  onPress={send}
                  disabled={!p.canSend || p.sending}
                  style={({ pressed }) => [styles.send, (!p.canSend || p.sending) && styles.off, pressed && styles.pressed]}>
                  {p.sending ? (
                    <ActivityIndicator color={Accent.onPrimary} />
                  ) : (
                    <ThemedText style={styles.arrow}>↑</ThemedText>
                  )}
                </Pressable>
              )}
            </View>
          </View>
        )}
      </View>
    </View>
  );
}

/** Petite carte d'une pièce jointe : miniature (image) ou icône, nom, taille, croix pour la retirer. */
function FileCard({
  name,
  type,
  size,
  preview,
  uploading,
  onRemove,
}: {
  name: string;
  type: string;
  size: number;
  preview?: string;
  uploading?: boolean;
  onRemove?: () => void;
}) {
  const theme = useTheme();
  const isImage = attachmentKind(name, type) === 'image';
  return (
    <View style={[styles.card, { borderColor: theme.border, backgroundColor: theme.background }]}>
      {isImage && preview ? (
        <Image source={{ uri: preview }} style={styles.cardThumb} resizeMode="cover" accessibilityLabel={name} />
      ) : (
        <View style={[styles.cardThumb, styles.cardIcon, { backgroundColor: theme.backgroundSelected }]}>
          <ThemedText>{isImage ? '🖼️' : '📄'}</ThemedText>
        </View>
      )}
      <View style={styles.cardText}>
        <ThemedText type="smallBold" numberOfLines={1}>
          {name}
        </ThemedText>
        <ThemedText type="label" themeColor="textSecondary">
          {uploading ? 'envoi…' : formatSize(size)}
        </ThemedText>
      </View>
      {onRemove ? (
        <Pressable
          role="button"
          aria-label={`Retirer ${name}`}
          onPress={onRemove}
          hitSlop={8}
          style={({ pressed }) => [styles.remove, pressed && styles.pressed]}>
          <ThemedText type="small" themeColor="textSecondary">
            ✕
          </ThemedText>
        </Pressable>
      ) : (
        <ActivityIndicator size="small" color={theme.textSecondary} />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: Spacing.two },
  quick: { gap: Spacing.two },
  frame: {
    borderWidth: 1,
    borderRadius: FRAME_RADIUS,
    paddingHorizontal: Spacing.three,
    paddingTop: Spacing.three - Spacing.one,
    paddingBottom: Spacing.two,
    gap: Spacing.two,
  },
  cards: { gap: Spacing.two },
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    width: 220,
    padding: Spacing.one + Spacing.half,
    paddingRight: Spacing.two,
    borderWidth: 1,
    borderRadius: Radius.large,
  },
  cardThumb: { width: 40, height: 40, borderRadius: Radius.medium },
  cardIcon: { alignItems: 'center', justifyContent: 'center' },
  cardText: { flex: 1, minWidth: 0 },
  remove: { width: 24, height: 24, alignItems: 'center', justifyContent: 'center' },
  input: {
    fontSize: 16,
    fontFamily: Fonts.body,
    paddingVertical: 0,
    paddingHorizontal: 0,
    minWidth: 0,
    ...(isWeb ? ({ outlineStyle: 'none' } as object) : null),
  },
  toolbar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: Spacing.two },
  tools: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: Spacing.two, minWidth: 0 },
  round: {
    width: 36,
    height: 36,
    borderRadius: 18,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  plus: { lineHeight: 24 },
  cross: { fontSize: 16, lineHeight: 20 },
  actions: { flexDirection: 'row', alignItems: 'center', gap: Spacing.one },
  mic: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  check: { color: Accent.onPrimary, fontFamily: Fonts.bold, fontSize: 18, lineHeight: 22 },
  noAi: { flexShrink: 1 },
  send: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: Accent.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  arrow: { color: Accent.onPrimary, fontFamily: Fonts.bold, fontSize: 20, lineHeight: 24 },
  stopSquare: { width: 12, height: 12, borderRadius: 2, backgroundColor: Accent.onPrimary },
  off: { opacity: 0.4 },
  pressed: { opacity: 0.7 },
  error: { color: Accent.danger },
});
