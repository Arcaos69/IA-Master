import { Linking, Platform, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Button } from '@/components/ui/button';
import { Radius, Spacing } from '@/constants/theme';
import { desktopVersion, WINDOWS_APP_URL } from '@/lib/bureau';

/** « Applications » : installer IA Master sur ses appareils (Windows aujourd'hui, Android plus tard). */
export function ApplicationsCard() {
  // L'app mobile n'a rien à proposer ici pour l'instant.
  if (Platform.OS !== 'web') return null;
  const version = desktopVersion();

  return (
    <ThemedView type="backgroundElement" style={styles.card}>
      <ThemedText type="smallBold">Applications</ThemedText>
      {version !== null ? (
        <>
          <ThemedText type="small">Application Windows, version {version}</ThemedText>
          <ThemedText type="small" themeColor="textSecondary">
            Mises à jour automatiques.
          </ThemedText>
        </>
      ) : (
        <>
          <ThemedText type="small">IA Master sur ton PC : sa propre fenêtre, une icône sur le bureau.</ThemedText>
          <View style={styles.row}>
            <Button label="Télécharger pour Windows" onPress={() => Linking.openURL(WINDOWS_APP_URL)} />
          </View>
          <ThemedText type="small" themeColor="textSecondary">
            Si Windows affiche un avertissement, clique « Informations complémentaires » puis « Exécuter quand même ».
          </ThemedText>
        </>
      )}
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  card: { padding: Spacing.three, borderRadius: Radius.large, gap: Spacing.two },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.two },
});
