import { lazy, Suspense, type ComponentProps } from 'react';
import { StyleSheet } from 'react-native';

import type { CreditReportPanel } from '@/components/credit-report-panel';
import { ThemedText } from '@/components/themed-text';
import { Skeleton } from '@/components/ui/skeleton';
import { Accent } from '@/constants/theme';

// Le bilan ne s'ouvre qu'au clic : son code n'est téléchargé qu'à ce moment-là, pas au démarrage.
const Panel = lazy(() =>
  import('@/components/credit-report-panel').then(
    (module) => ({ default: module.CreditReportPanel }),
    // Code introuvable (hors ligne, ou nouvelle version publiée entre-temps) : un message plutôt qu'un plantage.
    () => ({ default: Unavailable }),
  ),
);

function Unavailable() {
  return (
    <ThemedText style={styles.error} aria-live="polite">
      Impossible de charger le bilan. Recharge la page puis réessaie.
    </ThemedText>
  );
}

export function LazyCreditReportPanel(props: ComponentProps<typeof CreditReportPanel>) {
  return (
    <Suspense fallback={<Skeleton height={120} />}>
      <Panel {...props} />
    </Suspense>
  );
}

const styles = StyleSheet.create({
  error: { color: Accent.danger },
});
