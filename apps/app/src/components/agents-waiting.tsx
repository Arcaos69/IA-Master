// Section « En attente » de l'écran Agents : les chantiers en file, dans leur ordre réel de passage (un chantier « après X »
// passe après X). Tout est en lecture : l'ordre et la raison viennent de @ia-master/core (waitingCards, queueReasons).
import { formatEstimateAt, waitingCards, type AgentCard, type WaitInfo } from '@ia-master/core';
import { useMemo } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { useElapsedText } from '@/components/agents-parts';
import { ThemedText } from '@/components/themed-text';
import { Spacing, Touch } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

export type WaitingProps = {
  cards: readonly AgentCard[];
  /** Nom du projet de chaque chantier, affiché seulement quand il y a plusieurs projets. */
  projectNames: ReadonlyMap<string, string>;
  multi: boolean;
  /** Début estimé de chaque chantier (calcul local) et minute courante. */
  estimates?: ReadonlyMap<string, { startAt: number; endAt: number }>;
  clock?: number;
  /** Heure à laquelle les cartes ont été construites, pour faire courir les durées. */
  builtAt: number;
  stale?: boolean;
  onOpen: (id: string) => void;
  /** Pourquoi chaque chantier en file n'a pas démarré (queueReasons). */
  reasons: ReadonlyMap<string, WaitInfo>;
};

export function AgentsWaiting({ cards, projectNames, multi, estimates, clock, builtAt, stale, onOpen, reasons }: WaitingProps) {
  const theme = useTheme();
  const waiting = useMemo(() => waitingCards(cards), [cards]);
  // File vide : rien à montrer (la colonne « En file » du Plateau dit déjà « vide »).
  if (waiting.length === 0) return null;
  const title = waiting.length === 1 ? 'Prochains chantiers' : `Prochains chantiers (${waiting.length})`;
  return (
    <View style={[styles.box, { backgroundColor: theme.backgroundElement, borderColor: theme.border }]} aria-label={title}>
      <ThemedText type="heading">{title}</ThemedText>
      <ThemedText type="small" themeColor="textSecondary">
        Déjà décidés par le Master. Ils démarreront dans cet ordre, dès que possible.
      </ThemedText>
      {waiting.map((c, i) => {
        const reason = reasons.get(c.id)?.text ?? '';
        const project = multi ? projectNames.get(c.projectId) : undefined;
        const est = estimates?.get(c.id);
        const start = est && clock !== undefined ? `démarre ${formatEstimateAt(est.startAt, clock)}` : null;
        return (
          <Pressable
            key={c.id}
            role="button"
            aria-label={`N° ${i + 1}, ${c.title}${project ? `, ${project}` : ''}. ${reason}. ${start ? `${start}. ` : ''}${c.elapsedText}. Ouvrir la fiche`}
            onPress={() => onOpen(c.id)}
            style={({ pressed }) => [styles.row, { borderTopColor: theme.border }, pressed && styles.pressed]}>
            <View style={[styles.rank, { borderColor: theme.border }]}>
              <ThemedText type="smallBold">{`n° ${i + 1}`}</ThemedText>
            </View>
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
              {start ? (
                <ThemedText type="small" themeColor="textSecondary">
                  {start}
                </ThemedText>
              ) : null}
              <ThemedText type="code" themeColor="textSecondary">
                <Elapsed card={c} builtAt={builtAt} stale={stale} />
              </ThemedText>
            </View>
          </Pressable>
        );
      })}
    </View>
  );
}

function Elapsed({ card, builtAt, stale }: { card: AgentCard; builtAt: number; stale?: boolean }) {
  return useElapsedText(card, builtAt, stale);
}

const styles = StyleSheet.create({
  box: { borderWidth: 1, borderBottomWidth: 3, borderRadius: 16, padding: Spacing.three, gap: Spacing.two, minWidth: 0 },
  row: { flexDirection: 'row', gap: Spacing.two, minHeight: Touch, paddingTop: Spacing.two, borderTopWidth: 1, alignItems: 'flex-start' },
  rank: { minWidth: 44, alignItems: 'center', borderWidth: 1, borderRadius: 999, paddingHorizontal: Spacing.one, paddingVertical: Spacing.half },
  body: { flex: 1, minWidth: 0, gap: Spacing.half },
  pressed: { opacity: 0.7 },
});
