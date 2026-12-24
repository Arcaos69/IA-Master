import { useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';

import { PRESSED, WEB_PRESS } from '@/constants/motion';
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
  /** Petite icône dessinée devant le libellé (pas de police d'icônes). */
  icon?: 'pause' | 'play';
};

/** Icône dessinée à la main : deux barres (pause) ou un triangle (reprise), de la couleur du libellé. */
export function GlyphIcon({ icon, color, size = 16 }: { icon: 'pause' | 'play'; color: string; size?: number }) {
  if (icon === 'pause') {
    const bar = { width: size / 4, height: size, borderRadius: 1, backgroundColor: color };
    return (
      <View aria-hidden style={{ width: size, height: size, flexDirection: 'row', justifyContent: 'space-between' }}>
        <View style={[bar, { marginLeft: size / 8 }]} />
        <View style={[bar, { marginRight: size / 8 }]} />
      </View>
    );
  }
  return (
    <View aria-hidden style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}>
      <View
        style={{
          marginLeft: size / 6,
          borderTopWidth: size / 2,
          borderBottomWidth: size / 2,
          borderLeftWidth: size * 0.8,
          borderTopColor: 'transparent',
          borderBottomColor: 'transparent',
          borderLeftColor: color,
        }}
      />
    </View>
  );
}

export function Button({ label, onPress, variant = 'primary', loading, disabled, icon, 'aria-label': ariaLabel }: Props) {
  const theme = useTheme();
  const primary = variant === 'primary';
  const danger = variant === 'danger';
  const labelColor = danger ? '#FFFFFF' : primary ? Accent.onPrimary : variant === 'outline' ? theme.text : theme.accentText;
  return (
    <Pressable
      {...WEB_PRESS}
      role="button"
      aria-busy={loading || undefined}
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
      {/* Pendant l'attente, le libellé reste en place (invisible) : le bouton garde sa largeur et son nom. */}
      <View style={[styles.content, loading && styles.hidden]}>
        {icon ? <GlyphIcon icon={icon} color={labelColor} /> : null}
        <Text style={[styles.label, { color: labelColor }]}>{label}</Text>
      </View>
      {loading ? <ActivityIndicator color={labelColor} style={StyleSheet.absoluteFill} /> : null}
    </Pressable>
  );
}

/** Bouton d'une action à réponse réelle : roue et second appui bloqué jusqu'à la fin, sans jamais annoncer un succès. */
export function AsyncButton({ onPress, loading, ...rest }: Omit<Props, 'onPress'> & { onPress: () => Promise<unknown> }) {
  const [busy, setBusy] = useState(false);
  return (
    <Button
      {...rest}
      loading={busy || loading}
      onPress={() => {
        setBusy(true);
        onPress().finally(() => setBusy(false));
      }}
    />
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
  content: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: Spacing.two, maxWidth: '100%' },
  primary: { backgroundColor: Accent.primary },
  danger: { backgroundColor: Accent.danger },
  pressed: PRESSED.button,
  hidden: { opacity: 0 },
  disabled: { opacity: 0.45 },
  label: { fontFamily: Fonts.display, fontSize: 16, letterSpacing: -0.2, textAlign: 'center' },
});
