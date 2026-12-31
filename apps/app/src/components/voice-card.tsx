import {
  VOICE_SPEED_LABELS,
  VOICE_SPEED_RATES,
  VOICE_SPEEDS,
  frenchVoices,
  pickVoice,
  type DeviceVoice,
  type TranscriptionStatus,
} from '@ia-master/core';
import { Link } from 'expo-router';
import { useEffect, useState } from 'react';
import { Platform, Pressable, StyleSheet, Switch, View } from 'react-native';

import { ExpandButton, Hint, SettingsBlock, SettingsRow } from '@/components/settings-ui';
import { ThemedText } from '@/components/themed-text';
import { PRESSED, WEB_PRESS } from '@/constants/motion';
import { Accent, Fonts, Radius, Spacing, Touch } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { useVoicePreferences } from '@/hooks/use-voice-preferences';
import { canRecordSpeech } from '@/lib/dictation';
import { refreshTranscriptionStatus } from '@/lib/transcription';
import { cancelSpeech, listDeviceVoices, speakNow, speechOutputAvailable } from '@/lib/voice-speech';

const SAMPLE = 'Bonjour, voici ma voix. Je lirai mes réponses comme ça.';

const ENHANCED_STATE: Record<TranscriptionStatus['state'], string> = {
  ready: 'Active',
  no_key: 'Clé Groq à ajouter',
  key_refused: 'Groq refuse la clé : à remplacer',
  old_engine: 'Indisponible : moteur à mettre à jour',
  offline: 'En attente : moteur hors ligne',
};

/** Android : la phrase est relue par Whisper chez Groq ; le téléphone garde le direct et le secours. */
function EnhancedRecognitionRow() {
  const { prefs, update } = useVoicePreferences();
  const [capable] = useState(canRecordSpeech);
  const [status, setStatus] = useState<TranscriptionStatus['state'] | null>(null);

  useEffect(() => {
    if (!capable) return;
    let alive = true;
    void refreshTranscriptionStatus(0).then((s) => alive && setStatus(s.state));
    return () => {
      alive = false;
    };
  }, [capable]);

  const detail = !capable
    ? 'Non disponible sur cet appareil'
    : !prefs.enhanced
      ? 'Désactivée'
      : status
        ? ENHANCED_STATE[status]
        : 'Vérification…';

  return (
    <SettingsRow
      title="Reconnaissance améliorée (Groq)"
      detail={detail}
      action={
        <Switch
          aria-label="Reconnaissance améliorée (Groq)"
          value={capable && prefs.enhanced}
          disabled={!capable}
          trackColor={{ true: Accent.primary }}
          onValueChange={(enhanced) => update({ enhanced })}
        />
      }>
      <Hint>Ta voix est envoyée à Groq pour être transcrite.</Hint>
      {capable && prefs.enhanced && (status === 'no_key' || status === 'key_refused') ? (
        <Link href="/reglages/serveur" withAnchor>
          <ThemedText type="linkPrimary">{status === 'no_key' ? 'Ajouter la clé Groq →' : 'Remplacer la clé Groq →'}</ThemedText>
        </Link>
      ) : null}
    </SettingsRow>
  );
}

/** Réglages › Conversation vocale : voix française de l'appareil et vitesse de lecture. Tout reste sur l'appareil. */
export function VoiceCard() {
  const theme = useTheme();
  const { prefs, update } = useVoicePreferences();
  const available = speechOutputAvailable();
  const [voices, setVoices] = useState<DeviceVoice[] | null>(null);
  const [playing, setPlaying] = useState(false);
  const [choosing, setChoosing] = useState(false);

  useEffect(() => {
    if (!available) return;
    let alive = true;
    listDeviceVoices()
      .then((all) => alive && setVoices(frenchVoices(all)))
      .catch(() => alive && setVoices([]));
    return () => {
      alive = false;
      cancelSpeech();
    };
  }, [available]);

  if (!available) {
    return (
      <SettingsBlock
        title="Conversation vocale"
        intro="Cet appareil ne sait pas lire à voix haute : la conversation vocale n’est pas disponible ici.">
        {/* La dictée reste possible : la reconnaissance améliorée se règle quand même. */}
        {Platform.OS === 'android' ? <EnhancedRecognitionRow /> : null}
      </SettingsBlock>
    );
  }

  const current = prefs.voice === null ? 'Automatique' : (voices?.find((v) => v.id === prefs.voice)?.name ?? 'voix enregistrée');

  const chosen = voices ? pickVoice(voices, prefs.voice) : null;
  const listen = () => {
    if (playing) {
      cancelSpeech();
      setPlaying(false);
      return;
    }
    setPlaying(true);
    speakNow(SAMPLE, { voiceId: chosen?.id ?? null, rate: VOICE_SPEED_RATES[prefs.speed], onDone: () => setPlaying(false) });
  };

  const option = (key: string, label: string, selected: boolean, onPress: () => void) => (
    <Pressable
      {...WEB_PRESS}
      key={key}
      role="radio"
      accessibilityRole="radio"
      aria-checked={selected}
      accessibilityState={{ selected, checked: selected }}
      aria-label={label}
      onPress={onPress}
      style={({ pressed }) => [
        styles.choice,
        selected
          ? { backgroundColor: Accent.primary, borderColor: Accent.primary }
          : { backgroundColor: theme.background, borderColor: theme.border },
        pressed && styles.pressed,
      ]}>
      <ThemedText style={[styles.label, { color: selected ? Accent.onPrimary : theme.text }]}>{label}</ThemedText>
    </Pressable>
  );

  return (
    <SettingsBlock title="Conversation vocale" intro="La lecture des réponses se fait sur l’appareil, sans frais.">
      <SettingsRow
        title="Voix"
        detail={current}
        action={
          <>
            <Pressable
              {...WEB_PRESS}
              role="button"
              aria-label={playing ? 'Arrêter l’écoute' : 'Écouter la voix'}
              onPress={listen}
              style={({ pressed }) => [styles.choice, { borderColor: theme.border }, pressed && styles.pressed]}>
              <ThemedText style={[styles.label, { color: theme.text }]}>{playing ? 'Arrêter' : 'Écouter'}</ThemedText>
            </Pressable>
            <ExpandButton
              label={choosing ? 'Fermer' : 'Changer'}
              aria-label={choosing ? 'Fermer la liste des voix' : 'Changer la voix'}
              expanded={choosing}
              onPress={() => setChoosing((v) => !v)}
            />
          </>
        }>
        {choosing && (
          <View role="radiogroup" aria-label="Voix" style={styles.row}>
            {option('auto', 'Automatique', prefs.voice === null, () => update({ voice: null }))}
            {(voices ?? []).map((v) =>
              option(v.id, v.enhanced ? `${v.name} (qualité+)` : v.name, prefs.voice === v.id, () => update({ voice: v.id })),
            )}
          </View>
        )}
        {voices && voices.length === 0 ? <Hint>Aucune voix française trouvée : la voix par défaut de l’appareil sera utilisée.</Hint> : null}
      </SettingsRow>

      <SettingsRow title="Vitesse">
        <View role="radiogroup" aria-label="Vitesse" style={styles.row}>
          {VOICE_SPEEDS.map((s) => option(s, VOICE_SPEED_LABELS[s], prefs.speed === s, () => update({ speed: s })))}
        </View>
      </SettingsRow>

      {Platform.OS === 'android' ? <EnhancedRecognitionRow /> : null}
    </SettingsBlock>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.two },
  choice: {
    minHeight: Touch,
    minWidth: Touch,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: Spacing.three,
    borderRadius: Radius.small,
    borderWidth: 1,
  },
  pressed: PRESSED.soft,
  label: { fontFamily: Fonts.medium, fontSize: 14 },
});
