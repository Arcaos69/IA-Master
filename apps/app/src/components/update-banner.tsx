import type { AndroidRelease } from '@ia-master/core';
import { useEffect, useState } from 'react';
import { Linking, Platform, Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ThemedText } from '@/components/themed-text';
import { Accent, Spacing, Tap } from '@/constants/theme';
import { findAndroidUpdate } from '@/lib/android-update';
import { ANDROID_APP_URL } from '@/lib/bureau';

/** Bandeau discret, application Android seulement : une version plus récente existe. Ne montre rien sinon. */
export function UpdateBanner() {
  const [update, setUpdate] = useState<AndroidRelease | null>(null);
  const [hidden, setHidden] = useState(false);
  const insets = useSafeAreaInsets();

  useEffect(() => {
    if (Platform.OS !== 'android') return;
    const stop = new AbortController();
    findAndroidUpdate(stop.signal).then((found) => {
      if (!stop.signal.aborted) setUpdate(found);
    });
    return () => stop.abort();
  }, []);

  if (!update || hidden) return null;

  return (
    <View style={[styles.bar, { paddingTop: insets.top + Spacing.one }]}>
      <ThemedText type="small" style={styles.text}>
        Une nouvelle version d’IA Master est prête.
      </ThemedText>
      <Pressable
        role="button"
        aria-label="Mettre à jour IA Master"
        style={[Tap, styles.action]}
        // Le navigateur du téléphone télécharge l'APK ; on l'ouvre ensuite depuis les téléchargements.
        onPress={() => Linking.openURL(ANDROID_APP_URL).catch(() => {})}>
        <ThemedText type="smallBold" style={styles.text}>
          Mettre à jour
        </ThemedText>
      </Pressable>
      <Pressable role="button" aria-label="Plus tard" style={[Tap, styles.action]} onPress={() => setHidden(true)}>
        <ThemedText type="small" style={styles.text}>
          Plus tard
        </ThemedText>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    columnGap: Spacing.two,
    paddingHorizontal: Spacing.three,
    paddingBottom: Spacing.one,
    backgroundColor: Accent.primary,
  },
  text: { color: Accent.onPrimary },
  action: { paddingHorizontal: Spacing.one },
});
