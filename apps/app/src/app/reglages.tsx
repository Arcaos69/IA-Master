import { StyleSheet, View } from 'react-native';

import { PlaceholderScreen } from '@/components/placeholder-screen';
import { ThemedText } from '@/components/themed-text';
import { Button } from '@/components/ui/button';
import { Spacing } from '@/constants/theme';
import { useAuth } from '@/lib/auth';
import { supabase } from '@/lib/supabase';

export default function ReglagesScreen() {
  const { session } = useAuth();
  return (
    <PlaceholderScreen
      title="Réglages"
      description="Comptes IA, clés API (stockées chiffrées côté serveur) et connecteur MCP pour Claude et Gemini.">
      <View style={styles.account}>
        <ThemedText type="small" themeColor="textSecondary">
          Connecté en tant que {session?.user.email}
        </ThemedText>
        <Button variant="secondary" label="Se déconnecter" onPress={() => supabase?.auth.signOut()} />
      </View>
    </PlaceholderScreen>
  );
}

const styles = StyleSheet.create({
  account: { alignItems: 'flex-start', gap: Spacing.one, marginTop: Spacing.four },
});
