// Modifier un message déjà envoyé : bouton crayon (dessiné, sans police d'icônes) et champ de modification à la place
// de la bulle. Les pièces jointes restent affichées par le parent, elles ne se modifient pas.
import { canSendEdit } from '@ia-master/core';
import { useState } from 'react';
import { Platform, Pressable, StyleSheet, TextInput, View, type TextInputKeyPressEvent } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Accent, Radius, Spacing, Tap } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

const isWeb = Platform.OS === 'web';

/** Crayon : un trait incliné et sa pointe. */
export function PencilIcon({ color }: { color: string }) {
  return (
    <View style={styles.pencil} aria-hidden>
      <View style={[styles.body, { backgroundColor: color }]} />
      <View style={[styles.tip, { borderTopColor: color }]} />
    </View>
  );
}

/** Bouton discret « Modifier » (cible de 44 px). */
export function EditButton({ onPress }: { onPress: () => void }) {
  const theme = useTheme();
  return (
    <Pressable
      role="button"
      aria-label="Modifier ton message"
      onPress={onPress}
      style={({ pressed }) => [styles.button, pressed && styles.pressed]}>
      <PencilIcon color={theme.textSecondary} />
    </Pressable>
  );
}

export function EditBox({
  initial,
  notices,
  busy,
  error,
  onCancel,
  onSubmit,
  attachmentCount = 0,
}: {
  initial: string;
  /** Phrases à montrer sous le champ (messages remplacés, actions non annulées). */
  notices: string[];
  busy: boolean;
  error: string | null;
  onCancel: () => void;
  onSubmit: (text: string) => void;
  /** Pièces jointes du message (elles restent) : le texte peut alors être vide. */
  attachmentCount?: number;
}) {
  const theme = useTheme();
  const [text, setText] = useState(initial);
  const ok = canSendEdit(text, attachmentCount) && !busy;

  function submit() {
    if (ok) onSubmit(text.trim());
  }

  function onKeyPress(e: TextInputKeyPressEvent) {
    if (!isWeb) return;
    const ev = e.nativeEvent as TextInputKeyPressEvent['nativeEvent'] & { shiftKey?: boolean };
    if (ev.key === 'Escape') {
      e.preventDefault();
      onCancel();
    } else if (ev.key === 'Enter' && !ev.shiftKey) {
      // Entrée ou Ctrl/Cmd + Entrée : envoie ; Maj + Entrée : retour à la ligne.
      e.preventDefault();
      submit();
    }
  }

  return (
    <View style={[styles.box, { backgroundColor: theme.backgroundElement, borderColor: Accent.primary }]}>
      <TextInput
        aria-label="Modifier ton message"
        value={text}
        onChangeText={setText}
        onKeyPress={onKeyPress}
        autoFocus
        multiline
        editable={!busy}
        placeholder="Ton message…"
        placeholderTextColor={theme.textSecondary}
        style={[styles.input, { color: theme.text }]}
      />
      {notices.map((n) => (
        <ThemedText key={n} type="small" themeColor="textSecondary">
          {n}
        </ThemedText>
      ))}
      {error ? <ThemedText style={styles.error}>{error}</ThemedText> : null}
      <View style={styles.row}>
        <Pressable role="button" aria-label="Annuler la modification" disabled={busy} onPress={onCancel} style={styles.action}>
          <ThemedText type="smallBold" themeColor="textSecondary">
            Annuler
          </ThemedText>
        </Pressable>
        <Pressable
          role="button"
          aria-label="Envoyer la modification"
          disabled={!ok}
          onPress={submit}
          style={[styles.action, styles.send, !ok && styles.disabled]}>
          <ThemedText type="smallBold" style={{ color: Accent.onPrimary }}>
            {busy ? 'Envoi…' : 'Envoyer'}
          </ThemedText>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  button: { ...Tap, alignItems: 'center' },
  pressed: { opacity: 0.6 },
  // Crayon incliné à 45° : corps (trait) + pointe (triangle).
  pencil: { width: 16, height: 16, alignItems: 'center', justifyContent: 'center', transform: [{ rotate: '45deg' }] },
  body: { width: 5, height: 11, borderRadius: 1 },
  tip: {
    width: 0,
    height: 0,
    borderLeftWidth: 2.5,
    borderRightWidth: 2.5,
    borderTopWidth: 4,
    borderLeftColor: 'transparent',
    borderRightColor: 'transparent',
  },
  box: { alignSelf: 'stretch', gap: Spacing.two, padding: Spacing.three, borderRadius: Radius.large, borderWidth: 1 },
  input: { minHeight: 44, padding: 0, textAlignVertical: 'top', ...(isWeb ? ({ outlineStyle: 'none' } as object) : null) },
  row: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', alignItems: 'center', columnGap: Spacing.two },
  action: { ...Tap, paddingHorizontal: Spacing.three, borderRadius: Radius.large, alignItems: 'center' },
  send: { backgroundColor: Accent.primary },
  disabled: { opacity: 0.45 },
  error: { color: Accent.danger },
});
