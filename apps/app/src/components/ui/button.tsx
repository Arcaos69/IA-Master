import { ActivityIndicator, Pressable, StyleSheet, Text } from 'react-native';

import { Accent, Fonts, Radius, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

type Props = {
  label: string;
  onPress: () => void;
  /** primary : action principale (vermillon). secondary : action discrète. outline : bouton encadré. */
  variant?: 'primary' | 'secondary' | 'outline' | 'danger';
  loading?: boolean;
  disabled?: boolean;
  /** Nom lu par les lecteurs d'écran quand le libellé est une icône. */
  'aria-label'?: string;
};

export function Button({ label, onPress, variant = 'primary', loading, disabled, 'aria-label': ariaLabel }: Props) {
  const theme = useTheme();
  const primary = variant === 'primary';
  const danger = variant === 'danger';
  const labelColor = danger ? '#FFFFFF' : primary ? Accent.onPrimary : variant === 'outline' ? theme.text : theme.accentText;
  return (
    <Pressable
      role="button"
      aria-label={ariaLabel}
      onPress={onPress}
      disabled={disabled || loading}
      style={({ pressed }) => [
        styles.base,
        primary && styles.primary,
        danger && styles.danger,
        variant === 'outline' && { borderWidth: 1, borderColor: theme.border },
        pressed && styles.pressed,
        disabled && styles.disabled,
      ]}>
      {loading ? (
        <ActivityIndicator color={labelColor} />
      ) : (
        <Text style={[styles.label, { color: labelColor }]}>{label}</Text>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  base: {
    minHeight: 44,
    // Libellé long sur un petit écran : le bouton ne dépasse pas, le texte passe à la ligne.
    maxWidth: '100%',
    paddingVertical: Spacing.one,
    paddingHorizontal: Spacing.four,
    borderRadius: Radius.medium,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primary: { backgroundColor: Accent.primary },
  danger: { backgroundColor: Accent.danger },
  pressed: { opacity: 0.75, transform: [{ scale: 0.98 }] },
  disabled: { opacity: 0.45 },
  label: { fontFamily: Fonts.display, fontSize: 16, letterSpacing: -0.2, textAlign: 'center' },
});
