import { activeClaudeUrgence, formatDuration, formatParisClock, type ClaudeUrgence } from '@ia-master/core';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Button } from '@/components/ui/button';
import { Chip } from '@/components/ui/chip';
import { Accent, Radius, Spacing } from '@/constants/theme';
import { saveUrgence } from '@/lib/ai-choices';
import { errorMessage } from '@/lib/errors';
import { useTheme } from '@/hooks/use-theme';

const DURATIONS: { label: string; hours: number | null }[] = [
  { label: '5 heures', hours: 5 },
  { label: '24 heures', hours: 24 },
  { label: 'Jusqu’à ce que je l’arrête', hours: null },
];

type Props = {
  urgence: ClaudeUrgence | null;
  /** Le mode focus est en cours : l'activation de l'Urgence l'arrêtera. */
  focusActive: boolean;
  now: number;
};

/** Mode Urgence : tous les comptes Claude jusqu'à 100 %. Seul un geste ici l'active, après confirmation. */
export function UrgenceCard({ urgence, focusActive, now }: Props) {
  const theme = useTheme();
  const [hours, setHours] = useState<number | null>(5);
  const [confirming, setConfirming] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const active = activeClaudeUrgence(urgence, now);

  async function run(on: boolean) {
    setSaving(true);
    setError(null);
    try {
      await saveUrgence(on, on && hours !== null ? new Date(Date.now() + hours * 3_600_000) : null);
      setConfirming(false);
    } catch (e) {
      setError(errorMessage(e));
    }
    setSaving(false);
  }

  if (active) {
    return (
      <View style={[styles.banner, { borderColor: Accent.danger, backgroundColor: theme.backgroundElement }]}>
        <ThemedText type="label" style={{ color: Accent.danger }}>
          Urgence active
        </ThemedText>
        <ThemedText type="heading">Tous les comptes jusqu’à 100 %</ThemedText>
        <ThemedText type="small" themeColor="textSecondary">
          {active.until !== null
            ? `Jusqu’à ${formatParisClock(new Date(active.until))}, heure de Paris (dans ${formatDuration(active.until - now)}).`
            : 'Jusqu’à ce que tu l’arrêtes.'}{' '}
          Un compte n’est quitté qu’à 100 % (5 h ou semaine) ou si sa limite est refusée.
        </ThemedText>
        {error && <ThemedText style={styles.error}>{error}</ThemedText>}
        <Button label="Arrêter l’urgence" variant="outline" loading={saving} onPress={() => run(false)} />
      </View>
    );
  }

  return (
    <ThemedView type="backgroundElement" style={styles.card}>
      <ThemedText type="heading">Urgence : tous les comptes jusqu’à 100 %</ThemedText>
      <ThemedText type="small" themeColor="textSecondary">
        Pour finir un travail pressé : plus aucun compte Claude n’est quitté avant 100 %.
      </ThemedText>
      <View style={styles.chips}>
        {DURATIONS.map((d) => (
          <Chip key={d.label} label={d.label} selected={hours === d.hours} onPress={() => setHours(d.hours)} />
        ))}
      </View>
      {error && <ThemedText style={styles.error}>{error}</ThemedText>}
      {confirming ? (
        <View style={styles.confirm}>
          <ThemedText type="small">
            Cela concerne tous les projets. Les limites de 5 h et de la semaine peuvent être vidées : il faudra alors
            attendre leur remise à zéro.{focusActive ? ' Le mode focus sera arrêté.' : ''}
          </ThemedText>
          <Button label="Confirmer l’urgence" loading={saving} onPress={() => run(true)} />
          <Button label="Annuler" variant="outline" disabled={saving} onPress={() => setConfirming(false)} />
        </View>
      ) : (
        <Button label="Activer le mode Urgence" variant="outline" onPress={() => setConfirming(true)} />
      )}
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  banner: { borderLeftWidth: 4, borderRadius: Radius.large, padding: Spacing.three, gap: Spacing.two },
  card: { borderRadius: Radius.large, padding: Spacing.three, gap: Spacing.three },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.two },
  confirm: { gap: Spacing.two },
  error: { color: Accent.danger },
});
