// Petits éléments d'affichage des chantiers : pastille d'état, ligne de liste, bloc déplié.
import { chantierTone, isPaused, RUN_STATE_LABELS, type ChantierTone, type Task } from '@ia-master/core';
import * as Clipboard from 'expo-clipboard';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Accent, Radius, Spacing, Tap, Touch } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { openUrl } from '@/lib/github';

type Look = { color: string; hollow: boolean };

/** Couleur de la pastille : vermillon = ça travaille, ocre = ça attend Antoine, vert = fini, rouge = échec, creux = en attente. */
export function toneLook(tone: ChantierTone): Look {
  switch (tone) {
    case 'active':
      return { color: Accent.primary, hollow: false };
    case 'attention':
      return { color: Accent.warning, hollow: false };
    case 'done':
      return { color: Accent.success, hollow: false };
    case 'failed':
      return { color: Accent.danger, hollow: false };
    case 'paused':
      // Creux comme « en file », mais cerclé d'ocre : se distingue de « à toi » (plein, avec anneau).
      return { color: Accent.warning, hollow: true };
    case 'waiting':
    case 'muted':
      return { color: Accent.muted, hollow: true };
  }
}

/** Texte d'état : « En pause » prend la place de « En file » / « En cours » quand Antoine a mis le chantier en pause. */
export function stateText(task: Pick<Task, 'run_state'> & { paused_at?: string | null }): string {
  return isPaused(task) ? 'En pause' : RUN_STATE_LABELS[task.run_state];
}

/** Pastille d'état (décorative : le texte d'état est toujours écrit à côté). */
export function StateDot({ tone, size = 10 }: { tone: ChantierTone; size?: number }) {
  const { color, hollow } = toneLook(tone);
  return (
    <View
      aria-hidden
      style={[
        styles.dot,
        { width: size, height: size, borderColor: color },
        !hollow && { backgroundColor: color },
        tone === 'attention' && styles.ring,
      ]}
    />
  );
}

/** « En cours », « Fusionné »… avec sa pastille. */
export function StatePill({ task }: { task: Pick<Task, 'run_state' | 'attention'> & { paused_at?: string | null } }) {
  const theme = useTheme();
  const tone = chantierTone(task);
  return (
    <View style={[styles.pill, { borderColor: toneLook(tone).color, backgroundColor: theme.backgroundElement }]}>
      <StateDot tone={tone} />
      <ThemedText type="label">{stateText(task)}</ThemedText>
    </View>
  );
}

/** Une ligne de la liste compacte des chantiers : pastille, titre, état, lien vers la PR. */
export function ChantierRow({ task }: { task: Task }) {
  const theme = useTheme();
  const router = useRouter();
  const tone = chantierTone(task);
  const detail = task.attention.trim() || stateText(task);
  return (
    <View style={[styles.row, { borderColor: theme.border }]}>
      {/* Pas de « Link asChild » ici : il ne transmet pas un style donné sous forme de fonction (la mise en ligne se perdrait). */}
      <Pressable
        role="link"
        aria-label={`${task.title} : ${detail}`}
        onPress={() => router.push(`/projets/tache/${task.id}`)}
        style={({ pressed }) => [styles.rowMain, pressed && styles.pressed]}>
        <StateDot tone={tone} />
        <View style={styles.flex}>
          <ThemedText type="small" numberOfLines={1} style={tone === 'done' || tone === 'muted' ? styles.finished : undefined}>
            {task.title}
          </ThemedText>
          <ThemedText type="code" themeColor="textSecondary" numberOfLines={2}>
            {detail}
            {task.attempt > 1 ? ` · passage ${task.attempt}` : ''}
          </ThemedText>
        </View>
      </Pressable>
      {task.pr_url ? (
        <Pressable
          role="link"
          aria-label={`Ouvrir la PR ${task.pr_number ?? ''} sur GitHub`}
          onPress={() => openUrl(task.pr_url)}
          style={({ pressed }) => [Tap, pressed && styles.pressed]}>
          <View style={[styles.pr, { borderColor: theme.border }]}>
            <ThemedText type="label" style={{ color: theme.accentText }}>
              PR{task.pr_number ? ` #${task.pr_number}` : ''}
            </ThemedText>
          </View>
        </Pressable>
      ) : null}
    </View>
  );
}

/** Bloc replié par défaut (prompt, rapport) : un aperçu de quelques lignes, « Tout afficher » et « Copier ». */
export function Fold({
  title,
  text,
  empty,
  startOpen = false,
}: {
  title: string;
  text: string;
  /** Phrase quand il n'y a rien à montrer. */
  empty: string;
  startOpen?: boolean;
}) {
  const theme = useTheme();
  const [open, setOpen] = useState(startOpen);
  const [copied, setCopied] = useState(false);
  const has = text.trim() !== '';
  return (
    <View style={[styles.fold, { borderColor: theme.border, backgroundColor: theme.backgroundElement }]}>
      <View style={styles.foldHead}>
        <Pressable
          role="button"
          aria-expanded={open}
          aria-label={`${open ? 'Replier' : 'Déplier'} : ${title}`}
          disabled={!has}
          onPress={() => setOpen((v) => !v)}
          style={({ pressed }) => [styles.foldTitle, pressed && styles.pressed]}>
          <ThemedText type="label">{title}</ThemedText>
          {has && (
            <ThemedText type="label" themeColor="textSecondary">
              {open ? 'Replier' : 'Tout afficher'}
            </ThemedText>
          )}
        </Pressable>
        {has && (
          <Pressable
            role="button"
            aria-label={`Copier : ${title}`}
            style={styles.copy}
            onPress={async () => {
              await Clipboard.setStringAsync(text);
              setCopied(true);
              setTimeout(() => setCopied(false), 2000);
            }}>
            <ThemedText type="label" style={{ color: theme.accentText }}>
              {copied ? 'Copié ✓' : 'Copier'}
            </ThemedText>
          </Pressable>
        )}
      </View>
      {has ? (
        <ThemedText type="small" selectable numberOfLines={open ? undefined : 5}>
          {text}
        </ThemedText>
      ) : (
        <ThemedText type="small" themeColor="textSecondary">
          {empty}
        </ThemedText>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  dot: { borderRadius: 5, borderWidth: 1.5 },
  ring: { shadowColor: Accent.warning, shadowOpacity: 0.6, shadowRadius: 4, shadowOffset: { width: 0, height: 0 } },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    borderWidth: 1.5,
    borderRadius: Radius.small,
    paddingHorizontal: Spacing.two,
    minHeight: 32,
    alignSelf: 'flex-start',
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    borderTopWidth: StyleSheet.hairlineWidth,
    minHeight: 48,
  },
  rowMain: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: Spacing.two, paddingVertical: Spacing.two },
  pr: { minHeight: 32, paddingHorizontal: Spacing.two, borderWidth: 1, borderRadius: Radius.small, justifyContent: 'center' },
  flex: { flex: 1, minWidth: 0 },
  finished: { opacity: 0.65 },
  pressed: { opacity: 0.7 },
  fold: { borderWidth: 1, borderRadius: Radius.large, padding: Spacing.three, gap: Spacing.two },
  foldHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: Spacing.three },
  foldTitle: { flex: 1, minWidth: 0, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: Spacing.two, minHeight: Touch },
  copy: { ...Tap, alignItems: 'flex-end' },
});
