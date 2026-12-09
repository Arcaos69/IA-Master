import { ActivityIndicator, Pressable, StyleSheet, Text } from 'react-native';

import { Accent, Spacing } from '@/constants/theme';

type Props = {
  label: string;
  onPress: () => void;
  variant?: 'primary' | 'secondary';
  loading?: boolean;
  disabled?: boolean;
  /** Nom lu par les lecteurs d'écran quand le libellé est une icône. */
  'aria-label'?: string;
};

export function Button({ label, onPress, variant = 'primary', loading, disabled, 'aria-label': ariaLabel }: Props) {
  const primary = variant === 'primary';
  return (
    <Pressable
      role="button"
      aria-label={ariaLabel}
      onPress={onPress}
      disabled={disabled || loading}
      style={({ pressed }) => [
        styles.base,
        primary ? styles.primary : styles.secondary,
        (pressed || disabled) && styles.dimmed,
      ]}>
      {loading ? (
        <ActivityIndicator color={primary ? Accent.onPrimary : Accent.primary} />
      ) : (
        <Text style={[styles.label, primary ? styles.primaryLabel : styles.secondaryLabel]}>
          {label}
        </Text>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  base: {
    minHeight: 44,
    paddingHorizontal: Spacing.four,
    borderRadius: Spacing.three,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primary: { backgroundColor: Accent.primary },
  secondary: { backgroundColor: 'transparent' },
  dimmed: { opacity: 0.6 },
  label: { fontSize: 16, fontWeight: 600 },
  primaryLabel: { color: Accent.onPrimary },
  secondaryLabel: { color: Accent.primary },
});
