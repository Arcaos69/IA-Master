import { errorMessage } from '@/lib/errors';
import {
  findModel,
  LABELS,
  TASK_KINDS,
  TASK_STATUSES,
  type Project,
  type Task,
  type TaskKind,
} from '@ia-master/core';
import { Link, Stack, useLocalSearchParams } from 'expo-router';
import { useCallback, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { Screen } from '@/components/screen';
import { StartChatButton } from '@/components/start-chat-button';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Button } from '@/components/ui/button';
import { Chip } from '@/components/ui/chip';
import { TextField } from '@/components/ui/text-field';
import { Accent, Spacing, Radius } from '@/constants/theme';
import { useAsync } from '@/hooks/use-async';
import { loadRecommendationContext, recommendFor } from '@/lib/recommendation';
import {
  createTask,
  deleteTask,
  getProject,
  listTasks,
  nextStatus,
  updateProject,
  updateTaskStatus,
} from '@/lib/data';

export default function ProjetScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const project = useAsync(useCallback(() => getProject(id), [id]));
  const tasks = useAsync(useCallback(() => listTasks(id), [id]));
  const reco = useAsync(loadRecommendationContext);
  const [error, setError] = useState<string | null>(null);

  async function run(action: () => Promise<void>) {
    setError(null);
    try {
      await action();
      await tasks.reload();
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  return (
    <Screen title={project.data?.name} back={{ href: '/projets', label: 'Projets' }}>
      <Stack.Screen options={{ title: project.data?.name ?? 'Projet' }} />

      {(project.error || tasks.error || error) && (
        <ThemedText style={styles.error}>{project.error ?? tasks.error ?? error}</ThemedText>
      )}

      {project.data && <ProjectHeader project={project.data} onSaved={project.reload} />}
      {project.data && (
        <View style={styles.actionsStart}>
          <StartChatButton variant="secondary" label="Discuter de ce projet avec une IA" projectId={id} />
        </View>
      )}

      <NewTaskForm
        onSubmit={(title, kind) =>
          run(async () => {
            const best = reco.data ? recommendFor(reco.data, kind)[0] : undefined;
            await createTask({ projectId: id, title, kind, recommendedModelId: best?.model.id ?? null });
          })
        }
      />

      {tasks.data?.length === 0 && (
        <ThemedText type="small" themeColor="textSecondary">
          Pas encore de tâche. Ajoute la première ci-dessus.
        </ThemedText>
      )}

      {TASK_STATUSES.map((status) => {
        const group = tasks.data?.filter((t) => t.status === status) ?? [];
        if (group.length === 0) return null;
        return (
          <View key={status} style={styles.group}>
            <ThemedText type="smallBold" themeColor="textSecondary">
              {LABELS.taskStatus[status]} · {group.length}
            </ThemedText>
            {group.map((task) => (
              <TaskRow
                key={task.id}
                task={task}
                onAdvance={() => run(() => updateTaskStatus(task.id, nextStatus(task.status)))}
                onDelete={() => run(() => deleteTask(task.id))}
              />
            ))}
          </View>
        );
      })}
    </Screen>
  );
}

function ProjectHeader({ project, onSaved }: { project: Project; onSaved: () => void }) {
  const [editing, setEditing] = useState(false);
  const [goal, setGoal] = useState(project.goal);
  const [context, setContext] = useState(project.context_summary);
  const [saving, setSaving] = useState(false);

  async function save() {
    setSaving(true);
    try {
      await updateProject(project.id, { goal: goal.trim(), context_summary: context.trim() });
      setEditing(false);
      onSaved();
    } finally {
      setSaving(false);
    }
  }

  if (editing) {
    return (
      <View style={styles.section}>
        <TextField label="Objectif" value={goal} onChangeText={setGoal} multiline style={styles.multiline} />
        <TextField
          label="Contexte pour les IA"
          value={context}
          onChangeText={setContext}
          placeholder="Ce qu’une IA doit savoir avant de travailler sur ce projet : décisions, contraintes, état actuel…"
          multiline
          style={[styles.multiline, styles.tall]}
        />
        <View style={styles.actions}>
          <Button variant="secondary" label="Annuler" onPress={() => setEditing(false)} />
          <Button label="Enregistrer" onPress={save} loading={saving} />
        </View>
      </View>
    );
  }

  return (
    <View style={styles.section}>
      <ThemedText type="smallBold">Objectif</ThemedText>
      <ThemedText themeColor={project.goal ? 'text' : 'textSecondary'}>
        {project.goal || 'Pas encore d’objectif.'}
      </ThemedText>
      <ThemedText type="smallBold">Contexte pour les IA</ThemedText>
      <ThemedText themeColor={project.context_summary ? 'text' : 'textSecondary'}>
        {project.context_summary ||
          'Vide. Ce résumé sera transmis à chaque IA qui travaille sur le projet.'}
      </ThemedText>
      <View style={styles.actionsStart}>
        <Button variant="secondary" label="Modifier" onPress={() => setEditing(true)} />
      </View>
    </View>
  );
}

function NewTaskForm({ onSubmit }: { onSubmit: (title: string, kind: TaskKind) => Promise<void> }) {
  const [title, setTitle] = useState('');
  const [kind, setKind] = useState<TaskKind>('other');
  const [saving, setSaving] = useState(false);

  async function submit() {
    if (!title.trim()) return;
    setSaving(true);
    await onSubmit(title.trim(), kind);
    setSaving(false);
    setTitle('');
    setKind('other');
  }

  return (
    <ThemedView type="backgroundElement" style={styles.form}>
      <TextField
        label="Nouvelle tâche"
        value={title}
        onChangeText={setTitle}
        onSubmitEditing={submit}
        placeholder="Ex. : rédiger la page d’accueil"
        maxLength={200}
      />
      <ThemedText type="smallBold">Type de tâche</ThemedText>
      <View style={styles.chips}>
        {TASK_KINDS.map((k) => (
          <Chip key={k} label={LABELS.taskKind[k]} selected={k === kind} onPress={() => setKind(k)} />
        ))}
      </View>
      <View style={styles.actions}>
        <Button label="Ajouter" onPress={submit} loading={saving} disabled={!title.trim()} />
      </View>
    </ThemedView>
  );
}

function TaskRow({ task, onAdvance, onDelete }: { task: Task; onAdvance: () => void; onDelete: () => void }) {
  const done = task.status === 'done';
  return (
    <ThemedView type="backgroundElement" style={styles.task}>
      <Link href={`/projets/tache/${task.id}`} asChild>
        <Pressable style={({ pressed }) => [styles.taskText, pressed && { opacity: 0.6 }]}>
          <ThemedText style={done && styles.done}>{task.title}</ThemedText>
          <ThemedText type="small" themeColor="textSecondary">
            {LABELS.taskKind[task.kind]}
            {findModel(task.recommended_model_id) ? ` · conseillé : ${findModel(task.recommended_model_id)!.label}` : ''}
          </ThemedText>
        </Pressable>
      </Link>
      <Chip
        label={LABELS.taskStatus[task.status]}
        selected={task.status === 'in_progress' || task.status === 'review'}
        onPress={onAdvance}
        aria-label={`Statut : ${LABELS.taskStatus[task.status]}. Passer à : ${LABELS.taskStatus[nextStatus(task.status)]}`}
      />
      <Pressable
        role="button"
        aria-label={`Supprimer la tâche ${task.title}`}
        onPress={onDelete}
        hitSlop={8}
        style={({ pressed }) => [styles.delete, pressed && { opacity: 0.6 }]}>
        <ThemedText type="small" style={styles.error}>
          Supprimer
        </ThemedText>
      </Pressable>
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  section: { gap: Spacing.two },
  form: { padding: Spacing.three, borderRadius: Radius.large, gap: Spacing.two },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.two },
  actions: { flexDirection: 'row', justifyContent: 'flex-end', gap: Spacing.two },
  actionsStart: { flexDirection: 'row' },
  multiline: { minHeight: 72, paddingTop: Spacing.two, textAlignVertical: 'top' },
  tall: { minHeight: 140 },
  group: { gap: Spacing.two },
  task: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
    padding: Spacing.three,
    borderRadius: Radius.large,
  },
  taskText: { flex: 1, gap: Spacing.half },
  done: { textDecorationLine: 'line-through', opacity: 0.6 },
  delete: { minHeight: 32, justifyContent: 'center' },
  error: { color: Accent.danger },
});
