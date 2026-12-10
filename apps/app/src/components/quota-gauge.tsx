import { formatDuration, viewQuota, type QuotaReading, type QuotaState } from '@ia-master/core';
import { StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { ProgressBar } from '@/components/ui/progress-bar';
import { Accent, Spacing } from '@/constants/theme';

const STATE_COLOR: Record<QuotaState, string> = {
  ok: Accent.success,
  warning: Accent.warning,
  full: Accent.danger,
  reset: Accent.muted,
  unknown: Accent.muted,
};

const STATE_TEXT: Record<QuotaState, string> = {
  ok: 'disponible',
  warning: 'bientôt plein',
  full: 'limite atteinte',
  reset: 'remis à zéro depuis la dernière mesure',
  unknown: 'pas de détail',
};

/** Une fenêtre de limite (5 heures, 7 jours…) : jauge si l'outil a donné un pourcentage, sinon l'état seul. */
export function QuotaGauge({ reading, now, compact }: { reading: QuotaReading; now: number; compact?: boolean }) {
  const v = viewQuota(reading, now);
  const color = STATE_COLOR[v.state];
  return (
    <View style={styles.wrapper}>
      <View style={styles.row}>
        <ThemedText type="label" themeColor="textSecondary" style={styles.flex}>
          {reading.label}
        </ThemedText>
        <ThemedText type={compact ? 'code' : 'figure'} style={{ color: v.usedPct === null ? undefined : color }}>
          {v.usedPct === null ? '' : `${Math.round(v.usedPct)}%`}
        </ThemedText>
      </View>
      {v.usedPct !== null ? (
        <ProgressBar value={v.usedPct / 100} color={color} aria-label={`${reading.label} : ${Math.round(v.usedPct)} % utilisés`} />
      ) : (
        <View style={styles.row}>
          <View style={[styles.dot, { backgroundColor: color }]} />
          <ThemedText type="small">{STATE_TEXT[v.state]}</ThemedText>
        </View>
      )}
      {!compact && (
        <ThemedText type="code" themeColor="textSecondary">
          {v.resetsInMs !== null ? `remise à zéro dans ${formatDuration(v.resetsInMs)} · ` : ''}
          mesuré il y a {formatDuration(v.ageMs)}
        </ThemedText>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  wrapper: { gap: Spacing.one },
  row: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two },
  flex: { flex: 1, minWidth: 0 },
  dot: { width: 8, height: 8, borderRadius: 2 },
});
