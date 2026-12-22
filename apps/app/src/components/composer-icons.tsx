// Icônes de la zone de saisie, dessinées sans police d'icônes : traits fins de même épaisseur (2 px),
// comme le micro (dictation-parts) et l'onde (voice-parts).
import { StyleSheet, View } from 'react-native';

export function PlusIcon({ color }: { color: string }) {
  return (
    <View style={styles.host} aria-hidden>
      <View style={[styles.horizontal, { backgroundColor: color }]} />
      <View style={[styles.vertical, { backgroundColor: color }]} />
    </View>
  );
}

export function CrossIcon({ color }: { color: string }) {
  return (
    <View style={[styles.host, styles.turned]} aria-hidden>
      <View style={[styles.horizontal, { backgroundColor: color }]} />
      <View style={[styles.vertical, { backgroundColor: color }]} />
    </View>
  );
}

export function ArrowUpIcon({ color }: { color: string }) {
  return (
    <View style={styles.host} aria-hidden>
      <View style={[styles.shaft, { backgroundColor: color }]} />
      <View style={[styles.head, { borderColor: color }]} />
    </View>
  );
}

export function CheckIcon({ color }: { color: string }) {
  return (
    <View style={styles.host} aria-hidden>
      <View style={[styles.check, { borderColor: color }]} />
    </View>
  );
}

const styles = StyleSheet.create({
  host: { width: 20, height: 20, alignItems: 'center', justifyContent: 'center' },
  turned: { transform: [{ rotate: '45deg' }] },
  horizontal: { position: 'absolute', width: 16, height: 2, borderRadius: 1 },
  vertical: { position: 'absolute', width: 2, height: 16, borderRadius: 1 },
  shaft: { position: 'absolute', top: 3, width: 2, height: 15, borderRadius: 1 },
  head: { position: 'absolute', top: 4, width: 10, height: 10, borderTopWidth: 2, borderLeftWidth: 2, transform: [{ rotate: '45deg' }] },
  check: { width: 15, height: 8, marginTop: -3, borderLeftWidth: 2, borderBottomWidth: 2, transform: [{ rotate: '-45deg' }] },
});
