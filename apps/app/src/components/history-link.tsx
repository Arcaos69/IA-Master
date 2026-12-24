// Lien discret « Historique (N) » : tous les chantiers terminés.
import { useRouter } from 'expo-router';
import { StyleSheet } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Touchable } from '@/components/ui/touchable';
import { Tap } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

/** `count` null : nombre pas encore connu. `projectId` : la page s'ouvre filtrée sur ce projet. */
export function HistoryLink({ count, projectId }: { count: number | null; projectId?: string | null }) {
  const theme = useTheme();
  const router = useRouter();
  return (
    <Touchable
      role="link"
      aria-label={`Ouvrir l’historique des chantiers${count === null ? '' : ` : ${count}`}`}
      onPress={() => router.push(projectId ? `/projets/historique?projet=${projectId}` : '/projets/historique')}
      style={styles.link}>
      <ThemedText type="small" style={{ color: theme.accentText }}>
        Historique{count === null ? '' : ` (${count})`} →
      </ThemedText>
    </Touchable>
  );
}

const styles = StyleSheet.create({ link: { ...Tap, alignSelf: 'flex-start' } });
