import { errorMessage } from '@/lib/errors';
import { Link, Stack, useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import Animated, { FadeInDown } from 'react-native-reanimated';

import { Screen } from '@/components/screen';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Button } from '@/components/ui/button';
import { ColorPicker } from '@/components/ui/color-picker';
import { StatusBar } from '@/components/ui/status-bar';
import { TextField } from '@/components/ui/text-field';
import { Accent, ProjectColors, projectColor, Radius, Spacing } from '@/constants/theme';
import { useAsync } from '@/hooks/use-async';
import { createProject, listProjects } from '@/lib/data';
import { useOpenQuestions } from '@/lib/open-questions';

export default function ProjetsScreen() {
  const projects = useAsync(listProjects);
  // Retour sur la liste (après une suppression, par exemple) : on la relit.
  const reloadProjects = projects.reload;
  useFocusEffect(
    useCallback(() => {
      reloadProjects();
    }, [reloadProjects]),
  );
  const [creating, setCreating] = useState(false);
  const { questions } = useOpenQuestions();
  const waiting = new Set(questions.map((q) => q.project_id));

  return (
    <Screen title="Projets">
      <Stack.Screen options={{ title: 'Projets' }} />

      {creating ? (
        <NewProjectForm
          onCancel={() => setCreating(false)}
          onCreated={() => {
            setCreating(false);
            projects.reload();
          }}
        />
      ) : (
        <View style={styles.toolbar}>
          <Button label="Nouveau projet" onPress={() => setCreating(true)} />
        </View>
      )}

      {projects.error && <ThemedText style={styles.error}>{projects.error}</ThemedText>}

      {projects.data?.length === 0 && !creating && (
        <ThemedView type="backgroundElement" style={styles.empty}>
          <ThemedText type="smallBold">Aucun projet pour l’instant</ThemedText>
          <ThemedText type="small" themeColor="textSecondary">
            Crée un projet : tu ouvres sa conversation avec le Master, qui découpe le travail en chantiers, lance Claude Code, relit et fusionne tout seul.
          </ThemedText>
        </ThemedView>
      )}

      <View style={styles.list}>
        {projects.data?.map((project, i) => {
          const color = projectColor(project.color);
          const done = project.byStatus.done;
          const percent = project.totalTasks ? Math.round((done / project.totalTasks) * 100) : 0;
          return (
            <Animated.View key={project.id} entering={FadeInDown.delay(60 * i).duration(300)}>
              <Link href={`/projets/${project.id}`} asChild>
                <Pressable style={({ pressed }) => pressed && styles.pressed}>
                  <ThemedView type="backgroundElement" style={[styles.card, { borderTopColor: color }]}>
                    <View style={styles.cardHead}>
                      <View style={styles.flex}>
                        <ThemedText type="heading" numberOfLines={1}>
                          {project.name}
                        </ThemedText>
                        {project.goal ? (
                          <ThemedText type="small" themeColor="textSecondary" numberOfLines={2}>
                            {project.goal}
                          </ThemedText>
                        ) : null}
                      </View>
                      <ThemedText type="figure" style={{ color }}>
                        {project.totalTasks ? `${percent}%` : '—'}
                      </ThemedText>
                    </View>
                    {waiting.has(project.id) && (
                      <View style={styles.waiting}>
                        <ThemedText type="label" style={styles.waitingText}>
                          Attend ta réponse
                        </ThemedText>
                      </View>
                    )}
                    <StatusBar counts={project.byStatus} color={color} />
                    <ThemedText type="code" themeColor="textSecondary">
                      {project.totalTasks === 0
                        ? 'Aucun chantier'
                        : [
                            project.byStatus.in_progress && `${project.byStatus.in_progress} en cours`,
                            project.byStatus.review && `${project.byStatus.review} à toi de jouer`,
                            `${done}/${project.totalTasks} terminés`,
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                    </ThemedText>
                  </ThemedView>
                </Pressable>
              </Link>
            </Animated.View>
          );
        })}
      </View>
    </Screen>
  );
}

function NewProjectForm({ onCancel, onCreated }: { onCancel: () => void; onCreated: () => void }) {
  const [name, setName] = useState('');
  const [goal, setGoal] = useState('');
  const [color, setColor] = useState<string>(ProjectColors[0].id);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    setSaving(true);
    setError(null);
    try {
      await createProject({ name: name.trim(), goal: goal.trim(), color });
      onCreated();
    } catch (e) {
      setError(errorMessage(e));
      setSaving(false);
    }
  }

  return (
    <ThemedView type="backgroundElement" style={styles.form}>
      <TextField label="Nom du projet" value={name} onChangeText={setName} autoFocus maxLength={120} />
      <TextField
        label="Objectif"
        value={goal}
        onChangeText={setGoal}
        placeholder="Ce que ce projet doit produire, en une ou deux phrases"
        multiline
        style={styles.multiline}
      />
      <ColorPicker value={color} onChange={setColor} />
      {error && <ThemedText style={styles.error}>{error}</ThemedText>}
      <View style={styles.formActions}>
        <Button variant="secondary" label="Annuler" onPress={onCancel} />
        <Button label="Créer" onPress={submit} loading={saving} disabled={!name.trim()} />
      </View>
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  toolbar: { flexDirection: 'row', justifyContent: 'flex-end' },
  list: { gap: Spacing.three },
  card: { padding: Spacing.three, borderRadius: Radius.large, gap: Spacing.two, borderTopWidth: 4 },
  cardHead: { flexDirection: 'row', alignItems: 'flex-start', gap: Spacing.three },
  flex: { flex: 1, gap: Spacing.half },
  pressed: { opacity: 0.7 },
  waiting: {
    alignSelf: 'flex-start',
    paddingHorizontal: Spacing.two,
    paddingVertical: Spacing.one,
    borderRadius: Radius.small,
    backgroundColor: Accent.primary,
  },
  waitingText: { color: Accent.onPrimary },
  empty: { padding: Spacing.four, borderRadius: Radius.large, gap: Spacing.two },
  form: { padding: Spacing.three, borderRadius: Radius.large, gap: Spacing.three },
  formActions: { flexDirection: 'row', justifyContent: 'flex-end', gap: Spacing.two },
  multiline: { minHeight: 88, paddingTop: Spacing.two, textAlignVertical: 'top' },
  error: { color: Accent.danger },
});
