import { ActivityIndicator, StyleSheet } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Touchable } from '@/components/ui/touchable';
import { Accent, Tap } from '@/constants/theme';

/** Retrait discret en bout de ligne : retour à l'appui, puis roue jusqu'à la réponse. */
export function RemoveButton({ label, busy, ...rest }: { label: string; busy: boolean; disabled: boolean; onPress: () => void; 'aria-label': string }) {
  return (
    <Touchable role="button" aria-busy={busy || undefined} style={styles.remove} {...rest}>
      {busy ? (
        <ActivityIndicator color={Accent.danger} />
      ) : (
        <ThemedText type="small" style={styles.danger}>
          {label}
        </ThemedText>
      )}
    </Touchable>
  );
}

const styles = StyleSheet.create({
  remove: { ...Tap, alignItems: 'flex-end' },
  danger: { color: Accent.danger },
});
