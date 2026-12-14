// Section « En attente » de l'écran Agents : les chantiers en file, dans leur ordre réel de passage (un chantier « après X »
// passe après X). Tout est en lecture : l'ordre et la raison viennent de @ia-master/core (waitingCards, waitReason).
import { waitingCards, waitReason, type AgentCard } from '@ia-master/core';
import { useMemo } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Radius, Spacing, Touch } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

export type WaitingProps = {
  cards: readonly AgentCard[];
  /** Nom du projet de chaque chantier, affiché seulement quand il y a plusieurs projets. */
  projectNames: ReadonlyMap<string, string>;
  multi: boolean;
  onOpen: (id: string) => void;
};

export function AgentsWaiting({ cards, projectNames, multi, onOpen }: WaitingProps) {
  const theme = useTheme();
  const waiting = useMemo(() => waitingCards(cards), [cards]);
  return (
    <View style={[styles.box, { backgroundColor: theme.backgroundElement, borderColor: theme.border }]} aria-label="En attente">
      <View style={styles.head}>
        <ThemedText type="heading">En attente</ThemedText>
        <ThemedText type="code" themeColor="textSecondary">
          {waiting.length}
        </ThemedText>
      </View>
      {waiting.length === 0 ? (
        <ThemedText type="small" themeColor="textSecondary">
          Rien en attente
        </ThemedText>
      ) : (
        waiting.map((c, i) => {
          const reason = waitReason(c, cards);
          const project = multi ? projectNames.get(c.projectId) : undefined;
          return (
            <Pressable
              key={c.id}
              role="button"
              aria-label={`N° ${i + 1}, ${c.title}${project ? `, ${project}` : ''}. ${reason}. ${c.elapsedText}. Ouvrir la fiche`}
              onPress={() => onOpen(c.id)}
              style={({ pressed }) => [styles.row, { borderTopColor: theme.border }, pressed && styles.pressed]}>
              <ThemedText type="smallBold" style={styles.rank}>
                {`n° ${i + 1}`}
              </ThemedText>
              <View style={styles.body}>
                <ThemedText type="smallBold" numberOfLines={2}>
                  {c.title}
                </ThemedText>
                {project ? (
                  <ThemedText type="code" themeColor="textSecondary" numberOfLines={1}>
                    {project}
                  </ThemedText>
                ) : null}
                <ThemedText type="small" themeColor="textSecondary">
                  {reason}
                </ThemedText>
                <ThemedText type="code" themeColor="textSecondary">
                  {c.elapsedText}
                </ThemedText>
              </View>
            </Pressable>
          );
        })
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  box: { borderWidth: 1, borderRadius: Radius.large, padding: Spacing.three, gap: Spacing.two, minWidth: 0 },
  head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: Spacing.two },
  row: { flexDirection: 'row', gap: Spacing.two, minHeight: Touch, paddingTop: Spacing.two, borderTopWidth: 1, alignItems: 'flex-start' },
  rank: { width: 40 },
  body: { flex: 1, minWidth: 0, gap: Spacing.half },
  pressed: { opacity: 0.7 },
});
