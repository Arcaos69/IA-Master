import { errorMessage } from '@/lib/errors';
import {
  findModel,
  kitInstallPrompt,
  LABELS,
  parseRepoFullName,
  parseRepoUrl,
  repoUrlOf,
  TASK_KINDS,
  TASK_STATUSES,
  type Project,
  type Task,
  type TaskKind,
  type TaskStatus,
} from '@ia-master/core';
import { Link, Stack, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useState } from 'react';
import * as Clipboard from 'expo-clipboard';
import { Pressable, ScrollView, StyleSheet, Switch, useWindowDimensions, View } from 'react-native';
import Animated, { FadeIn, LinearTransition } from 'react-native-reanimated';

import { NextSteps } from '@/components/next-steps';
import { ProjectGithub } from '@/components/project-github';
import { Screen } from '@/components/screen';
import { StartChatButton } from '@/components/start-chat-button';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Button } from '@/components/ui/button';
import { Chip } from '@/components/ui/chip';
import { Collapsible } from '@/components/ui/collapsible';
import { ColorPicker } from '@/components/ui/color-picker';
import { STATUS_STRENGTH, StatusBar } from '@/components/ui/status-bar';
import { TextField } from '@/components/ui/text-field';
import { Accent, projectColor, Radius, Spacing } from '@/constants/theme';
import { useAsync } from '@/hooks/use-async';
import { useTheme } from '@/hooks/use-theme';
import { createTask, getProject, listTasks, nextStatus, previousStatus, updateProject, updateTaskStatus } from '@/lib/data';
import { loadRecommendationContext, recommendFor } from '@/lib/recommendation';

/** Au-delà de cette largeur, les 4 colonnes tiennent côte à côte ; en dessous, elles défilent. */
const SIDE_BY_SIDE = 900;

export default function ProjetScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const project = useAsync(useCallback(() => getProject(id), [id]));
  const tasks = useAsync(useCallback(() => listTasks(id), [id]));
  const reco = useAsync(loadRecommendationContext);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);

  useFocusEffect(
    useCallback(() => {
      tasks.reload();
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []),
  );

  async function run(action: () => Promise<void>) {
    setError(null);
    try {
      await action();
      await tasks.reload();
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  const color = projectColor(project.data?.color);
  const list = tasks.data ?? [];
  const counts = Object.fromEntries(
    TASK_STATUSES.map((s) => [s, list.filter((t) => t.status === s).length]),
  ) as Record<TaskStatus, number>;

  return (
    <Screen title={undefined} back={{ href: '/projets', label: 'Projets' }} wide>
      <Stack.Screen options={{ title: project.data?.name ?? 'Projet' }} />

      {(project.error || tasks.error || error) && (
        <ThemedText style={styles.error}>{project.error ?? tasks.error ?? error}</ThemedText>
      )}

      {project.data && (
        <ProjectHeader project={project.data} counts={counts} total={list.length} onSaved={project.reload} />
      )}

      {project.data && <NextSteps projectId={id} color={color} />}

      {project.data && (
        <ProjectGithub
          projectId={id}
          repoUrl={project.data.repo_url}
          color={color}
          onRepoChanged={project.reload}
        />
      )}

      <View style={styles.toolbar}>
        <ThemedText type="label" themeColor="textSecondary">
          Parties
        </ThemedText>
        <View style={styles.toolbarActions}>
          {project.data && <StartChatButton variant="outline" label="Discussion libre" projectId={id} />}
          {!adding && <Button label="Nouvelle partie" onPress={() => setAdding(true)} />}
        </View>
      </View>

      {adding && (
        <NewPartForm
          onCancel={() => setAdding(false)}
          onSubmit={(title, kind) =>
            run(async () => {
              const best = reco.data ? recommendFor(reco.data, kind)[0] : undefined;
              await createTask({ projectId: id, title, kind, recommendedModelId: best?.model.id ?? null });
              setAdding(false);
            })
          }
        />
      )}

      {tasks.data && (
        <Board
          tasks={list}
          color={color}
          onMove={(task, status) => run(() => updateTaskStatus(task.id, status))}
        />
      )}
    </Screen>
  );
}

function ProjectHeader({
  project,
  counts,
  total,
  onSaved,
}: {
  project: Project;
  counts: Record<TaskStatus, number>;
  total: number;
  onSaved: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const color = projectColor(project.color);
  const percent = total ? Math.round((counts.done / total) * 100) : 0;

  if (editing) return <EditProject project={project} onClose={() => setEditing(false)} onSaved={onSaved} />;

  return (
    <View style={styles.header}>
      <View style={styles.headerRow}>
        <View style={[styles.swatch, { backgroundColor: color }]} />
        <View style={styles.flex}>
          <ThemedText type="subtitle">{project.name}</ThemedText>
          {project.goal ? <ThemedText themeColor="textSecondary">{project.goal}</ThemedText> : null}
        </View>
        <View style={styles.percent}>
          <ThemedText type="figure" style={{ color }}>
            {total ? `${percent}%` : '—'}
          </ThemedText>
          <ThemedText type="label" themeColor="textSecondary">
            {counts.done}/{total} finies
          </ThemedText>
        </View>
      </View>
      <StatusBar counts={counts} color={color} height={10} />
      <View style={styles.headerFoot}>
        <View style={styles.flex}>
          <Collapsible title="Contexte transmis aux IA">
            <ThemedText type="small" themeColor={project.context_summary ? 'text' : 'textSecondary'}>
              {project.context_summary || 'Vide. Ce résumé est transmis à chaque IA qui travaille sur le projet.'}
            </ThemedText>
          </Collapsible>
        </View>
        {project.claude_kit && <CopyKitButton />}
        <Button variant="secondary" label="Modifier" onPress={() => setEditing(true)} />
      </View>
    </View>
  );
}

/** Copie le prompt qui installe le kit Claude Code dans un dépôt. */
function CopyKitButton() {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      variant="secondary"
      label={copied ? 'Kit copié ✓' : 'Copier le kit'}
      aria-label="Copier le prompt d’installation du kit Claude Code"
      onPress={async () => {
        await Clipboard.setStringAsync(kitInstallPrompt());
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
      }}
    />
  );
}

function EditProject({ project, onClose, onSaved }: { project: Project; onClose: () => void; onSaved: () => void }) {
  const [goal, setGoal] = useState(project.goal);
  const [context, setContext] = useState(project.context_summary);
  const [color, setColor] = useState(project.color);
  const [repo, setRepo] = useState(project.repo_url);
  const [kit, setKit] = useState(project.claude_kit);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    setSaving(true);
    setError(null);
    try {
      // « proprietaire/depot » ou l'adresse complète : on enregistre toujours https://github.com/proprietaire/depot.
      const typed = repo.trim();
      const ref = parseRepoUrl(typed) ?? parseRepoFullName(typed);
      if (typed && typed !== project.repo_url && !ref) {
        throw new Error('Adresse GitHub invalide. Écris par exemple https://github.com/toi/ton-projet ou toi/ton-projet.');
      }
      await updateProject(project.id, {
        goal: goal.trim(),
        context_summary: context.trim(),
        color,
        repo_url: typed === project.repo_url ? typed : ref ? repoUrlOf(ref) : '',
        claude_kit: kit,
      });
      onClose();
      onSaved();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setSaving(false);
    }
  }

  return (
    <ThemedView type="backgroundElement" style={styles.form}>
      <TextField label="Objectif" value={goal} onChangeText={setGoal} multiline style={styles.multiline} />
      <TextField
        label="Contexte pour les IA"
        value={context}
        onChangeText={setContext}
        placeholder="Ce qu’une IA doit savoir avant de travailler sur ce projet : décisions, contraintes, état actuel…"
        multiline
        style={[styles.multiline, styles.tall]}
      />
      <TextField
        label="Dépôt GitHub (facultatif)"
        value={repo}
        onChangeText={setRepo}
        placeholder="https://github.com/toi/ton-projet"
        autoCapitalize="none"
        autoCorrect={false}
        inputMode="url"
      />
      <ColorPicker value={color} onChange={setColor} />
      <View style={styles.kitRow}>
        <View style={styles.flex}>
          <ThemedText type="smallBold">Kit Claude Code</ThemedText>
          <ThemedText type="small" themeColor="textSecondary">
            Sonnet travaille, Opus conseille, sous-agents Haiku et deep-worker. Le pilotage le fait installer dans le
            dépôt.
          </ThemedText>
        </View>
        <Switch
          aria-label="Kit Claude Code"
          value={kit}
          onValueChange={setKit}
          trackColor={{ true: Accent.primary }}
        />
      </View>
      {error && <ThemedText style={styles.error}>{error}</ThemedText>}
      <View style={styles.actions}>
        <Button variant="secondary" label="Annuler" onPress={onClose} />
        <Button label="Enregistrer" onPress={save} loading={saving} />
      </View>
    </ThemedView>
  );
}

function NewPartForm({
  onSubmit,
  onCancel,
}: {
  onSubmit: (title: string, kind: TaskKind) => Promise<void>;
  onCancel: () => void;
}) {
  const [title, setTitle] = useState('');
  const [kind, setKind] = useState<TaskKind>('code');
  const [saving, setSaving] = useState(false);

  async function submit() {
    if (!title.trim()) return;
    setSaving(true);
    await onSubmit(title.trim(), kind);
    setSaving(false);
  }

  return (
    <Animated.View entering={FadeIn.duration(200)}>
      <ThemedView type="backgroundElement" style={styles.form}>
        <TextField
          label="Nom de la partie"
          value={title}
          onChangeText={setTitle}
          onSubmitEditing={submit}
          placeholder="Ex. : écran de connexion"
          maxLength={200}
          autoFocus
        />
        <ThemedText type="label" themeColor="textSecondary">
          Type de travail
        </ThemedText>
        <View style={styles.chips}>
          {TASK_KINDS.map((k) => (
            <Chip key={k} label={LABELS.taskKind[k]} selected={k === kind} onPress={() => setKind(k)} />
          ))}
        </View>
        <View style={styles.actions}>
          <Button variant="secondary" label="Annuler" onPress={onCancel} />
          <Button label="Ajouter" onPress={submit} loading={saving} disabled={!title.trim()} />
        </View>
      </ThemedView>
    </Animated.View>
  );
}

/** Les parties rangées en 4 colonnes : À faire, En cours, À relire, Fini. */
function Board({
  tasks,
  color,
  onMove,
}: {
  tasks: Task[];
  color: string;
  onMove: (task: Task, status: TaskStatus) => void;
}) {
  const { width } = useWindowDimensions();
  const sideBySide = width >= SIDE_BY_SIDE;
  const columns = TASK_STATUSES.map((status) => (
    <Column
      key={status}
      status={status}
      tasks={tasks.filter((t) => t.status === status)}
      color={color}
      onMove={onMove}
      style={sideBySide ? styles.columnFlex : styles.columnFixed}
    />
  ));
  if (sideBySide) return <View style={styles.board}>{columns}</View>;
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      snapToInterval={COLUMN_WIDTH + Spacing.three}
      decelerationRate="fast"
      contentContainerStyle={[styles.board, styles.boardScrolling]}
      style={styles.boardScroll}>
      {columns}
    </ScrollView>
  );
}

const COLUMN_WIDTH = 280;

function Column({
  status,
  tasks,
  color,
  onMove,
  style,
}: {
  status: TaskStatus;
  tasks: Task[];
  color: string;
  onMove: (task: Task, status: TaskStatus) => void;
  style: object;
}) {
  const theme = useTheme();
  const strength = STATUS_STRENGTH[status];
  return (
    <View style={[styles.column, { borderColor: theme.border }, style]}>
      <View style={styles.columnHead}>
        <View
          style={[
            styles.columnDot,
            { borderColor: color, backgroundColor: strength ? color : 'transparent', opacity: strength || 1 },
          ]}
        />
        <ThemedText type="label">{LABELS.taskStatus[status]}</ThemedText>
        <ThemedText type="code" themeColor="textSecondary">
          {tasks.length}
        </ThemedText>
      </View>
      {tasks.length === 0 && (
        <ThemedText type="small" themeColor="textSecondary" style={styles.emptyColumn}>
          {status === 'todo' ? 'Ajoute une partie pour commencer.' : 'Rien ici pour l’instant.'}
        </ThemedText>
      )}
      {tasks.map((task) => (
        <Animated.View key={task.id} layout={LinearTransition.duration(250)} entering={FadeIn.duration(250)}>
          <PartCard task={task} color={color} onMove={onMove} />
        </Animated.View>
      ))}
    </View>
  );
}

function PartCard({ task, color, onMove }: { task: Task; color: string; onMove: (task: Task, status: TaskStatus) => void }) {
  const theme = useTheme();
  const back = previousStatus(task.status);
  const forward = task.status === 'done' ? null : nextStatus(task.status);
  const model = findModel(task.recommended_model_id);
  return (
    <ThemedView type="backgroundElement" style={[styles.card, { borderLeftColor: color }]}>
      <Link href={`/projets/tache/${task.id}`} asChild>
        <Pressable style={({ pressed }) => [styles.cardBody, pressed && styles.pressed]}>
          <ThemedText type="smallBold" style={task.status === 'done' && styles.done}>
            {task.title}
          </ThemedText>
          <ThemedText type="small" themeColor="textSecondary" numberOfLines={1}>
            {LABELS.taskKind[task.kind]}
            {model ? ` · ${model.label}` : ''}
          </ThemedText>
        </Pressable>
      </Link>
      <View style={styles.cardActions}>
        {back ? (
          <Pressable
            role="button"
            aria-label={`Remettre « ${task.title} » dans ${LABELS.taskStatus[back]}`}
            onPress={() => onMove(task, back)}
            style={({ pressed }) => [styles.move, { borderColor: theme.border }, pressed && styles.pressed]}>
            <ThemedText type="small" themeColor="textSecondary">
              ←
            </ThemedText>
          </Pressable>
        ) : (
          <View />
        )}
        {forward && (
          <Pressable
            role="button"
            aria-label={`Passer « ${task.title} » dans ${LABELS.taskStatus[forward]}`}
            onPress={() => onMove(task, forward)}
            style={({ pressed }) => [styles.move, styles.moveForward, { borderColor: theme.border }, pressed && styles.pressed]}>
            <ThemedText type="label" style={{ color: theme.accentText }}>
              {LABELS.taskStatus[forward]} →
            </ThemedText>
          </Pressable>
        )}
      </View>
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, gap: Spacing.one },
  header: { gap: Spacing.three },
  headerRow: { flexDirection: 'row', alignItems: 'flex-start', gap: Spacing.three },
  swatch: { width: 12, alignSelf: 'stretch', borderRadius: Radius.small },
  percent: { alignItems: 'flex-end', gap: Spacing.half },
  headerFoot: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two },
  toolbar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: Spacing.two },
  toolbarActions: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.two },
  form: { padding: Spacing.three, borderRadius: Radius.large, gap: Spacing.two },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.two },
  actions: { flexDirection: 'row', justifyContent: 'flex-end', gap: Spacing.two },
  multiline: { minHeight: 72, paddingTop: Spacing.two, textAlignVertical: 'top' },
  tall: { minHeight: 140 },
  kitRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.three },
  boardScroll: { marginHorizontal: -Spacing.four },
  board: { flexDirection: 'row', alignItems: 'flex-start', gap: Spacing.three },
  column: { gap: Spacing.two, borderTopWidth: 1, paddingTop: Spacing.two },
  columnFlex: { flex: 1, minWidth: 0 },
  columnFixed: { width: COLUMN_WIDTH },
  boardScrolling: { paddingHorizontal: Spacing.four },
  columnHead: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two, minHeight: 28 },
  columnDot: { width: 10, height: 10, borderRadius: 2, borderWidth: 1.5 },
  emptyColumn: { paddingVertical: Spacing.two },
  card: { borderRadius: Radius.medium, borderLeftWidth: 3, padding: Spacing.three, gap: Spacing.two },
  cardBody: { gap: Spacing.half },
  cardActions: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  move: {
    minHeight: 36,
    minWidth: 36,
    paddingHorizontal: Spacing.two,
    borderRadius: Radius.small,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  moveForward: { paddingHorizontal: Spacing.three },
  done: { textDecorationLine: 'line-through', opacity: 0.6 },
  pressed: { opacity: 0.7 },
  error: { color: Accent.danger },
});
