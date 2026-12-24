import { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { PRESSED, WEB_PRESS } from '@/constants/motion';
import { Accent, Spacing } from '@/constants/theme';

/**
 * Suppression en deux appuis, sans boîte de dialogue : « Supprimer » puis « Confirmer ? ».
 * Revient à l'état normal au bout de 4 secondes si on ne confirme pas.
 */
export function ConfirmDelete({
  onConfirm,
  label = 'Supprimer',
  'aria-label': ariaLabel,
}: {
  onConfirm: () => Promise<void>;
  label?: string;
  'aria-label'?: string;
}) {
  const [armed, setArmed] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!armed) return;
    const t = setTimeout(() => setArmed(false), 4000);
    return () => clearTimeout(t);
  }, [armed]);

  async function press() {
    if (!armed) return setArmed(true);
    setBusy(true);
    try {
      await onConfirm();
    } finally {
      setBusy(false);
      setArmed(false);
    }
  }

  return (
    <Pressable
      {...WEB_PRESS}
      onPress={press}
      disabled={busy}
      role="button"
      aria-label={armed ? `Confirmer : ${ariaLabel ?? label}` : (ariaLabel ?? label)}
      hitSlop={8}
      style={({ pressed }) => [styles.button, pressed && styles.pressed]}>
      {busy ? (
        <ActivityIndicator size="small" color={Accent.danger} />
      ) : (
        <ThemedText type="label" style={{ color: armed ? Accent.danger : undefined }} themeColor="textSecondary">
          {armed ? 'Confirmer ?' : label}
        </ThemedText>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: { paddingVertical: Spacing.two, paddingHorizontal: Spacing.two, minHeight: 44, minWidth: 44, justifyContent: 'center' },
  pressed: PRESSED.soft,
});
