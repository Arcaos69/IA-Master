// Icône d'un fichier (dessinée, sans emoji) : une page au coin plié, avec des lignes de texte ; le PDF porte une barre
// de couleur, un fichier texte reste neutre.
import { attachmentKind } from '@ia-master/core';
import { StyleSheet, View } from 'react-native';

import { Accent } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

export function FileIcon({ name, type, size = 40 }: { name: string; type: string; size?: number }) {
  const theme = useTheme();
  const kind = attachmentKind(name, type);
  const tint = kind === 'pdf' ? Accent.danger : kind === 'image' ? Accent.success : Accent.muted;
  const w = Math.round(size * 0.62);
  const h = Math.round(size * 0.78);
  const fold = Math.round(w * 0.34);
  return (
    <View style={[styles.box, { width: size, height: size, backgroundColor: theme.backgroundSelected }]} aria-hidden>
      <View style={[styles.page, { width: w, height: h, borderColor: tint, backgroundColor: theme.backgroundElement }]}>
        {/* Coin plié. */}
        <View style={[styles.fold, { width: fold, height: fold, backgroundColor: theme.backgroundSelected, borderColor: tint }]} />
        <View style={styles.lines}>
          {kind === 'pdf' ? <View style={[styles.band, { backgroundColor: tint }]} /> : <View style={[styles.line, { backgroundColor: tint }]} />}
          <View style={[styles.line, { backgroundColor: tint, width: '70%' }]} />
          <View style={[styles.line, { backgroundColor: tint, width: '50%' }]} />
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  box: { borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  page: { borderWidth: 1.5, borderRadius: 3, overflow: 'hidden', justifyContent: 'flex-end', padding: 3 },
  fold: { position: 'absolute', top: -1, right: -1, borderLeftWidth: 1.5, borderBottomWidth: 1.5, borderBottomLeftRadius: 2 },
  lines: { gap: 2 },
  line: { height: 2, width: '100%', borderRadius: 1, opacity: 0.7 },
  band: { height: 5, width: '100%', borderRadius: 1 },
});
