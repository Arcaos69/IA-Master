import { Pressable, StyleSheet, Text, View } from 'react-native';

import { PRESSED, WEB_PRESS } from '@/constants/motion';
import { Accent, Fonts, Radius, Spacing, Tap } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

type Props = {
  label: string;
  selected?: boolean;
  onPress?: () => void;
  'aria-label'?: string;
};

/** Étiquette façon ruban adhésif : sélectionnée, elle passe au vermillon. */
export function Chip({ label, selected, onPress, 'aria-label': ariaLabel }: Props) {
  const theme = useTheme();
  return (
    <Pressable
      {...WEB_PRESS}
      role="button"
      aria-selected={selected}
      aria-label={ariaLabel}
      onPress={onPress}
      disabled={!onPress}
      style={({ pressed }) => [styles.touch, pressed && styles.pressed]}>
      <View
        style={[
          styles.chip,
          selected
            ? { backgroundColor: Accent.primary, borderColor: Accent.primary }
            : { backgroundColor: theme.backgroundElement, borderColor: theme.border },
        ]}>
        <Text numberOfLines={1} style={[styles.label, { color: selected ? Accent.onPrimary : theme.text }]}>
          {label}
        </Text>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  // Zone touchable de 44 px autour d'une étiquette de 32 px.
  touch: { ...Tap, maxWidth: '100%', marginVertical: -Spacing.one },
  chip: {
    alignItems: 'center',
    minHeight: 32,
    paddingHorizontal: Spacing.three - Spacing.one,
    borderRadius: Radius.small,
    borderWidth: 1,
    justifyContent: 'center',
  },
  pressed: PRESSED.soft,
  label: { fontFamily: Fonts.medium, fontSize: 14 },
});
