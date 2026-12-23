import { activeClaudeFocus, formatDuration, formatParisClock, type ClaudeFocus, type QuotaReading } from '@ia-master/core';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Button } from '@/components/ui/button';
import { Chip } from '@/components/ui/chip';
import { Accent, Radius, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { saveFocus } from '@/lib/ai-choices';
import { errorMessage } from '@/lib/errors';

const DURATIONS: { label: string; hours: number | null }[] = [
  { label: 'Jusqu’à 100 %', hours: null },
  { label: '24 h', hours: 24 },
  { label: '3 jours', hours: 72 },
];

type Props = {
  /** Comptes Claude prêts. */
  claudeIds: string[];
  label: (id: string) => string;
  focus: ClaudeFocus | null;
  readings: QuotaReading[];
  now: number;
  /** Le mode Urgence est en cours : activer le focus l'arrêtera. */
  urgenceActive: boolean;
};

/** Mode focus : un seul compte Claude pour tout le travail, jusqu'à 100 % de sa semaine. */
export function FocusCard({ claudeIds, label, focus, readings, now, urgenceActive }: Props) {
  const theme = useTheme();
  const [account, setAccount] = useState<string | null>(null);
  const [hours, setHours] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const active = activeClaudeFocus(focus, readings, claudeIds, now);

  async function run(id: string | null, until: Date | null) {
    setSaving(true);
    setError(null);
    try {
      await saveFocus(id, until);
    } catch (e) {
      setError(errorMessage(e));
    }
    setSaving(false);
  }

  if (active) {
    return (
      <View style={[styles.banner, { borderColor: Accent.primary, backgroundColor: theme.backgroundElement }]}>
        <ThemedText type="label" style={{ color: theme.accentText }}>
          Mode focus actif
        </ThemedText>
        <ThemedText type="heading">{label(active.profileId)}</ThemedText>
        <ThemedText type="small" themeColor="textSecondary">
          Tout le travail Claude passe sur ce compte jusqu’à 100 % de sa semaine
          {active.until !== null
            ? `, ou jusqu’à ${formatParisClock(new Date(active.until))} (dans ${formatDuration(active.until - now)})`
            : ''}
          . Si sa fenêtre de 5 h est pleine, la tâche reprend toute seule sur le même compte.
        </ThemedText>
        {error && <ThemedText style={styles.error}>{error}</ThemedText>}
        <Button label="Arrêter" variant="outline" loading={saving} onPress={() => run(null, null)} />
      </View>
    );
  }

  // Il faut au moins deux comptes Claude pour que le choix ait un sens.
  if (claudeIds.length < 2) return null;
  const chosen = account && claudeIds.includes(account) ? account : null;

  return (
    <ThemedView type="backgroundElement" style={styles.card}>
      <ThemedText type="heading">Utiliser un seul compte</ThemedText>
      <ThemedText type="small" themeColor="textSecondary">
        Le travail Claude (Master, chantiers, discussions) reste sur le compte choisi jusqu’à 100 % de sa semaine, puis
        le fonctionnement normal reprend.
      </ThemedText>
      <View style={styles.chips}>
        {claudeIds.map((id) => (
          <Chip key={id} label={label(id)} selected={chosen === id} onPress={() => setAccount(id)} />
        ))}
      </View>
      <View style={styles.chips}>
        {DURATIONS.map((d) => (
          <Chip key={d.label} label={d.label} selected={hours === d.hours} onPress={() => setHours(d.hours)} />
        ))}
      </View>
      {urgenceActive && <ThemedText type="smallBold">Activer le mode focus arrêtera le mode Urgence.</ThemedText>}
      {error && <ThemedText style={styles.error}>{error}</ThemedText>}
      <Button
        label="Activer le mode focus"
        disabled={!chosen}
        loading={saving}
        onPress={() => chosen && run(chosen, hours === null ? null : new Date(Date.now() + hours * 3_600_000))}
      />
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  banner: { borderLeftWidth: 4, borderRadius: Radius.large, padding: Spacing.three, gap: Spacing.two },
  card: { borderRadius: Radius.large, padding: Spacing.three, gap: Spacing.three },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.two },
  error: { color: Accent.danger },
});
