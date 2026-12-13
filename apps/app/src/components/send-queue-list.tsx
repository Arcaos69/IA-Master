// Messages en file d'attente, au-dessus de la zone de texte : un extrait d'une ligne, Modifier, Supprimer.
import { queueExcerpt, type QueuedMessage } from '@ia-master/core';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Spacing, Radius, Touch } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

type Props = {
  queue: QueuedMessage[];
  paused: boolean;
  /** Raison discrète de l'attente (ex. aucune IA prête), sinon null. */
  note: string | null;
  onEdit: (id: string) => void;
  onRemove: (id: string) => void;
  /** Relance la file en pause. */
  onResume: () => void;
};

const MAX_VISIBLE = 3;

export function SendQueueList({ queue, paused, note, onEdit, onRemove, onResume }: Props) {
  const theme = useTheme();
  if (queue.length === 0) return null;
  return (
    <View style={[styles.box, { borderColor: theme.border, backgroundColor: theme.backgroundElement }]}>
      <View style={styles.head}>
        <ThemedText type="smallBold">{paused ? `En pause (${queue.length})` : `En file (${queue.length})`}</ThemedText>
        {paused ? (
          <Pressable
            role="button"
            aria-label="Envoyer la file d’attente"
            onPress={onResume}
            style={({ pressed }) => [styles.tap, styles.resume, pressed && styles.pressed]}>
            <ThemedText type="smallBold">Envoyer</ThemedText>
          </Pressable>
        ) : null}
      </View>
      {note ? (
        <ThemedText type="label" themeColor="textSecondary">
          {note}
        </ThemedText>
      ) : null}
      {/* Au-delà de 3 messages, la liste défile en interne : elle ne cache pas la conversation. */}
      <ScrollView style={{ maxHeight: MAX_VISIBLE * Touch }} nestedScrollEnabled>
        {queue.map((q) => (
          <View key={q.id} style={styles.row}>
            <View style={styles.text}>
              <ThemedText type="small" numberOfLines={1}>
                {queueExcerpt(q)}
              </ThemedText>
              {q.files.length > 0 && q.text.trim() ? (
                <ThemedText type="label" themeColor="textSecondary">
                  {q.files.length === 1 ? '1 fichier joint' : `${q.files.length} fichiers joints`}
                </ThemedText>
              ) : null}
            </View>
            <Pressable
              role="button"
              aria-label="Modifier le message en file"
              onPress={() => onEdit(q.id)}
              style={({ pressed }) => [styles.tap, pressed && styles.pressed]}>
              <ThemedText type="small" themeColor="textSecondary">
                Modifier
              </ThemedText>
            </Pressable>
            <Pressable
              role="button"
              aria-label="Supprimer le message en file"
              onPress={() => onRemove(q.id)}
              style={({ pressed }) => [styles.tap, pressed && styles.pressed]}>
              <ThemedText type="small" themeColor="textSecondary">
                Supprimer
              </ThemedText>
            </Pressable>
          </View>
        ))}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  box: { borderWidth: 1, borderRadius: Radius.large, paddingHorizontal: Spacing.three, paddingTop: Spacing.two, gap: Spacing.one },
  head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 24 },
  row: { flexDirection: 'row', alignItems: 'center', gap: Spacing.one, minHeight: Touch },
  text: { flex: 1, minWidth: 0 },
  tap: { minHeight: Touch, minWidth: Touch, paddingHorizontal: Spacing.one, alignItems: 'center', justifyContent: 'center' },
  resume: { margin: -Spacing.two },
  pressed: { opacity: 0.7 },
});
