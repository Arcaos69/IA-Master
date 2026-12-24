import { isSettingsSection } from '@ia-master/core';
import { Stack, router, useNavigation, usePathname } from 'expo-router';
import { useEffect } from 'react';
import { Platform, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { SettingsMenu } from '@/components/settings-menu';
import { useWideSettings } from '@/components/settings-page';
import { ThemedText } from '@/components/themed-text';
import { BottomTabInset, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

// Un lien direct vers une rubrique garde l'accueil derrière elle : le retour y mène.
export const unstable_settings = { initialRouteName: 'index' };

export default function ReglagesLayout() {
  const navigation = useNavigation();
  const wide = useWideSettings();
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const rubrique = usePathname().split('/')[2];

  // Toucher « Réglages » ramène à l'accueil, comme l'onglet Projets.
  useEffect(() => {
    return navigation.addListener('tabPress' as never, () => {
      const stack = navigation.getState()?.routes.find((r) => r.name === 'reglages')?.state;
      if (!stack || (stack.index ?? 0) === 0) return;
      router.dismissTo('/reglages');
    });
  }, [navigation]);

  const top = (Platform.OS === 'web' ? Spacing.six + Spacing.four : Spacing.three) + insets.top;

  return (
    <View style={[styles.row, { backgroundColor: theme.background }]}>
      {wide && (
        <ScrollView
          style={[styles.side, { borderRightColor: theme.border }]}
          contentContainerStyle={[styles.sideContent, { paddingTop: top, paddingBottom: BottomTabInset + insets.bottom + Spacing.four }]}>
          <ThemedText type="subtitle">Réglages</ThemedText>
          <SettingsMenu active={isSettingsSection(rubrique) ? rubrique : 'serveur'} />
        </ScrollView>
      )}
      <View style={styles.page}>
        <Stack screenOptions={{ headerShown: Platform.OS !== 'web', headerBackTitle: 'Réglages' }} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flex: 1, flexDirection: 'row' },
  side: { width: 320, flexGrow: 0, borderRightWidth: StyleSheet.hairlineWidth },
  sideContent: { paddingHorizontal: Spacing.three, gap: Spacing.three },
  page: { flex: 1, minWidth: 0 },
});
