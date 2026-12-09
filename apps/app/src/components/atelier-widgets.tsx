import { activityStreak, RUN_STATE_LABELS, shortProfileLabel, viewQuota, type ActivityDay, type QuotaReading } from '@ia-master/core';
import { Link } from 'expo-router';
import { useEffect } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import Animated, { Easing, useAnimatedStyle, useSharedValue, withDelay, withTiming } from 'react-native-reanimated';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { ProgressBar } from '@/components/ui/progress-bar';
import { Accent, projectColor, Radius, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import type { ReviewTask } from '@/lib/data';

/** Couleur d'une jauge selon le remplissage, pour lire l'état d'un coup d'œil. */
function gaugeColor(pct: number | null, full: boolean): string {
  if (full) return Accent.danger;
  if (pct === null) return Accent.muted;
  if (pct >= 80) return Accent.warning;
  return Accent.success;
}

/**
 * Une ligne par compte : la fenêtre la plus contraignante (souvent les 5 heures).
 * Un appui ouvre l'onglet Quotas pour le détail.
 */
export function QuotaStrip({
  accounts,
  readings,
  now,
}: {
  accounts: { id: string; label: string }[];
  readings: QuotaReading[];
  now: number;
}) {
  if (accounts.length === 0) return null;
  return (
    <Link href="/quotas" asChild>
      <Pressable style={({ pressed }) => pressed && styles.pressed} aria-label="Voir le détail des quotas">
        <ThemedView type="backgroundElement" style={styles.card}>
          {accounts.map(({ id, label }) => {
            const views = readings.filter((r) => r.profile_id === id).map((r) => viewQuota(r, now));
            // La fenêtre la plus remplie décide ; une limite atteinte passe avant tout.
            const worst = views.sort(
              (a, b) =>
                Number(b.state === 'full') - Number(a.state === 'full') || (b.usedPct ?? -1) - (a.usedPct ?? -1),
            )[0];
            const pct = worst?.usedPct ?? null;
            const full = worst?.state === 'full';
            const color = gaugeColor(pct, full);
            return (
              <View key={id} style={styles.quotaRow}>
                <ThemedText type="smallBold" style={styles.quotaName} numberOfLines={1}>
                  {shortProfileLabel(label)}
                </ThemedText>
                <View style={styles.flex}>
                  {pct !== null ? (
                    <ProgressBar
                      value={pct / 100}
                      color={color}
                      aria-label={`${label} : ${Math.round(pct)} % utilisés`}
                    />
                  ) : (
                    <View style={[styles.emptyTrack, { borderColor: color }]} />
                  )}
                </View>
                <ThemedText
                  type="code"
                  style={[styles.quotaFigure, { color: pct === null && !full ? undefined : color }]}>
                  {full ? 'plein' : pct === null ? (worst ? 'ok' : '—') : `${Math.round(pct)}%`}
                </ThemedText>
              </View>
            );
          })}
        </ThemedView>
      </Pressable>
    </Link>
  );
}

function Bar({ day, max, index }: { day: ActivityDay; max: number; index: number }) {
  const theme = useTheme();
  const height = useSharedValue(0);
  const target = max === 0 ? 0 : day.count / max;

  useEffect(() => {
    height.value = withDelay(60 * index, withTiming(target, { duration: 600, easing: Easing.out(Easing.cubic) }));
  }, [target, index, height]);

  const fill = useAnimatedStyle(() => ({
    height: `${Math.max(height.value * 100, day.count > 0 ? 8 : 0)}%`,
  }));

  return (
    <View style={styles.barColumn}>
      <View style={[styles.barTrack, { backgroundColor: theme.backgroundSelected }]}>
        <Animated.View
          style={[
            styles.barFill,
            {
              backgroundColor: day.isToday ? Accent.primary : theme.textSecondary,
            },
            fill,
          ]}
        />
      </View>
      <ThemedText type="code" style={day.isToday ? { color: theme.accentText } : undefined} themeColor="textSecondary">
        {day.letter}
      </ThemedText>
    </View>
  );
}

/** Bande des 7 derniers jours : messages envoyés par jour, aujourd'hui en vermillon. */
export function WeekStrip({ days }: { days: ActivityDay[] }) {
  const max = Math.max(0, ...days.map((d) => d.count));
  const total = days.reduce((n, d) => n + d.count, 0);
  const streak = activityStreak(days);
  const summary =
    total === 0
      ? 'Rien cette semaine. Un chantier à lancer ?'
      : `${total} message${total > 1 ? 's' : ''} sur 7 jours${streak > 1 ? ` · ${streak} jours d’affilée` : ''}`;
  return (
    <ThemedView type="backgroundElement" style={styles.card}>
      <View
        style={styles.bars}
        role="img"
        aria-label={`Activité : ${days.map((d) => `${d.count}`).join(', ')} messages du plus ancien à aujourd’hui`}>
        {days.map((day, i) => (
          <Bar key={day.key} day={day} max={max} index={i} />
        ))}
      </View>
      <ThemedText type="small" themeColor="textSecondary">
        {summary}
      </ThemedText>
    </ThemedView>
  );
}

/**
 * Les chantiers de tous les projets, avec la couleur de leur projet. « attention » : ce qui attend Antoine (la raison est
 * écrite) ; « state » : ce qui avance tout seul (l'état est écrit).
 */
export function ChantierList({ tasks, mode }: { tasks: ReviewTask[]; mode: 'attention' | 'state' }) {
  const theme = useTheme();
  return (
    <View>
      {tasks.map((task) => {
        const why = task.attention.trim();
        const detail = mode === 'attention' ? why || 'Prêt à être relu' : RUN_STATE_LABELS[task.run_state];
        return (
          <Link key={task.id} href={`/projets/tache/${task.id}`} asChild>
            <Pressable aria-label={`${task.title} : ${detail}`} style={({ pressed }) => pressed && styles.pressed}>
              <View style={[styles.reviewRow, { borderColor: theme.border }]}>
                <View style={[styles.swatch, { backgroundColor: projectColor(task.projectColor) }]} />
                <View style={styles.flex}>
                  <ThemedText type="small" numberOfLines={1}>
                    {task.title}
                  </ThemedText>
                  <ThemedText type="code" themeColor="textSecondary" numberOfLines={1}>
                    {task.projectName}
                    {mode === 'attention' && why ? ` · ${why}` : ''}
                  </ThemedText>
                </View>
                <ThemedText type="label" style={mode === 'attention' ? { color: theme.accentText } : undefined} themeColor={mode === 'state' ? 'textSecondary' : undefined}>
                  {mode === 'attention' ? 'Voir' : RUN_STATE_LABELS[task.run_state]}
                </ThemedText>
              </View>
            </Pressable>
          </Link>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    borderRadius: Radius.large,
    padding: Spacing.three,
    gap: Spacing.three,
  },
  quotaRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.three },
  quotaName: { width: 72 },
  quotaFigure: { width: 44, textAlign: 'right' },
  emptyTrack: {
    height: 6,
    borderRadius: Radius.small,
    borderWidth: 1,
    borderStyle: 'dashed',
  },
  bars: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: Spacing.two,
    height: 84,
  },
  barColumn: {
    flex: 1,
    alignItems: 'center',
    gap: Spacing.one,
    height: '100%',
  },
  barTrack: {
    flex: 1,
    width: '100%',
    maxWidth: 28,
    borderRadius: Radius.small,
    justifyContent: 'flex-end',
    overflow: 'hidden',
  },
  barFill: { width: '100%', borderRadius: Radius.small },
  reviewRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
    paddingVertical: Spacing.two + Spacing.one,
    borderBottomWidth: StyleSheet.hairlineWidth,
    minHeight: 48,
  },
  swatch: { width: 4, alignSelf: 'stretch', borderRadius: 2 },
  flex: { flex: 1 },
  pressed: { opacity: 0.7 },
});
