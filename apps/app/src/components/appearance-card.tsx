import { THEME_LABELS, THEME_PREFERENCES } from '@ia-master/core';
import { Pressable, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { PRESSED, WEB_PRESS } from '@/constants/motion';
import { Accent, Fonts, Radius, Spacing, Touch } from '@/constants/theme';
import { useThemePreference } from '@/hooks/use-color-scheme';
import { useTheme } from '@/hooks/use-theme';

/** Réglages › Apparence : Automatique (comme l'appareil), Clair ou Sombre. Le choix s'applique tout de suite. */
export function AppearanceCard() {
  const { preference, setPreference } = useThemePreference();
  const theme = useTheme();
  return (
    <ThemedView type="backgroundElement" style={styles.card}>
      <ThemedText type="smallBold">Apparence</ThemedText>
      <ThemedText type="small" themeColor="textSecondary">
        Automatique suit le thème clair ou sombre de ton appareil.
      </ThemedText>
      <View role="radiogroup" aria-label="Apparence" style={styles.row}>
        {THEME_PREFERENCES.map((choice) => {
          const selected = preference === choice;
          return (
            <Pressable
              {...WEB_PRESS}
              key={choice}
              role="radio"
              accessibilityRole="radio"
              aria-checked={selected}
              accessibilityState={{ selected, checked: selected }}
              aria-label={THEME_LABELS[choice]}
              onPress={() => setPreference(choice)}
              style={({ pressed }) => [
                styles.choice,
                selected
                  ? { backgroundColor: Accent.primary, borderColor: Accent.primary }
                  : { backgroundColor: theme.background, borderColor: theme.border },
                pressed && styles.pressed,
              ]}>
              <ThemedText style={[styles.label, { color: selected ? Accent.onPrimary : theme.text }]}>{THEME_LABELS[choice]}</ThemedText>
            </Pressable>
          );
        })}
      </View>
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  card: { padding: Spacing.three, borderRadius: Radius.large, gap: Spacing.two },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.two },
  choice: {
    minHeight: Touch,
    minWidth: Touch,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: Spacing.three,
    borderRadius: Radius.small,
    borderWidth: 1,
  },
  pressed: PRESSED.soft,
  label: { fontFamily: Fonts.medium, fontSize: 14 },
});
