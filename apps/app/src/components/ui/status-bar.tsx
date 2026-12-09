import { TASK_STATUSES, LABELS, type TaskStatus } from '@ia-master/core';
import { StyleSheet, View } from 'react-native';

import { Radius } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

/** Opacité de la couleur du projet pour chaque statut : plus c'est avancé, plus c'est plein. */
export const STATUS_STRENGTH: Record<TaskStatus, number> = { todo: 0, in_progress: 0.35, review: 0.65, done: 1 };

/** Barre segmentée : une portion par statut de chantier (Fini, À relire, En cours), le reste vide. */
export function StatusBar({ counts, color, height = 8 }: { counts: Record<TaskStatus, number>; color: string; height?: number }) {
  const theme = useTheme();
  const total = TASK_STATUSES.reduce((n, s) => n + counts[s], 0);
  const order: TaskStatus[] = ['done', 'review', 'in_progress'];
  const summary = TASK_STATUSES.map((s) => `${counts[s]} ${LABELS.taskStatus[s].toLowerCase()}`).join(', ');
  return (
    <View
      role="img"
      aria-label={total ? `Chantiers : ${summary}` : 'Aucun chantier'}
      style={[styles.track, { height, backgroundColor: theme.backgroundSelected }]}>
      {total > 0 &&
        order.map((s) =>
          counts[s] > 0 ? (
            <View
              key={s}
              style={{ flex: counts[s], backgroundColor: color, opacity: STATUS_STRENGTH[s] }}
            />
          ) : null,
        )}
      {total > 0 && counts.todo > 0 && <View style={{ flex: counts.todo }} />}
    </View>
  );
}

const styles = StyleSheet.create({
  track: { flexDirection: 'row', width: '100%', borderRadius: Radius.small, overflow: 'hidden', gap: 2 },
});
