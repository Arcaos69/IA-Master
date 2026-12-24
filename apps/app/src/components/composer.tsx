// Zone de saisie d'une discussion, façon claude.ai : un seul cadre arrondi (pièces jointes, texte, puis la rangée
// « + », pastille de l'IA, micro, et un bouton principal : conversation vocale ou Envoyer, plus Arrêter pendant une
// réponse). Pendant la dictée, la rangée devient ✕, onde + chrono, ✓.
import {
  ACCEPTED_FILE_TYPES,
  ACCEPTED_MIME_TYPES,
  enterAction,
  MAX_ATTACHMENTS,
  type Attachment,
  type ChatEffort,
  type ChatTarget,
} from '@ia-master/core';
import * as DocumentPicker from 'expo-document-picker';
import { Link } from 'expo-router';
import { useLayoutEffect, type RefObject, type ComponentRef } from 'react';
import {
  ActivityIndicator,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput,
  useWindowDimensions,
  View,
  type TextInputKeyPressEvent,
} from 'react-native';
import Animated, { ReduceMotion, ZoomIn, ZoomOut } from 'react-native-reanimated';

import { AiPicker } from '@/components/ai-picker';
import { ComposerAttachments } from '@/components/composer-attachments';
import { ArrowUpIcon, CheckIcon, CrossIcon, PlusIcon } from '@/components/composer-icons';
import { DictationStatus, DictationWave, MicIcon } from '@/components/dictation-parts';
import { ThemedText } from '@/components/themed-text';
import { VoiceIcon } from '@/components/voice-parts';
import { Chip } from '@/components/ui/chip';
import { Accent, Fonts, Spacing, Touch } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import type { PickedFile } from '@/lib/chat';
import { useDictation } from '@/lib/dictation';
import { errorMessage } from '@/lib/errors';
import { speechOutputAvailable } from '@/lib/voice-speech';
import { useFilePaste } from '@/lib/web-files';

const isWeb = Platform.OS === 'web';
const FRAME_RADIUS = 26;
/** Le champ grandit avec le texte jusqu'à cette part de la hauteur de l'écran, puis défile. */
const MAX_HEIGHT_RATIO = 0.4;
const MIN_INPUT_HEIGHT = 28;
const SEND_LABEL = 'Envoyer (Ctrl + Entrée : mettre en file d’attente)';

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
  /** Toujours dans la file d'attente (Ctrl/Cmd + Entrée, Ctrl/Cmd + clic, appui long sur Envoyer). */
  onQueue: () => void;
  onStop: () => void;
  /** Une réponse s'écrit : le bouton Arrêter s'ajoute, et Envoyer met le message en file d'attente. */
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
  /** Niveau de réflexion affiché dans la pastille de l'IA (seulement quand il est imposé). */
  effort?: ChatEffort;
  /** Le choix de l'IA propose d'en ajouter une. */
  canAddAi?: boolean;
  quickActions?: readonly QuickAction[];
  onQuickAction: (action: QuickAction) => void;
  /** Ouvre la conversation vocale (le bouton n'apparaît que si l'appareil sait écouter et parler). */
  onVoice?: () => void;
};

export function Composer({ inputRef, ...p }: Props) {
  const theme = useTheme();
  const { height: screenHeight } = useWindowDimensions();
  const maxHeight = Math.round(screenHeight * MAX_HEIGHT_RATIO);
  const full = p.files.length + p.pending.length >= MAX_ATTACHMENTS;
  useFilePaste(inputRef, !p.disabled, p.onFiles);
  const dictation = useDictation({ text: p.text, onChangeText: p.onChangeText, onError: p.onError });

  // Web : le champ prend la hauteur de son texte (le navigateur ne le fait pas tout seul), avec défilement au-delà du maximum.
  // Mesuré avant l'affichage : la zone ne passe jamais par une hauteur intermédiaire visible.
  useLayoutEffect(() => {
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
        type: isWeb ? ACCEPTED_FILE_TYPES : ACCEPTED_MIME_TYPES,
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
    const ev = e.nativeEvent as TextInputKeyPressEvent['nativeEvent'] & { shiftKey?: boolean; ctrlKey?: boolean; metaKey?: boolean };
    if (!isWeb) return;
    const action = enterAction({ key: ev.key, ctrl: ev.ctrlKey, meta: ev.metaKey, shift: ev.shiftKey, active: p.active, sending: p.sending });
    if (action === 'none') return;
    e.preventDefault();
    send(action === 'queue');
  }

  /** `queue` : Ctrl/Cmd + Entrée, Ctrl/Cmd + clic ou appui long : le message va toujours dans la file d'attente. */
  function send(queue = false) {
    // Le texte affiché part tel quel ; les derniers mots en route ne doivent pas réécrire la zone vidée.
    if (dictation.listening || dictation.transcribing) dictation.detach();
    if (queue) p.onQueue();
    else p.onSend();
  }

  // Ctrl/Cmd + clic (web) : le clic arrive avec ses touches modificatrices, au premier niveau ou dans nativeEvent.
  function onSendPress(e: unknown) {
    const ev = e as { ctrlKey?: boolean; metaKey?: boolean; nativeEvent?: { ctrlKey?: boolean; metaKey?: boolean } } | undefined;
    send(!!(ev?.ctrlKey || ev?.metaKey || ev?.nativeEvent?.ctrlKey || ev?.nativeEvent?.metaKey));
  }

  const queueing = p.active || p.sending;
  // Un seul bouton principal : conversation vocale tant qu'il n'y a rien à envoyer, Envoyer sinon.
  // Pendant une réponse, Arrêter reste là et Envoyer apparaît à côté dès qu'il y a quelque chose.
  const hasContent = !!p.text.trim() || p.files.length > 0 || p.pending.length > 0;
  const showVoice = !queueing && !hasContent && !!p.onVoice && dictation.supported && speechOutputAvailable();
  const showSend = p.active ? hasContent : !showVoice;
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
          <ComposerAttachments files={p.files} pending={p.pending} previews={p.previews} onRemove={p.onRemoveFile} />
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
        {dictation.listening || dictation.transcribing ? (
          <View style={styles.toolbar}>
            <Pressable
              role="button"
              aria-label="Annuler la dictée"
              onPress={dictation.cancel}
              style={({ pressed }) => [styles.touch, pressed && styles.pressed]}>
              <View style={[styles.round, { backgroundColor: theme.backgroundSelected }]}>
                <CrossIcon color={theme.text} />
              </View>
            </Pressable>
            {dictation.statusText ? (
              <DictationStatus text={dictation.statusText} />
            ) : (
              <DictationWave level={dictation.level} color={theme.text} />
            )}
            {dictation.listening && (
              <Pressable
                role="button"
                aria-label="Arrêter la dictée"
                onPress={dictation.stop}
                style={({ pressed }) => [styles.touch, pressed && styles.pressed]}>
                <View style={[styles.round, styles.main]}>
                  <CheckIcon color={Accent.onPrimary} />
                </View>
              </Pressable>
            )}
          </View>
        ) : (
          <View style={styles.toolbar}>
            <View style={styles.tools}>
              <Pressable
                role="button"
                aria-label="Joindre une photo ou un fichier"
                onPress={pickFiles}
                disabled={p.disabled || full}
                style={({ pressed }) => [styles.touch, (p.disabled || full) && styles.off, pressed && styles.pressed]}>
                <View style={[styles.round, { backgroundColor: theme.backgroundSelected }]}>
                  <PlusIcon color={theme.textSecondary} />
                </View>
              </Pressable>
              <View style={styles.choice}>
                {noTarget ? (
                  <ThemedText type="small" themeColor="textSecondary" style={styles.noAi}>
                    Aucune IA prête.{' '}
                    <Link href="/reglages/serveur" withAnchor>
                      <ThemedText type="linkPrimary">Réglages →</ThemedText>
                    </Link>
                  </ThemedText>
                ) : (
                  <AiPicker compact targets={p.targets} choice={p.choice} onChange={p.onChoice} canAddAi={p.canAddAi} effort={p.effort} />
                )}
              </View>
            </View>
            <View style={styles.actions}>
              {(isWeb || dictation.supported) && (
                <Pressable
                  role="button"
                  aria-label="Dicter un message"
                  onPress={dictation.start}
                  style={({ pressed }) => [styles.touch, !dictation.supported && styles.off, pressed && styles.pressed]}>
                  <View style={[styles.round, { backgroundColor: theme.backgroundSelected }]}>
                    <MicIcon color={theme.textSecondary} />
                  </View>
                </Pressable>
              )}
              {p.active && (
                <Animated.View
                  entering={ZoomIn.duration(160).reduceMotion(ReduceMotion.System)}
                  exiting={ZoomOut.duration(120).reduceMotion(ReduceMotion.System)}>
                  <Pressable
                    role="button"
                    aria-label="Arrêter la réponse"
                    onPress={p.onStop}
                    style={({ pressed }) => [styles.touch, pressed && styles.pressed]}>
                    <View style={[styles.round, styles.main]}>
                      <View style={styles.stopSquare} />
                    </View>
                  </Pressable>
                </Animated.View>
              )}
              {showVoice && (
                <Animated.View key="voice" entering={ZoomIn.duration(140).reduceMotion(ReduceMotion.System)}>
                  <Pressable
                    role="button"
                    aria-label="Conversation vocale"
                    onPress={p.onVoice}
                    style={({ pressed }) => [styles.touch, pressed && styles.pressed]}>
                    <View style={[styles.round, styles.main]}>
                      <VoiceIcon color={Accent.onPrimary} />
                    </View>
                  </Pressable>
                </Animated.View>
              )}
              {/* Pendant une réponse ou un envoi, le même bouton met le message en file d'attente. */}
              {showSend && (
                <Animated.View key="send" entering={ZoomIn.duration(140).reduceMotion(ReduceMotion.System)}>
                  <Pressable
                    role="button"
                    aria-label={queueing ? 'Mettre en file d’attente (Ctrl + Entrée)' : SEND_LABEL}
                    {...(isWeb ? ({ title: SEND_LABEL } as object) : null)}
                    onPress={onSendPress}
                    onLongPress={() => send(true)}
                    disabled={!p.canSend || (p.sending && !queueing)}
                    style={({ pressed }) => [styles.touch, !p.canSend && styles.off, pressed && styles.pressed]}>
                    <View style={[styles.round, styles.main]}>
                      {p.sending && !p.canSend ? (
                        <ActivityIndicator color={Accent.onPrimary} />
                      ) : (
                        <ArrowUpIcon color={Accent.onPrimary} />
                      )}
                    </View>
                  </Pressable>
                </Animated.View>
              )}
            </View>
          </View>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: Spacing.two },
  // La marge verticale laisse aux étiquettes leur zone touchable de 44 px (la liste rogne ce qui dépasse).
  quick: { gap: Spacing.two, paddingVertical: Spacing.one },
  frame: {
    borderWidth: 1,
    borderRadius: FRAME_RADIUS,
    padding: Spacing.two,
    gap: Spacing.three - Spacing.one,
  },
  input: {
    fontSize: 16,
    fontFamily: Fonts.body,
    paddingTop: Spacing.one,
    paddingBottom: 0,
    paddingHorizontal: Spacing.two,
    minWidth: 0,
    ...(isWeb ? ({ outlineStyle: 'none' } as object) : null),
  },
  toolbar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: Spacing.two },
  tools: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: Spacing.two, minWidth: 0 },
  choice: { flexShrink: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center' },
  // Zone touchable de 44 px autour d'un rond de 40 px.
  touch: {
    width: Touch,
    height: Touch,
    margin: -Spacing.half,
    alignItems: 'center',
    justifyContent: 'center',
    ...(isWeb ? ({ transitionProperty: 'opacity, transform', transitionDuration: '120ms' } as object) : null),
  },
  round: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center' },
  main: { backgroundColor: Accent.primary },
  actions: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two },
  noAi: { flexShrink: 1 },
  stopSquare: { width: 12, height: 12, borderRadius: 2, backgroundColor: Accent.onPrimary },
  off: { opacity: 0.4 },
  pressed: { opacity: 0.7, transform: [{ scale: 0.92 }] },
  error: { color: Accent.danger },
});
