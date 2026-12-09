import { LABELS, PILOT_ACTIONS, PILOT_MODEL, type Project, type Task, type TaskStatus } from '@ia-master/core';
import { Link, Stack, useLocalSearchParams } from 'expo-router';
import { useCallback, useState } from 'react';
import { ActivityIndicator, Platform, Pressable, StyleSheet, View } from 'react-native';

import { ChatView } from '@/components/chat-view';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Accent, projectColor, Radius, Spacing } from '@/constants/theme';
import { useAsync } from '@/hooks/use-async';
import { useTheme } from '@/hooks/use-theme';
import { openPilotChat } from '@/lib/chat';
import { getProject, getTask, nextStatus, updateTaskStatus } from '@/lib/data';
import { errorMessage } from '@/lib/errors';

const QUICK_ACTIONS = [
  { label: 'Écrire le prompt pour Claude Code', send: PILOT_ACTIONS.writePrompt },
  { label: 'Relire le travail de Claude Code', prefill: PILOT_ACTIONS.reviewIntro },
];

async function loadPart(taskId: string) {
  const task = await getTask(taskId);
  const [project, chat] = await Promise.all([getProject(task.project_id), openPilotChat(taskId)]);
  return { task, project, chat };
}

/** Une partie = sa conversation de pilotage avec Claude Opus (effort élevé). */
export default function PartieScreen() {
  const { taskId } = useLocalSearchParams<{ taskId: string }>();
  const part = useAsync(useCallback(() => loadPart(taskId), [taskId]));

  if (part.error) {
    return (
      <ThemedView style={styles.center}>
        <ThemedText style={styles.error}>{part.error}</ThemedText>
      </ThemedView>
    );
  }
  if (!part.data) {
    return (
      <ThemedView style={styles.center}>
        <ActivityIndicator color={Accent.primary} />
      </ThemedView>
    );
  }

  const { task, project, chat } = part.data;
  return (
    <>
      <Stack.Screen options={{ title: task.title }} />
      <ChatView
        chatId={chat.id}
        pilot={{ model: PILOT_MODEL, effortLabel: 'Réflexion élevée' }}
        quickActions={QUICK_ACTIONS}
        header={<PartHeader task={task} project={project} onChanged={part.reload} />}
      />
    </>
  );
}

function PartHeader({ task, project, onChanged }: { task: Task; project: Project; onChanged: () => void }) {
  const theme = useTheme();
  const color = projectColor(project.color);
  const [moving, setMoving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const forward: TaskStatus | null = task.status === 'done' ? null : nextStatus(task.status);

  async function move(status: TaskStatus) {
    setMoving(true);
    setError(null);
    try {
      await updateTaskStatus(task.id, status);
      onChanged();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setMoving(false);
    }
  }

  return (
    <View style={styles.header}>
      <Link href={`/projets/${project.id}`}>
        <ThemedText type="linkPrimary">← {project.name}</ThemedText>
      </Link>
      <View style={styles.titleRow}>
        <View style={[styles.swatch, { backgroundColor: color }]} />
        <View style={styles.flex}>
          {Platform.OS === 'web' && <ThemedText type="subtitle">{task.title}</ThemedText>}
          <ThemedText type="small" themeColor="textSecondary">
            Pilotage avec Claude Opus · {LABELS.taskKind[task.kind]}
          </ThemedText>
        </View>
      </View>
      <View style={styles.statusRow}>
        <View style={[styles.status, { borderColor: color }]}>
          <ThemedText type="label">{LABELS.taskStatus[task.status]}</ThemedText>
        </View>
        {forward && (
          <Pressable
            role="button"
            aria-label={`Passer la partie dans ${LABELS.taskStatus[forward]}`}
            disabled={moving}
            onPress={() => move(forward)}
            style={({ pressed }) => [styles.move, { borderColor: theme.border }, pressed && styles.pressed]}>
            <ThemedText type="label" style={{ color: theme.accentText }}>
              {forward === 'done' ? 'Marquer fini ✓' : `${LABELS.taskStatus[forward]} →`}
            </ThemedText>
          </Pressable>
        )}
        <View style={styles.flex} />
        <Link href={`/projets/tache/${task.id}/outils`}>
          <ThemedText type="small" themeColor="textSecondary">
            Autres façons de travailler
          </ThemedText>
        </Link>
      </View>
      {error && <ThemedText style={styles.error}>{error}</ThemedText>}
      <ThemedText type="small" themeColor="textSecondary">
        Opus connaît le projet et cette partie. Demande-lui le prompt à coller dans Claude Code, puis colle ici le
        rapport de Claude Code pour qu’il le relise.
      </ThemedText>
    </View>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: Spacing.four },
  header: { gap: Spacing.two, paddingBottom: Spacing.two },
  titleRow: { flexDirection: 'row', gap: Spacing.three, alignItems: 'stretch' },
  swatch: { width: 8, borderRadius: Radius.small },
  flex: { flex: 1 },
  statusRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: Spacing.two },
  status: { borderWidth: 1.5, borderRadius: Radius.small, paddingHorizontal: Spacing.two, minHeight: 32, justifyContent: 'center' },
  move: {
    minHeight: 36,
    paddingHorizontal: Spacing.three,
    borderWidth: 1,
    borderRadius: Radius.small,
    justifyContent: 'center',
  },
  pressed: { opacity: 0.7 },
  error: { color: Accent.danger },
});
