import * as Clipboard from 'expo-clipboard';
import { useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, View, type StyleProp, type TextStyle, type ViewStyle } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Radius, Spacing, Tap } from '@/constants/theme';

type Props = {
  /** Texte à mettre dans le presse-papiers. */
  text: string;
  /** Libellé pour les lecteurs d'écran (ex. « Copier le message »). */
  label: string;
  style?: StyleProp<ViewStyle>;
  textStyle?: StyleProp<TextStyle>;
};

/** Bouton « Copier » : copie le texte, puis affiche « Copié ✓ » pendant 2 secondes. */
export function CopyButton({ text, label, style, textStyle }: Props) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => (timer.current ? clearTimeout(timer.current) : undefined), []);

  async function copy() {
    try {
      await Clipboard.setStringAsync(text);
    } catch {
      return;
    }
    setCopied(true);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), 2000);
  }

  return (
    <Pressable
      role="button"
      aria-label={copied ? 'Copié' : label}
      onPress={copy}
      style={({ pressed }) => [styles.touch, pressed && styles.pressed]}>
      <View style={[styles.button, style]}>
        <ThemedText type="label" style={textStyle}>
          {copied ? 'Copié ✓' : 'Copier'}
        </ThemedText>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  touch: { ...Tap, marginVertical: -Spacing.one },
  button: {minHeight: 32, paddingHorizontal: Spacing.three, borderRadius: Radius.small, justifyContent: 'center' },
  pressed: { opacity: 0.7 },
});
