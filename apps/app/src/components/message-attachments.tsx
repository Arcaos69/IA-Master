// Pièces jointes d'un message, posées AU-DESSUS de la bulle de texte (même colonne : à droite pour Antoine, à gauche pour
// l'IA). Photos : grande vignette arrondie (ou grille de 2 colonnes, 4 au plus puis « +n »), plein écran au toucher.
// Autres fichiers : carte compacte avec icône, nom, « PDF · 1,2 Mo ».
import {
  attachmentKind,
  fileDescription,
  maxPhotoWidth,
  photoGrid,
  photoSize,
  shortenFileName,
  type Attachment,
} from '@ia-master/core';
import * as WebBrowser from 'expo-web-browser';
import { memo, useMemo, useState, type ReactNode } from 'react';
import { Image, Linking, Platform, Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';
import Animated, { useAnimatedStyle, useReducedMotion, withTiming } from 'react-native-reanimated';

import { AttachmentViewer, type ViewerPhoto } from '@/components/attachment-viewer';
import { FileIcon } from '@/components/file-icon';
import { ThemedText } from '@/components/themed-text';
import { Radius, Spacing } from '@/constants/theme';
import { cachedAttachmentUrl, useAttachmentUrl, useImageSize } from '@/hooks/use-attachment-url';
import { useTheme } from '@/hooks/use-theme';

const isWeb = Platform.OS === 'web';
const PHOTO_RADIUS = 14;
const GAP = Spacing.one;

function openUrl(url: string) {
  if (isWeb) Linking.openURL(url);
  else WebBrowser.openBrowserAsync(url);
}

export const MessageAttachments = memo(function MessageAttachments({
  attachments,
  mine,
  previews,
}: {
  attachments: Attachment[];
  mine: boolean;
  /** Aperçus locaux (photos qui viennent d'être envoyées), par chemin. */
  previews?: Record<string, string>;
}) {
  const { width: screen } = useWindowDimensions();
  const maxWidth = maxPhotoWidth(screen);
  const [open, setOpen] = useState<number | null>(null);
  const photos = useMemo(() => attachments.filter((a) => attachmentKind(a.name, a.type) === 'image'), [attachments]);
  const files = useMemo(() => attachments.filter((a) => attachmentKind(a.name, a.type) !== 'image'), [attachments]);
  const viewerPhotos = useMemo<ViewerPhoto[]>(
    () => photos.map((p) => ({ path: p.path, name: p.name, preview: previews?.[p.path] })),
    [photos, previews],
  );
  if (photos.length === 0 && files.length === 0) return null;
  const grid = photoGrid(photos.length);

  return (
    <View style={[styles.column, mine ? styles.end : styles.start]}>
      {photos.length > 0 ? (
        <View style={{ width: grid.columns === 1 ? undefined : maxWidth, maxWidth: '100%' }}>
          {grid.columns === 1 ? (
            <SinglePhoto photo={photos[0]} preview={previews?.[photos[0].path]} maxWidth={maxWidth} onPress={() => setOpen(0)} />
          ) : (
            <PhotoGrid photos={photos} previews={previews} width={maxWidth} grid={grid} onOpen={setOpen} />
          )}
        </View>
      ) : null}
      {files.map((f) => (
        <FileCard key={f.path} attachment={f} />
      ))}
      <AttachmentViewer photos={viewerPhotos} index={open} onClose={() => setOpen(null)} />
    </View>
  );
});

function SinglePhoto({
  photo,
  preview,
  maxWidth,
  onPress,
}: {
  photo: Attachment;
  preview?: string;
  maxWidth: number;
  onPress: () => void;
}) {
  const url = useAttachmentUrl(photo.path, preview);
  const dims = useImageSize(url, photo.path);
  const size = photoSize(dims?.width, dims?.height, maxWidth);
  return <Photo uri={url} name={photo.name} width={size.width} height={size.height} label={`Ouvrir la photo ${photo.name}`} onPress={onPress} />;
}

function PhotoGrid({
  photos,
  previews,
  width,
  grid,
  onOpen,
}: {
  photos: Attachment[];
  previews?: Record<string, string>;
  width: number;
  grid: ReturnType<typeof photoGrid>;
  onOpen: (index: number) => void;
}) {
  const tile = Math.floor((width - GAP) / 2);
  return (
    <View style={[styles.grid, { width }]}>
      {photos.slice(0, grid.shown).map((p, i) => {
        const wide = grid.lastSpansRow && i === grid.shown - 1;
        const more = grid.extra > 0 && i === grid.shown - 1;
        return (
          <GridPhoto
            key={p.path}
            photo={p}
            preview={previews?.[p.path]}
            width={wide ? width : tile}
            height={wide ? Math.round(tile * 0.75) : tile}
            extra={more ? grid.extra : 0}
            label={more ? `Ouvrir les photos, ${grid.extra} de plus` : `Ouvrir la photo ${i + 1} sur ${photos.length}`}
            onPress={() => onOpen(i)}
          />
        );
      })}
    </View>
  );
}

function GridPhoto({
  photo,
  preview,
  width,
  height,
  extra,
  label,
  onPress,
}: {
  photo: Attachment;
  preview?: string;
  width: number;
  height: number;
  extra: number;
  label: string;
  onPress: () => void;
}) {
  const url = useAttachmentUrl(photo.path, preview);
  return (
    <Photo uri={url} name={photo.name} width={width} height={height} label={label} onPress={onPress}>
      {extra > 0 ? (
        <View style={styles.more}>
          <ThemedText type="subtitle" style={styles.moreText}>
            +{extra}
          </ThemedText>
        </View>
      ) : null}
    </Photo>
  );
}

/** Vignette arrondie : fond neutre pendant le chargement, puis fondu de la photo. */
function Photo({
  uri,
  name,
  width,
  height,
  label,
  onPress,
  children,
}: {
  uri: string | null;
  name: string;
  width: number;
  height: number;
  label: string;
  onPress: () => void;
  children?: ReactNode;
}) {
  const theme = useTheme();
  const reduced = useReducedMotion();
  const [loaded, setLoaded] = useState(false);
  const fade = useAnimatedStyle(() => ({ opacity: withTiming(loaded ? 1 : 0, { duration: reduced ? 0 : 200 }) }), [loaded, reduced]);
  return (
    <Pressable
      role="button"
      aria-label={label}
      onPress={onPress}
      style={({ pressed }) => [
        styles.photo,
        { width, height, backgroundColor: theme.backgroundSelected },
        pressed && { opacity: 0.85 },
      ]}>
      {uri ? (
        <Animated.View style={[StyleSheet.absoluteFill, fade]}>
          <Image
            source={{ uri }}
            style={StyleSheet.absoluteFill}
            resizeMode="cover"
            accessibilityLabel={name}
            onLoad={() => setLoaded(true)}
          />
        </Animated.View>
      ) : null}
      {children}
    </Pressable>
  );
}

/** Carte compacte d'un fichier (PDF, texte…) : un appui l'ouvre ou le télécharge, comme avant. */
function FileCard({ attachment }: { attachment: Attachment }) {
  const theme = useTheme();
  const description = fileDescription(attachment.name, attachment.type, attachment.size);
  const open = () =>
    cachedAttachmentUrl(attachment.path)
      .then(openUrl)
      .catch(() => {});
  return (
    <Pressable
      role="link"
      aria-label={`Ouvrir ${attachment.name} (${description})`}
      onPress={open}
      style={({ pressed }) => [
        styles.card,
        { backgroundColor: theme.backgroundElement, borderColor: theme.border },
        pressed && { opacity: 0.8 },
      ]}>
      <FileIcon name={attachment.name} type={attachment.type} />
      <View style={styles.cardText}>
        <ThemedText type="smallBold" numberOfLines={1}>
          {shortenFileName(attachment.name, 34)}
        </ThemedText>
        <ThemedText type="label" themeColor="textSecondary" numberOfLines={1}>
          {description}
        </ThemedText>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  column: { gap: Spacing.one + Spacing.half, maxWidth: '100%' },
  end: { alignItems: 'flex-end' },
  start: { alignItems: 'flex-start' },
  photo: { borderRadius: PHOTO_RADIUS, overflow: 'hidden' },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: GAP },
  more: { ...StyleSheet.absoluteFill, backgroundColor: 'rgba(16, 14, 10, 0.55)', alignItems: 'center', justifyContent: 'center' },
  moreText: { color: '#F2ECE0' },
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two + Spacing.one,
    width: 260,
    maxWidth: '100%',
    padding: Spacing.two,
    paddingRight: Spacing.three,
    borderWidth: 1,
    borderRadius: Radius.large + 4,
  },
  cardText: { flex: 1, minWidth: 0 },
});
