import { focusFromChoice, ideaProposalMessage, masterInitialChoice, noteText, savedChoice, stillPending, urgenceFromChoice, type Note, type PendingRow } from '@ia-master/core';
import { useCallback, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, TextInput, View } from 'react-native';
import Animated, { FadeIn, FadeOut, LinearTransition } from 'react-native-reanimated';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Button } from '@/components/ui/button';
import { PRESSED, WEB_PRESS } from '@/constants/motion';
import { Accent, Fonts, Radius, Spacing, Touch } from '@/constants/theme';
import { useAsync } from '@/hooks/use-async';
import { useEngines } from '@/hooks/use-engines';
import { useQuotas } from '@/hooks/use-quotas';
import { useTheme } from '@/hooks/use-theme';
import { useAiChoice } from '@/lib/ai-choices';
import { getOrCreateMasterChat, sendMessage } from '@/lib/chat';
import { createNote, deleteNote, listNotes } from '@/lib/data';
import { errorMessage } from '@/lib/errors';

/** Idée tapée, affichée avant que la base l'ait renvoyée. */
type Pending = PendingRow & { created_at: string };

/**
 * « Mes idées » : les notes d'Antoine pour la suite. Le Master ne les lance jamais seul ni ne les retire :
 * « Proposer au Master » les lui envoie dans la conversation du projet, puis les retire de la liste.
 */
export function Ideas({ projectId, color }: { projectId: string; color: string }) {
  const theme = useTheme();
  const notes = useAsync(useCallback(() => listNotes(projectId), [projectId]), `notes:${projectId}`);
  const { targets, loading: enginesLoading } = useEngines();
  const aiChoice = useAiChoice();
  const { readings, now } = useQuotas();
  const [text, setText] = useState('');
  const [pending, setPending] = useState<Pending[]>([]);
  const [sending, setSending] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Une idée en attente laisse la place à la vraie dès que la liste relue la contient.
  const waiting = stillPending(pending, notes.data ?? []);
  if (waiting.length !== pending.length) setPending(waiting);

  async function run(action: () => Promise<void>) {
    setError(null);
    try {
      await action();
      await notes.reload();
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  /** L'idée s'affiche tout de suite ; si l'enregistrement échoue, elle disparaît et revient dans le champ. */
  async function add() {
    const body = text.trim();
    if (!body) return;
    const temp: Pending = {
      id: `attente-${Date.now()}-${Math.random()}`,
      body,
      known: (notes.data ?? []).map((n) => n.id),
      created_at: new Date().toISOString(),
    };
    setError(null);
    setText('');
    setPending((list) => [temp, ...list]);
    try {
      await createNote(projectId, body, 'idea');
    } catch (e) {
      setPending((list) => list.filter((p) => p.id !== temp.id));
      setText((current) => current || body);
      setError(`Idée non enregistrée : ${errorMessage(e)}`);
      return;
    }
    await notes.reload();
  }

  // Même choix d'IA que dans la conversation Master ; l'idée n'est retirée qu'une fois le message bien parti.
  async function propose(note: Note) {
    setSending(note.id);
    await run(async () => {
      if (enginesLoading || aiChoice.loading) throw new Error('Les IA se chargent, réessaie dans un instant.');
      const chat = await getOrCreateMasterChat(projectId);
      const picked = masterInitialChoice(targets, chat, savedChoice(aiChoice.data, 'master'), readings, now, focusFromChoice(aiChoice.data), urgenceFromChoice(aiChoice.data));
      if (!picked) throw new Error('Aucune IA prête : le Master ne peut pas recevoir l’idée pour l’instant.');
      await sendMessage({
        chat,
        content: ideaProposalMessage(noteText(note)),
        engineId: picked.target.engineId,
        profileId: picked.target.profile.id,
        model: picked.model,
        isFirst: false,
      });
      await deleteNote(note.id);
    });
    setSending(null);
  }

  // Une suppression attend la vraie réponse : la roue reste jusque-là.
  async function remove(note: Note) {
    setDeleting(note.id);
    await run(() => deleteNote(note.id));
    setDeleting(null);
  }

  const list = (notes.data ?? [])
    .filter((n) => n.kind === 'idea')
    .sort((a, b) => b.created_at.localeCompare(a.created_at));
  const count = list.length + waiting.length;

  return (
    <ThemedView type="backgroundElement" style={[styles.card, { borderColor: theme.border }]}>
      <View style={styles.head}>
        <View style={[styles.pin, { backgroundColor: color }]} />
        <ThemedText type="label">Mes idées</ThemedText>
        <ThemedText type="code" themeColor="textSecondary">
          {count || ''}
        </ThemedText>
      </View>
      <View style={styles.inputRow}>
        <TextInput
          aria-label="Nouvelle idée"
          value={text}
          onChangeText={setText}
          onSubmitEditing={add}
          placeholder="Une idée pour la suite…"
          placeholderTextColor={theme.textSecondary}
          style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.background }]}
          maxLength={2000}
        />
        <Button label="Noter" onPress={add} disabled={!text.trim()} />
      </View>
      {error && <ThemedText style={styles.error}>{error}</ThemedText>}
      {count === 0 && !notes.loading && (
        <ThemedText type="small" themeColor="textSecondary">
          Aucune idée. Le Master ne lance rien de ta liste sans que tu le lui proposes.
        </ThemedText>
      )}
      {waiting.map((p) => (
        <Animated.View key={p.id} entering={FadeIn} layout={LinearTransition}>
          <View style={[styles.row, { borderTopColor: theme.border }]}>
            <View style={styles.flex}>
              <ThemedText type="small">{p.body}</ThemedText>
              <ThemedText type="code" themeColor="textSecondary" aria-live="polite">
                Enregistrement…
              </ThemedText>
            </View>
          </View>
        </Animated.View>
      ))}
      {list.map((note) => (
        <Animated.View key={note.id} entering={FadeIn} exiting={FadeOut} layout={LinearTransition}>
          <IdeaRow
            note={note}
            sending={sending === note.id}
            deleting={deleting === note.id}
            busy={sending !== null || deleting !== null}
            onPropose={() => propose(note)}
            onDelete={() => remove(note)}
          />
        </Animated.View>
      ))}
    </ThemedView>
  );
}

function IdeaRow({
  note,
  sending,
  deleting,
  busy,
  onPropose,
  onDelete,
}: {
  note: Note;
  sending: boolean;
  deleting: boolean;
  busy: boolean;
  onPropose: () => void;
  onDelete: () => void;
}) {
  const theme = useTheme();
  const text = noteText(note);
  return (
    <View style={[styles.row, { borderTopColor: theme.border }]}>
      <View style={styles.flex}>
        <ThemedText type="small" selectable>
          {text}
        </ThemedText>
        <ThemedText type="code" themeColor="textSecondary">
          {new Date(note.created_at).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' })}
        </ThemedText>
      </View>
      <View style={styles.actions}>
        <Button label="Proposer au Master" onPress={onPropose} loading={sending} disabled={busy} />
        <Pressable
          {...WEB_PRESS}
          role="button"
          aria-label={`Supprimer l’idée : ${text.slice(0, 60)}`}
          aria-busy={deleting || undefined}
          onPress={onDelete}
          disabled={busy}
          style={({ pressed }) => [styles.delete, { borderColor: theme.border }, pressed && styles.pressed]}
        >
          {deleting ? (
            <ActivityIndicator color={theme.textSecondary} />
          ) : (
            <ThemedText type="small" themeColor="textSecondary">
              Supprimer
            </ThemedText>
          )}
        </Pressable>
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
  row: { gap: Spacing.two, paddingTop: Spacing.two, borderTopWidth: StyleSheet.hairlineWidth },
  flex: { minWidth: 0, gap: Spacing.half },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.two, alignItems: 'center' },
  delete: {
    minHeight: Touch,
    minWidth: 96,
    paddingHorizontal: Spacing.three,
    borderWidth: 1,
    borderRadius: Radius.medium,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pressed: PRESSED.soft,
  error: { color: Accent.danger },
});
