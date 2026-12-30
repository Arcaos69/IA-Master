// Écran d'erreur d'une page (« ErrorBoundary » d'Expo Router) : un bug d'affichage ne ferme plus l'application.
// Volontairement autonome (ni thème de l'app, ni mini-agents, ni animations) pour ne pas tomber avec eux.
import * as Clipboard from 'expo-clipboard';
import type { ErrorBoundaryProps } from 'expo-router';
import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Accent, Colors, Radius, Spacing, Tap } from '@/constants/theme';

/** Longueur maximale du détail technique. */
const DETAIL_MAX = 400;

export function ErrorScreen({ error, retry }: ErrorBoundaryProps) {
  const [copied, setCopied] = useState(false);
  const detail = `${error.name} : ${error.message}`.slice(0, DETAIL_MAX);

  async function copy() {
    try {
      await Clipboard.setStringAsync(detail);
      setCopied(true);
    } catch {
      // Presse-papiers refusé : le détail reste sélectionnable à la main.
    }
  }

  return (
    <SafeAreaView style={styles.screen}>
      <ScrollView contentContainerStyle={styles.content}>
        <Text role="heading" style={styles.title}>
          Cette page a rencontré un problème
        </Text>
        <Text style={styles.text}>
          Touchez « Réessayer ». Si le problème revient, copiez le détail technique et transmettez-le.
        </Text>
        <View style={styles.box}>
          <Text selectable style={styles.detail}>
            {detail}
          </Text>
        </View>
        <Pressable role="button" onPress={retry} style={({ pressed }) => [styles.button, styles.primary, pressed && styles.pressed]}>
          <Text style={styles.primaryText}>Réessayer</Text>
        </Pressable>
        <Pressable role="button" onPress={copy} style={({ pressed }) => [styles.button, pressed && styles.pressed]}>
          <Text style={styles.text}>{copied ? 'Copié ✓' : 'Copier le détail'}</Text>
        </Pressable>
      </ScrollView>
    </SafeAreaView>
  );
}

// Couleurs fixes (thème sombre) : lisibles quel que soit le réglage, sans rien lire du contexte.
const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: Colors.dark.background },
  content: { flexGrow: 1, justifyContent: 'center', alignSelf: 'center', width: '100%', maxWidth: 560, padding: Spacing.four, gap: Spacing.three },
  title: { color: Colors.dark.text, fontSize: 22, fontWeight: 'bold' },
  text: { color: Colors.dark.text, fontSize: 16 },
  box: { borderWidth: 1, borderColor: Colors.dark.border, borderRadius: Radius.small, padding: Spacing.three },
  detail: { color: Colors.dark.text, fontSize: 13 },
  button: { ...Tap, minHeight: 48, alignItems: 'center', justifyContent: 'center', borderRadius: Radius.small },
  primary: { backgroundColor: Accent.primary },
  primaryText: { color: Colors.dark.background, fontSize: 16, fontWeight: 'bold' },
  pressed: { opacity: 0.7 },
});
