// Conversation vocale : écran plein écran par-dessus la discussion. On parle, l'appli envoie à la fin de la phrase,
// lit la réponse à voix haute, puis écoute de nouveau. Tous les échanges restent écrits dans la discussion.
// Fermer l'écran (Quitter, retour, appli en arrière-plan) coupe le micro et la voix.
import { shouldCloseVoice } from '@ia-master/core';
import { useEffect } from 'react';
import { AppState, Modal, Pressable, ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ThemedText } from '@/components/themed-text';
import { CloseIcon, PauseMicIcon, VoiceOrb } from '@/components/voice-parts';
import { Accent, MaxContentWidth, Radius, Spacing, Touch } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { useVoiceConversation, type VoiceMessage } from '@/hooks/use-voice-conversation';
import { isMicPromptOpen, onMicPromptSettled } from '@/lib/mic-permission';
import { speechOutputAvailable } from '@/lib/voice-speech';

type Props = {
  messages: readonly VoiceMessage[];
  onSend: (text: string) => boolean;
  sendError: string | null;
  onClose: () => void;
};

export function VoiceConversation(props: Props) {
  // Le contenu n'existe que tant que l'écran est ouvert : le fermer coupe le micro, la voix et les minuteries.
  return (
    <Modal visible animationType="fade" onRequestClose={props.onClose} statusBarTranslucent>
      <VoiceScreen {...props} />
    </Modal>
  );
}

function VoiceScreen({ messages, onSend, sendError, onClose }: Props) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const voice = useVoiceConversation({ messages, onSend, sendError });
  const { state } = voice;
  const speechOk = speechOutputAvailable();

  const { stopAll } = voice;
  const close = () => {
    stopAll();
    onClose();
  };

  // Rien ne tourne en arrière-plan : si l'appli quitte l'écran, la conversation se ferme.
  // La demande d'autorisation du micro met aussi l'activité en pause : le micro n'est pas encore ouvert, on attend
  // la réponse, puis on ferme si l'appli n'est pas revenue à l'écran.
  useEffect(() => {
    const leave = () => {
      stopAll();
      onClose();
    };
    const sub = AppState.addEventListener('change', (next) => {
      if (shouldCloseVoice(next, isMicPromptOpen())) leave();
    });
    const unsubscribe = onMicPromptSettled((active) => {
      if (!active) leave();
    });
    return () => {
      sub.remove();
      unsubscribe();
    };
  }, [stopAll, onClose]);

  const orb = Math.round(Math.max(110, Math.min(width * 0.42, height * 0.24, 200)));
  const speaking = state.phase === 'speaking';
  const unavailable = !voice.supported || !speechOk;
  const hint = speaking ? 'Touche l’écran pour interrompre' : null;
  // Pendant la relecture, `said` porte le texte du téléphone, puis le texte envoyé.
  const youText = state.phase === 'listening' ? voice.live : voice.said;
  const youLabel = state.phase === 'listening' ? 'Tu dis' : 'Tu as dit';
  const canSend = !unavailable && state.phase === 'listening' && !state.paused && voice.live.trim() !== '';
  const resumeText = voice.failed ? 'Réessayer' : 'Reprendre';

  return (
    <View
      style={[
        styles.root,
        { backgroundColor: theme.background, paddingTop: insets.top + Spacing.three, paddingBottom: insets.bottom + Spacing.three },
      ]}>
      <Pressable
        role="button"
        aria-label="Interrompre l’IA et reprendre l’écoute"
        aria-disabled={!speaking}
        disabled={!speaking}
        onPress={voice.interrupt}
        style={styles.main}>
        <View style={styles.center}>
          <View style={styles.orbHost}>
            <VoiceOrb phase={state.phase} paused={state.paused} level={voice.level} size={orb} />
          </View>
          <View role="status" aria-live="polite">
            <ThemedText type="subtitle" style={styles.label}>
              {unavailable ? 'Conversation indisponible' : voice.label}
            </ThemedText>
            {voice.transcribingText ? (
              <ThemedText type="small" themeColor="textSecondary" style={styles.sub}>
                {voice.transcribingText}
              </ThemedText>
            ) : hint ? (
              <ThemedText type="small" themeColor="textSecondary" style={styles.sub}>
                {hint}
              </ThemedText>
            ) : null}
          </View>
        </View>

        {unavailable ? (
          <ThemedText themeColor="textSecondary" style={styles.notice}>
            {!voice.supported
              ? 'La reconnaissance vocale n’est pas disponible sur cet appareil. Utilise le micro de dictée ou le clavier.'
              : 'La synthèse vocale n’est pas disponible sur cet appareil : l’IA ne pourrait pas te répondre à voix haute.'}
          </ThemedText>
        ) : (
          <ScrollView style={styles.texts} contentContainerStyle={styles.textsContent} showsVerticalScrollIndicator={false}>
            <View style={[styles.bubble, { backgroundColor: theme.backgroundElement, borderColor: theme.border }]}>
              <ThemedText type="label" themeColor="textSecondary">
                {youLabel}
              </ThemedText>
              <ThemedText style={!youText ? { color: theme.textSecondary } : undefined}>
                {youText || (state.phase === 'listening' && !state.paused ? 'Parle : j’envoie quand tu t’arrêtes.' : '…')}
              </ThemedText>
            </View>
            {voice.reply ? (
              <View style={[styles.bubble, { backgroundColor: theme.backgroundSelected, borderColor: theme.border }]}>
                <ThemedText type="label" themeColor="textSecondary">
                  L’IA
                </ThemedText>
                <ThemedText>{voice.reply}</ThemedText>
              </View>
            ) : null}
          </ScrollView>
        )}

        {voice.notice ? (
          <ThemedText type="small" style={[styles.notice, { color: Accent.danger }]} role="alert">
            {voice.notice}
          </ThemedText>
        ) : null}
      </Pressable>

      {canSend ? (
        <Pressable
          role="button"
          aria-label="Envoyer maintenant"
          onPress={voice.sendNow}
          style={[styles.send, { backgroundColor: Accent.primary }]}>
          <ThemedText type="smallBold" style={{ color: Accent.onPrimary }}>
            Envoyer maintenant
          </ThemedText>
        </Pressable>
      ) : null}

      <View style={styles.actions}>
        {!unavailable ? (
          <View style={styles.action}>
            <Pressable
              role="button"
              aria-label={state.paused ? 'Reprendre l’écoute' : 'Mettre le micro en pause'}
              aria-pressed={state.paused}
              onPress={voice.togglePause}
              style={[
                styles.round,
                { backgroundColor: state.paused ? Accent.primary : theme.backgroundElement, borderColor: theme.border },
              ]}>
              <PauseMicIcon color={state.paused ? Accent.onPrimary : theme.text} paused={state.paused} />
            </Pressable>
            <ThemedText type="small" themeColor="textSecondary">
              {state.paused ? resumeText : 'Pause'}
            </ThemedText>
          </View>
        ) : null}
        <View style={styles.action}>
          <Pressable
            role="button"
            aria-label="Quitter la conversation vocale"
            onPress={close}
            style={[styles.round, { backgroundColor: theme.backgroundElement, borderColor: theme.border }]}>
            <CloseIcon color={theme.text} />
          </Pressable>
          <ThemedText type="small" themeColor="textSecondary">
            Quitter
          </ThemedText>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, alignItems: 'center', paddingHorizontal: Spacing.three },
  main: { flex: 1, width: '100%', maxWidth: MaxContentWidth, minHeight: 0, gap: Spacing.three },
  center: { alignItems: 'center', gap: Spacing.three, paddingTop: Spacing.three },
  orbHost: { alignItems: 'center', justifyContent: 'center' },
  label: { textAlign: 'center', fontSize: 26, lineHeight: 30 },
  sub: { textAlign: 'center', marginTop: Spacing.one },
  texts: { flex: 1, minHeight: 0 },
  textsContent: { gap: Spacing.two, paddingBottom: Spacing.two },
  bubble: { borderWidth: StyleSheet.hairlineWidth, borderRadius: Radius.large, padding: Spacing.three, gap: Spacing.one },
  notice: { textAlign: 'center', paddingHorizontal: Spacing.two },
  actions: { flexDirection: 'row', justifyContent: 'center', gap: Spacing.five, paddingTop: Spacing.three },
  action: { alignItems: 'center', gap: Spacing.one },
  send: {
    minHeight: Touch,
    justifyContent: 'center',
    paddingHorizontal: Spacing.four,
    borderRadius: Radius.large,
    marginTop: Spacing.two,
  },
  round: {
    width: 64,
    height: 64,
    minWidth: Touch,
    minHeight: Touch,
    borderRadius: 32,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
