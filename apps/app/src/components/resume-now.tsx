// « Reprendre maintenant » d'un chantier qui a une reprise programmée : le bouton annule la reprise, ce qui rend le
// chantier à la file. Quand cela n'aurait aucun effet, la raison est écrite à la place (resumeNowCheck, @ia-master/core).
import type { ResumeNow } from '@ia-master/core';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Button } from '@/components/ui/button';
import { Accent, Spacing } from '@/constants/theme';

export function ResumeNowAction({ check, onResume }: { check: ResumeNow; onResume: () => Promise<string | null> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!check.ok) {
    return (
      <ThemedText type="small" themeColor="textSecondary">
        {check.reason}
      </ThemedText>
    );
  }
  const resume = async () => {
    setBusy(true);
    setError(await onResume());
    setBusy(false);
  };
  return (
    <View style={styles.box}>
      <Button label="Reprendre maintenant" variant="outline" loading={busy} onPress={resume} />
      {error ? <ThemedText style={styles.error}>{error}</ThemedText> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  box: { gap: Spacing.one },
  error: { color: Accent.danger },
});
