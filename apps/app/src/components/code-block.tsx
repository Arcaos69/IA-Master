import { PROMPT_FENCE } from '@ia-master/core';
import { memo } from 'react';
import { StyleSheet, View } from 'react-native';

import { CopyButton } from '@/components/copy-button';
import { ThemedText } from '@/components/themed-text';
import { Accent, Radius, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

/** Bloc de code d'une réponse d'IA, avec un bouton Copier ; les prompts pour Claude Code ressortent en vermillon. */
export const CodeBlock = memo(function CodeBlock({ lang, code }: { lang: string; code: string }) {
  const theme = useTheme();
  const isPrompt = lang === PROMPT_FENCE;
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
        <CopyButton
          text={code}
          label={isPrompt ? 'Copier le prompt' : 'Copier le code'}
          style={isPrompt ? styles.copyPrompt : undefined}
          textStyle={isPrompt ? { color: Accent.onPrimary } : undefined}
        />
      </View>
      <ThemedText selectable type={isPrompt ? 'small' : 'code'}>
        {code}
      </ThemedText>
    </View>
  );
});

const styles = StyleSheet.create({
  code: { borderWidth: 1, borderRadius: Radius.medium, padding: Spacing.three, gap: Spacing.two },
  codeHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: Spacing.two },
  copyPrompt: { backgroundColor: Accent.primary },
});
