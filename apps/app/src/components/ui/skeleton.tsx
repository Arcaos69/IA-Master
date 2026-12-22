import { StyleSheet, View } from 'react-native';

import { ThemedView } from '@/components/themed-view';
import { Radius, Spacing } from '@/constants/theme';

/** Emplacements à la taille des cartes attendues, le temps de la première lecture : la page ne saute pas à l'arrivée. */
export function Skeleton({ count = 1, height }: { count?: number; height: number }) {
  return (
    <View style={styles.list} accessible accessibilityRole="progressbar" accessibilityLabel="Chargement…">
      {Array.from({ length: count }, (_, i) => (
        <ThemedView key={i} type="backgroundElement" style={[styles.block, { height }]} />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  list: { alignSelf: 'stretch', gap: Spacing.two },
  block: { borderRadius: Radius.large, opacity: 0.7 },
});
