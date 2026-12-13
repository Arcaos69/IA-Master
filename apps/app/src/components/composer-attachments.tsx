// Pièces jointes en préparation dans la zone de texte : vignettes carrées arrondies (56 px) pour les photos, mini-cartes
// pour les autres fichiers, sur une seule ligne qui défile. Pendant le téléversement : voile sombre et indicateur (sans
// pourcentage : le stockage ne donne pas de vraie progression). Croix en coin avec une zone de 44 px.
import { attachmentKind, fileDescription, shortenFileName, type Attachment } from '@ia-master/core';
import { ActivityIndicator, Image, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import Animated, { FadeIn, ReduceMotion } from 'react-native-reanimated';

import { FileIcon } from '@/components/file-icon';
import { ThemedText } from '@/components/themed-text';
import { Radius, Spacing, Touch } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

const THUMB = 56;
const CROSS_FADE = FadeIn.duration(160).reduceMotion(ReduceMotion.System);

export type PreparingFile = { id: string; name: string; type: string; size: number; preview?: string };

export function ComposerAttachments({
  files,
  pending,
  previews,
  onRemove,
}: {
  files: Attachment[];
  pending: PreparingFile[];
  previews: Record<string, string>;
  onRemove: (path: string) => void;
}) {
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.row} keyboardShouldPersistTaps="handled">
      {files.map((f) => (
        <Item key={f.path} name={f.name} type={f.type} size={f.size} preview={previews[f.path]} onRemove={() => onRemove(f.path)} />
      ))}
      {pending.map((f) => (
        <Item key={f.id} name={f.name} type={f.type} size={f.size} preview={f.preview} uploading />
      ))}
    </ScrollView>
  );
}

function Item({
  name,
  type,
  size,
  preview,
  uploading,
  onRemove,
}: {
  name: string;
  type: string;
  size: number;
  preview?: string;
  uploading?: boolean;
  onRemove?: () => void;
}) {
  const theme = useTheme();
  const isImage = attachmentKind(name, type) === 'image';
  return (
    <View style={styles.item}>
      {isImage ? (
        <View style={[styles.thumb, { backgroundColor: theme.backgroundSelected }]} aria-label={uploading ? `${name}, envoi en cours` : name}>
          {preview ? <Image source={{ uri: preview }} style={StyleSheet.absoluteFill} resizeMode="cover" accessibilityLabel={name} /> : null}
          {uploading ? <Veil /> : null}
        </View>
      ) : (
        <View
          style={[styles.mini, { backgroundColor: theme.background, borderColor: theme.border }]}
          aria-label={uploading ? `${name}, envoi en cours` : name}>
          <FileIcon name={name} type={type} size={40} />
          <View style={styles.miniText}>
            <ThemedText type="smallBold" numberOfLines={1}>
              {shortenFileName(name, 22)}
            </ThemedText>
            <ThemedText type="label" themeColor="textSecondary" numberOfLines={1}>
              {uploading ? 'Envoi…' : fileDescription(name, type, size)}
            </ThemedText>
          </View>
          {uploading ? <Veil /> : null}
        </View>
      )}
      {onRemove ? (
        <Animated.View entering={CROSS_FADE} style={styles.crossHost} pointerEvents="box-none">
          <Pressable role="button" aria-label={`Retirer ${name}`} onPress={onRemove} style={styles.crossHit}>
            <View style={[styles.cross, { backgroundColor: theme.text }]}>
              <View style={[styles.bar, { backgroundColor: theme.background, transform: [{ rotate: '45deg' }] }]} />
              <View style={[styles.bar, { backgroundColor: theme.background, transform: [{ rotate: '-45deg' }] }]} />
            </View>
          </Pressable>
        </Animated.View>
      ) : null}
    </View>
  );
}

/** Voile sombre et indicateur : indéterminé, il n'y a pas de vraie progression à afficher. */
function Veil() {
  return (
    <View style={styles.veil} pointerEvents="none">
      <ActivityIndicator size="small" color="#F2ECE0" />
    </View>
  );
}

const styles = StyleSheet.create({
  // Marge en haut et à droite : la croix déborde du coin sans être rognée par la liste.
  row: { gap: Spacing.two + Spacing.one, paddingTop: Spacing.three, paddingRight: Spacing.three, paddingBottom: Spacing.half },
  item: { position: 'relative' },
  thumb: { width: THUMB, height: THUMB, borderRadius: Radius.large + 2, overflow: 'hidden' },
  mini: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    height: THUMB,
    width: 190,
    paddingLeft: Spacing.one + Spacing.half,
    paddingRight: Spacing.three,
    borderWidth: 1,
    borderRadius: Radius.large + 2,
    overflow: 'hidden',
  },
  miniText: { flex: 1, minWidth: 0 },
  veil: {
    ...StyleSheet.absoluteFill,
    backgroundColor: 'rgba(16, 14, 10, 0.55)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  // Coin haut droit : zone de 44 px centrée sur le coin, pastille visible de 20 px.
  crossHost: { position: 'absolute', top: -Touch / 2 + 6, right: -Touch / 2 + 6, width: Touch, height: Touch },
  crossHit: { width: Touch, height: Touch, alignItems: 'center', justifyContent: 'center' },
  cross: { width: 20, height: 20, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  bar: { position: 'absolute', width: 10, height: 1.5, borderRadius: 1 },
});
