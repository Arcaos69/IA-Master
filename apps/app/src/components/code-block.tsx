import { PROMPT_FENCE } from '@ia-master/core';
import * as Clipboard from 'expo-clipboard';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Accent, Radius, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

/** Bloc de code d'une réponse d'IA, avec un bouton Copier ; les prompts pour Claude Code ressortent en vermillon. */
export function CodeBlock({ lang, code }: { lang: string; code: string }) {
  const theme = useTheme();
  const [copied, setCopied] = useState(false);
  const isPrompt = lang === PROMPT_FENCE;
  async function copy() {
    await Clipboard.setStringAsync(code);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }
  return (
    <View
      style={[
        styles.code,
        { backgroundColor: theme.background, borderColor: isPrompt ? Accent.primary : theme.border },
      ]}>
      <View style={styles.codeHead}>
        <ThemedText type="label" style={isPrompt ? { color: theme.accentText } : undefined} themeColor="textSecondary">
          {isPrompt ? 'Prompt pour Claude Code' : lang || 'Code'}
        </ThemedText>
        <Pressable
          role="button"
          aria-label={isPrompt ? 'Copier le prompt' : 'Copier le code'}
          onPress={copy}
          style={({ pressed }) => [styles.copy, isPrompt && styles.copyPrompt, pressed && styles.pressed]}>
          <ThemedText type="label" style={isPrompt ? { color: Accent.onPrimary } : undefined}>
            {copied ? 'Copié ✓' : 'Copier'}
          </ThemedText>
        </Pressable>
      </View>
      <ThemedText selectable type={isPrompt ? 'small' : 'code'}>
        {code}
      </ThemedText>
    </View>
  );
}

const styles = StyleSheet.create({
  code: { borderWidth: 1, borderRadius: Radius.medium, padding: Spacing.three, gap: Spacing.two },
  codeHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: Spacing.two },
  copy: { minHeight: 32, paddingHorizontal: Spacing.three, borderRadius: Radius.small, justifyContent: 'center' },
  copyPrompt: { backgroundColor: Accent.primary },
  pressed: { opacity: 0.7 },
});
