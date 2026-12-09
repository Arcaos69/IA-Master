import { Pressable, StyleSheet, Text } from 'react-native';

import { Accent, Fonts, Radius, Spacing } from '@/constants/theme';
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
      role="button"
      aria-selected={selected}
      aria-label={ariaLabel}
      onPress={onPress}
      disabled={!onPress}
      style={({ pressed }) => [
        styles.chip,
        selected
          ? { backgroundColor: Accent.primary, borderColor: Accent.primary }
          : { backgroundColor: theme.backgroundElement, borderColor: theme.border },
        pressed && styles.pressed,
      ]}>
      <Text style={[styles.label, { color: selected ? Accent.onPrimary : theme.text }]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  chip: {
    minHeight: 32,
    paddingHorizontal: Spacing.three - Spacing.one,
    borderRadius: Radius.small,
    borderWidth: 1,
    justifyContent: 'center',
  },
  pressed: { opacity: 0.7 },
  label: { fontFamily: Fonts.medium, fontSize: 14 },
});
