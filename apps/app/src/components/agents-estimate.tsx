// Ligne « Fin estimée » de l'écran Agents : l'heure, la fourchette, et la raison d'un grand changement (mémoire de la
// session seulement, rien n'est écrit en base). Tout vient de @ia-master/core (estimateLines, explainShift).
import { estimateLines, explainShift, type Estimate, type EstimateSnapshot } from '@ia-master/core';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Radius, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

/** Durée pendant laquelle la raison d'un changement reste affichée. */
const NOTE_MS = 3 * 60_000;

export type EstimateLineProps = {
  estimate: Estimate | null;
  /** Instant du calcul (la minute en cours). */
  now: number;
  /** Change avec le filtre de projet : on repart d'une nouvelle référence. */
  filterKey: string;
};

export function AgentsEstimate({ estimate, now, filterKey }: EstimateLineProps) {
  const theme = useTheme();
  // Mémoire de la session : dernière référence comparée + dernière raison. Mise à jour pendant le rendu (sans effet).
  type Memory = { key: string; snap: EstimateSnapshot | null; note: { text: string; at: number } | null };
  const [mem, setMem] = useState<Memory>({ key: filterKey, snap: null, note: null });
  const snap: EstimateSnapshot | null = estimate
    ? { finishAt: estimate.finishAt, remaining: estimate.remaining, resumeAt: estimate.resumeAt, corrections: estimate.corrections }
    : null;
  if (mem.key !== filterKey || (!snap && mem.snap)) {
    setMem({ key: filterKey, snap, note: null });
  } else if (snap && !mem.snap) {
    setMem({ key: filterKey, snap, note: null });
  } else if (snap && mem.snap) {
    const text = explainShift(mem.snap, snap);
    if (text) setMem({ key: filterKey, snap, note: { text, at: now } });
  }
  const note = mem.note;

  if (!estimate) return null;
  const lines = estimateLines(estimate, now);
  const shownNote = note && now - note.at < NOTE_MS ? note.text : null;
  const label = [lines.main, lines.range, lines.rough, shownNote].filter(Boolean).join('. ');
  return (
    <View
      style={[styles.box, { backgroundColor: theme.backgroundElement, borderColor: theme.border }]}
      accessible
      role="status"
      aria-label={label}>
      <ThemedText type="smallBold">{lines.main}</ThemedText>
      <ThemedText type="small" themeColor="textSecondary">
        {[lines.range, lines.rough].filter(Boolean).join(' · ')}
      </ThemedText>
      {shownNote ? <ThemedText type="small">{shownNote}</ThemedText> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  box: { borderWidth: 1, borderRadius: Radius.large, paddingHorizontal: Spacing.three, paddingVertical: Spacing.two, gap: Spacing.half, minWidth: 0 },
});
