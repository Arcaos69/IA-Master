// Photos en plein écran : fond sombre, fermeture par la croix, Échap, le bouton retour d'Android ou un appui sur le fond ;
// balayage (ou flèches) pour passer d'une photo à l'autre.
import { useEffect, useRef, useState, type ComponentRef, type ReactNode } from 'react';
import {
  ActivityIndicator,
  Image,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Radius, Spacing, Touch } from '@/constants/theme';
import { useAttachmentUrl } from '@/hooks/use-attachment-url';

const isWeb = Platform.OS === 'web';
const VEIL = 'rgba(8, 7, 5, 0.94)';
const CHROME = 'rgba(242, 236, 224, 0.14)';
const INK = '#F2ECE0';

export type ViewerPhoto = { path: string; name: string; preview?: string };

export function AttachmentViewer({ photos, index, onClose }: { photos: ViewerPhoto[]; index: number | null; onClose: () => void }) {
  return (
    <Modal visible={index !== null} transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      {index !== null ? <ViewerBody photos={photos} start={index} onClose={onClose} /> : null}
    </Modal>
  );
}

function ViewerBody({ photos, start, onClose }: { photos: ViewerPhoto[]; start: number; onClose: () => void }) {
  const { width, height } = useWindowDimensions();
  const scroller = useRef<ComponentRef<typeof ScrollView>>(null);
  const [current, setCurrent] = useState(Math.min(start, photos.length - 1));
  const currentRef = useRef(current);
  const many = photos.length > 1;

  function go(next: number) {
    const to = Math.max(0, Math.min(photos.length - 1, next));
    currentRef.current = to;
    setCurrent(to);
    scroller.current?.scrollTo({ x: to * width, animated: true });
  }

  // Ouverture sur la photo touchée (sans défilement visible) ; la largeur change à la rotation de l'écran.
  useEffect(() => {
    const timer = setTimeout(() => scroller.current?.scrollTo({ x: currentRef.current * width, animated: false }), 0);
    return () => clearTimeout(timer);
  }, [width]);

  // Clavier (web et ordinateur) : Échap ferme, les flèches changent de photo.
  useEffect(() => {
    if (!isWeb) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      else if (e.key === 'ArrowLeft') go(currentRef.current - 1);
      else if (e.key === 'ArrowRight') go(currentRef.current + 1);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onClose, width, photos.length]);

  function onEnd(e: NativeSyntheticEvent<NativeScrollEvent>) {
    const page = Math.round(e.nativeEvent.contentOffset.x / width);
    currentRef.current = page;
    setCurrent(page);
  }

  return (
    <View style={styles.root} role="dialog" aria-modal aria-label="Photo en plein écran">
      {/* Appui sur le fond : fermeture. */}
      <Pressable style={StyleSheet.absoluteFill} onPress={onClose} aria-label="Fermer la photo" role="button" />
      <ScrollView
        ref={scroller}
        horizontal
        pagingEnabled
        scrollEnabled={many}
        showsHorizontalScrollIndicator={false}
        onMomentumScrollEnd={onEnd}
        contentOffset={{ x: current * width, y: 0 }}
        style={styles.pager}>
        {photos.map((p, i) => (
          <Page key={p.path} photo={p} width={width} height={height} active={Math.abs(i - current) <= 1} onClose={onClose} />
        ))}
      </ScrollView>

      <View pointerEvents="box-none" style={styles.top}>
        {many ? (
          <View style={[styles.chip, { backgroundColor: CHROME }]} aria-label={`Photo ${current + 1} sur ${photos.length}`}>
            <ThemedText type="smallBold" style={{ color: INK }}>
              {current + 1} / {photos.length}
            </ThemedText>
          </View>
        ) : (
          <View />
        )}
        <RoundButton label="Fermer la photo" onPress={onClose}>
          <Cross />
        </RoundButton>
      </View>

      {many && current > 0 ? (
        <View pointerEvents="box-none" style={[styles.side, { left: Spacing.three }]}>
          <RoundButton label="Photo précédente" onPress={() => go(current - 1)}>
            <Chevron dir="left" />
          </RoundButton>
        </View>
      ) : null}
      {many && current < photos.length - 1 ? (
        <View pointerEvents="box-none" style={[styles.side, { right: Spacing.three }]}>
          <RoundButton label="Photo suivante" onPress={() => go(current + 1)}>
            <Chevron dir="right" />
          </RoundButton>
        </View>
      ) : null}
    </View>
  );
}

function Page({
  photo,
  width,
  height,
  active,
  onClose,
}: {
  photo: ViewerPhoto;
  width: number;
  height: number;
  active: boolean;
  onClose: () => void;
}) {
  const url = useAttachmentUrl(photo.path, photo.preview, active);
  const [failed, setFailed] = useState(false);
  return (
    // Un appui à côté de la photo ferme ; la photo elle-même ne ferme pas (on peut la regarder).
    <Pressable onPress={onClose} accessible={false} focusable={false} style={{ width, height, alignItems: 'center', justifyContent: 'center' }}>
      {url && !failed ? (
        <Pressable accessible={false} focusable={false} onPress={() => {}} style={styles.photoBox}>
          <Image
            source={{ uri: url }}
            resizeMode="contain"
            accessibilityLabel={photo.name}
            onError={() => setFailed(true)}
            style={{ width: Math.min(width, 1600), height: height - Spacing.six }}
          />
        </Pressable>
      ) : failed ? (
        <ThemedText style={{ color: INK }}>Impossible d’afficher cette photo.</ThemedText>
      ) : (
        <ActivityIndicator color={INK} />
      )}
    </Pressable>
  );
}

function RoundButton({ label, onPress, children }: { label: string; onPress: () => void; children: ReactNode }) {
  return (
    <Pressable
      role="button"
      aria-label={label}
      onPress={onPress}
      style={({ pressed }) => [styles.round, { backgroundColor: CHROME }, pressed && { opacity: 0.6 }]}>
      {children}
    </Pressable>
  );
}

function Cross() {
  return (
    <View style={styles.glyph}>
      <View style={[styles.bar, { transform: [{ rotate: '45deg' }] }]} />
      <View style={[styles.bar, { transform: [{ rotate: '-45deg' }] }]} />
    </View>
  );
}

function Chevron({ dir }: { dir: 'left' | 'right' }) {
  return <View style={[styles.chevron, dir === 'left' ? { transform: [{ rotate: '-135deg' }], marginLeft: 4 } : { transform: [{ rotate: '45deg' }], marginRight: 4 }]} />;
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: VEIL },
  pager: { flex: 1 },
  photoBox: { alignItems: 'center', justifyContent: 'center' },
  top: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: Spacing.three,
    paddingTop: Spacing.three + (Platform.OS === 'android' ? 24 : 0),
  },
  chip: { paddingHorizontal: Spacing.three, height: 32, borderRadius: Radius.large * 2, alignItems: 'center', justifyContent: 'center' },
  side: { position: 'absolute', top: 0, bottom: 0, justifyContent: 'center' },
  round: { width: Touch, height: Touch, borderRadius: Touch / 2, alignItems: 'center', justifyContent: 'center' },
  glyph: { width: 18, height: 18, alignItems: 'center', justifyContent: 'center' },
  bar: { position: 'absolute', width: 20, height: 2, borderRadius: 1, backgroundColor: INK },
  chevron: { width: 12, height: 12, borderTopWidth: 2, borderRightWidth: 2, borderColor: INK },
});
