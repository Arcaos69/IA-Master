// Éléments visuels de la dictée : icône micro (dessinée, sans police d'icônes) et onde qui défile avec le chrono.
import { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Fonts } from '@/constants/theme';
import type { LevelRef } from '@/lib/dictation';

const BARS = 36;
const TICK_MS = 80;
const BAR_MAX = 24;

/** Micro : capsule, arceau et pied. */
export function MicIcon({ color }: { color: string }) {
  return (
    <View style={styles.mic} aria-hidden>
      <View style={[styles.capsule, { borderColor: color }]} />
      <View style={[styles.arc, { borderColor: color }]} />
      <View style={[styles.stem, { backgroundColor: color }]} />
    </View>
  );
}

/** Onde de la voix (barres qui défilent de droite à gauche) et temps écoulé. */
export function DictationWave({ level, color }: { level: LevelRef; color: string }) {
  const [bars, setBars] = useState<number[]>(() => Array(BARS).fill(0));
  const [started] = useState(() => Date.now());
  const [now, setNow] = useState(started);

  useEffect(() => {
    const id = setInterval(() => {
      setBars((b) => [...b.slice(1), level.current ?? 0]);
      setNow(Date.now());
    }, TICK_MS);
    return () => clearInterval(id);
  }, [level]);

  const secs = Math.floor((now - started) / 1000);
  const clock = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;

  return (
    <View style={styles.waveRow} role="status" aria-label="Écoute en cours">
      <View style={styles.wave}>
        {bars.map((v, i) => (
          <View
            key={i}
            style={[styles.bar, { backgroundColor: color, height: Math.max(3, Math.round(v * BAR_MAX)) }]}
          />
        ))}
      </View>
      <ThemedText type="label" themeColor="textSecondary" style={styles.clock}>
        {clock}
      </ThemedText>
    </View>
  );
}

/** Rangée de la transcription (application PC) : « Transcription… » ou la progression du téléchargement du modèle. */
export function DictationStatus({ text }: { text: string }) {
  return (
    <View style={styles.waveRow} role="status" aria-live="polite" aria-label={text}>
      <ThemedText type="small" numberOfLines={2} style={styles.status}>
        {text}
      </ThemedText>
    </View>
  );
}

const styles = StyleSheet.create({
  status: { flex: 1, minWidth: 0 },
  mic: { width: 16, height: 20, alignItems: 'center' },
  capsule: { width: 8, height: 12, borderRadius: 4, borderWidth: 2 },
  arc: {
    position: 'absolute',
    top: 5,
    width: 14,
    height: 10,
    borderWidth: 2,
    borderTopWidth: 0,
    borderBottomLeftRadius: 7,
    borderBottomRightRadius: 7,
  },
  stem: { width: 2, height: 4, marginTop: 3 },
  waveRow: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8, minWidth: 0 },
  wave: {
    flex: 1,
    height: BAR_MAX + 4,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: 2,
    overflow: 'hidden',
  },
  bar: { width: 3, borderRadius: 2 },
  clock: { fontFamily: Fonts.mono, minWidth: 34, textAlign: 'right' },
});
