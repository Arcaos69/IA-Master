import { StyleSheet, View } from 'react-native';

import { Screen } from '@/components/screen';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Button } from '@/components/ui/button';
import { Spacing } from '@/constants/theme';
import { useAuth } from '@/lib/auth';
import { supabase } from '@/lib/supabase';

const MCP_URL = `${process.env.EXPO_PUBLIC_SUPABASE_URL ?? ''}/functions/v1/mcp`;

export default function ReglagesScreen() {
  const { session } = useAuth();
  return (
    <Screen title="Réglages">
      <ThemedView type="backgroundElement" style={styles.card}>
        <ThemedText type="smallBold">Connecteur pour Claude et Gemini</ThemedText>
        <ThemedText type="small" themeColor="textSecondary">
          Ajoute cette adresse comme connecteur personnalisé dans Claude.ai (Paramètres, Connecteurs) sur chacun de tes
          comptes, dans Claude Code ou dans Gemini CLI. Ils pourront lire tes projets et y déposer leurs résultats,
          avec le quota de ton abonnement.
        </ThemedText>
        <ThemedText type="code" selectable>
          {MCP_URL}
        </ThemedText>
      </ThemedView>

      <View style={styles.account}>
        <ThemedText type="small" themeColor="textSecondary">
          Connecté en tant que {session?.user.email}
        </ThemedText>
        <Button variant="secondary" label="Se déconnecter" onPress={() => supabase?.auth.signOut()} />
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  card: { padding: Spacing.three, borderRadius: Spacing.three, gap: Spacing.two },
  account: { alignItems: 'flex-start', gap: Spacing.one },
});
