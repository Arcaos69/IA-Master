import type { Note } from '@ia-master/core';
import { useCallback, useState } from 'react';
import { Pressable, StyleSheet, TextInput, View } from 'react-native';
import Animated, { FadeIn, FadeOut, LinearTransition } from 'react-native-reanimated';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Button } from '@/components/ui/button';
import { Accent, Fonts, Radius, Spacing, Touch } from '@/constants/theme';
import { useAsync } from '@/hooks/use-async';
import { useTheme } from '@/hooks/use-theme';
import { createNote, deleteNote, listNotes } from '@/lib/data';
import { errorMessage } from '@/lib/errors';

/**
 * « Prochaines étapes » d'un projet : des notes rapides, les plus récentes en haut.
 * Elles sont aussi transmises aux IA avec le contexte du projet.
 */
export function NextSteps({ projectId, color }: { projectId: string; color: string }) {
  const theme = useTheme();
  const notes = useAsync(useCallback(() => listNotes(projectId), [projectId]));
  const [text, setText] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run(action: () => Promise<void>) {
    setError(null);
    try {
      await action();
      await notes.reload();
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  async function add() {
    const body = text.trim();
    if (!body) return;
    setSaving(true);
    await run(async () => {
      await createNote(projectId, body);
      setText('');
    });
    setSaving(false);
  }

  const list = (notes.data ?? []).slice().sort((a, b) => b.created_at.localeCompare(a.created_at));

  return (
    <ThemedView type="backgroundElement" style={[styles.card, { borderColor: theme.border }]}>
      <View style={styles.head}>
        <View style={[styles.pin, { backgroundColor: color }]} />
        <ThemedText type="label">Prochaines étapes</ThemedText>
        <ThemedText type="code" themeColor="textSecondary">
          {list.length || ''}
        </ThemedText>
      </View>
      <View style={styles.inputRow}>
        <TextInput
          aria-label="Nouvelle étape"
          value={text}
          onChangeText={setText}
          onSubmitEditing={add}
          placeholder="Prochaine étape…"
          placeholderTextColor={theme.textSecondary}
          style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.background }]}
          maxLength={2000}
        />
        <Button label="Noter" onPress={add} loading={saving} disabled={!text.trim()} />
      </View>
      {error && <ThemedText style={styles.error}>{error}</ThemedText>}
      {list.length === 0 && !notes.loading && (
        <ThemedText type="small" themeColor="textSecondary">
          Rien de noté. Tes notes sont aussi transmises aux IA qui travaillent sur ce projet.
        </ThemedText>
      )}
      {list.map((note) => (
        <Animated.View key={note.id} entering={FadeIn} exiting={FadeOut} layout={LinearTransition}>
          <NoteRow note={note} onDone={() => run(() => deleteNote(note.id))} />
        </Animated.View>
      ))}
    </ThemedView>
  );
}

function NoteRow({ note, onDone }: { note: Note; onDone: () => void }) {
  const theme = useTheme();
  const text = [note.title.trim(), note.body.trim()].filter(Boolean).join(' : ');
  return (
    <View style={[styles.row, { borderTopColor: theme.border }]}>
      <Pressable role="button" aria-label={`Marquer comme faite : ${text.slice(0, 60)}`} onPress={onDone} style={styles.checkTouch}>
        {({ pressed }) => (
          <View style={[styles.check, { borderColor: theme.textSecondary }, pressed && { backgroundColor: Accent.primary }]} />
        )}
      </Pressable>
      <View style={styles.flex}>
        <ThemedText type="small" selectable>
          {text}
        </ThemedText>
        <ThemedText type="code" themeColor="textSecondary">
          {new Date(note.created_at).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' })}
        </ThemedText>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { borderRadius: Radius.large, padding: Spacing.three, gap: Spacing.two, borderWidth: 1 },
  head: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two },
  pin: { width: 10, height: 10, borderRadius: 2 },
  inputRow: { flexDirection: 'row', gap: Spacing.two, alignItems: 'center' },
  input: {
    flex: 1,
    minWidth: 0,
    minHeight: 44,
    borderWidth: 1,
    borderRadius: Radius.medium,
    paddingHorizontal: Spacing.three,
    fontSize: 16,
    fontFamily: Fonts.body,
  },
  row: { flexDirection: 'row', gap: Spacing.three, alignItems: 'flex-start', paddingTop: Spacing.two, borderTopWidth: StyleSheet.hairlineWidth },
  // 44 px à toucher, 22 px dans la mise en page.
  checkTouch: { width: Touch, height: Touch, margin: -11, marginTop: -9, alignItems: 'center', justifyContent: 'center' },
  check: { width: 22, height: 22, borderRadius: Radius.small, borderWidth: 1.5 },
  flex: { flex: 1, minWidth: 0, gap: Spacing.half },
  error: { color: Accent.danger },
});
