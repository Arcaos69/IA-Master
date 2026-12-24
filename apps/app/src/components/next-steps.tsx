import { noteText } from '@ia-master/core';
import { useCallback } from 'react';
import { StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Skeleton } from '@/components/ui/skeleton';
import { Radius, Spacing } from '@/constants/theme';
import { useAsync } from '@/hooks/use-async';
import { useTheme } from '@/hooks/use-theme';
import { listNotes } from '@/lib/data';

/**
 * « Prochaines étapes » d'un projet : la liste du Master, en lecture seule (c'est lui seul qui la tient à jour).
 * Les idées d'Antoine sont à part, dans « Mes idées ».
 */
export function NextSteps({ projectId, color }: { projectId: string; color: string }) {
  const theme = useTheme();
  const notes = useAsync(useCallback(() => listNotes(projectId), [projectId]), `notes:${projectId}`);
  const list = (notes.data ?? [])
    .filter((n) => n.kind === 'step')
    .sort((a, b) => b.created_at.localeCompare(a.created_at));

  return (
    <ThemedView type="backgroundElement" style={[styles.card, { borderColor: theme.border }]}>
      <View style={styles.head}>
        <View style={[styles.pin, { backgroundColor: color }]} />
        <ThemedText type="label">Prochaines étapes</ThemedText>
        <ThemedText type="code" themeColor="textSecondary">
          {list.length || ''}
        </ThemedText>
      </View>
      <ThemedText type="small" themeColor="textSecondary">
        Tenue à jour par le Master.
      </ThemedText>
      {!notes.data && notes.loading && <Skeleton count={1} height={20} />}
      {list.length === 0 && !notes.loading && (
        <ThemedText type="small" themeColor="textSecondary">
          Rien pour l’instant.
        </ThemedText>
      )}
      {list.map((note) => (
        <View key={note.id} style={[styles.row, { borderTopColor: theme.border }]}>
          <ThemedText type="small" selectable>
            {noteText(note)}
          </ThemedText>
          <ThemedText type="code" themeColor="textSecondary">
            {new Date(note.created_at).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' })}
          </ThemedText>
        </View>
      ))}
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  card: { borderRadius: Radius.large, padding: Spacing.three, gap: Spacing.two, borderWidth: 1 },
  head: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two },
  pin: { width: 10, height: 10, borderRadius: 2 },
  row: { gap: Spacing.half, paddingTop: Spacing.two, borderTopWidth: StyleSheet.hairlineWidth },
});
