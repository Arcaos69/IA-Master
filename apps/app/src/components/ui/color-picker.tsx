import { Pressable, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { PRESSED, WEB_PRESS } from '@/constants/motion';
import { ProjectColors, Radius, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

/** Choix de la teinte d'un projet parmi les 8 couleurs de l'app. */
export function ColorPicker({ value, onChange }: { value: string; onChange: (id: string) => void }) {
  const theme = useTheme();
  return (
    <View style={styles.wrapper}>
      <ThemedText type="label" themeColor="textSecondary">
        Couleur
      </ThemedText>
      <View role="radiogroup" style={styles.row}>
        {ProjectColors.map((c) => {
          const selected = c.id === value;
          return (
            <Pressable
              {...WEB_PRESS}
              key={c.id}
              role="radio"
              aria-checked={selected}
              aria-label={c.label}
              onPress={() => onChange(c.id)}
              hitSlop={4}
              style={({ pressed }) => [
                styles.swatchOuter,
                { borderColor: selected ? theme.text : 'transparent' },
                pressed && PRESSED.soft,
              ]}>
              <View style={[styles.swatch, { backgroundColor: c.value }]} />
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrapper: { gap: Spacing.one },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.one },
  swatchOuter: { padding: 3, borderWidth: 2, borderRadius: Radius.medium },
  // 34 + marge et bordure = 44 px à toucher.
  swatch: { width: 34, height: 34, borderRadius: Radius.small },
});
