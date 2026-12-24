import { StyleSheet } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Spacing, Radius } from '@/constants/theme';

const MCP_URL = `${process.env.EXPO_PUBLIC_SUPABASE_URL ?? ''}/functions/v1/mcp`;

export function McpConnectorCard() {
  return (
    <ThemedView type="backgroundElement" style={styles.card}>
      <ThemedText type="smallBold">Connecteur pour Claude.ai et Claude Code</ThemedText>
      <ThemedText type="small" themeColor="textSecondary">
        Ajoute cette adresse comme connecteur personnalisé dans Claude.ai (Paramètres, Connecteurs) sur chacun de tes
        comptes, ou dans Claude Code. Ils pourront lire tes projets et y déposer leurs résultats,
        avec le quota de ton abonnement.
      </ThemedText>
      <ThemedText type="code" selectable>
        {MCP_URL}
      </ThemedText>
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  card: { padding: Spacing.three, borderRadius: Radius.large, gap: Spacing.two },
});
