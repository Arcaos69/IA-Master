import { Pressable, StyleSheet, Text } from 'react-native';

import { Accent, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

type Props = {
  label: string;
  selected?: boolean;
  onPress?: () => void;
  'aria-label'?: string;
};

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
        { backgroundColor: selected ? Accent.primary : theme.backgroundSelected },
        pressed && styles.pressed,
      ]}>
      <Text style={[styles.label, { color: selected ? Accent.onPrimary : theme.text }]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  chip: {
    minHeight: 32,
    paddingHorizontal: Spacing.three,
    borderRadius: 16,
    justifyContent: 'center',
  },
  pressed: { opacity: 0.7 },
  label: { fontSize: 14, fontWeight: 500 },
});
