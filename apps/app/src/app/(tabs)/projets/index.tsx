import { errorMessage } from '@/lib/errors';
import { Link, Stack } from 'expo-router';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { Screen } from '@/components/screen';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Button } from '@/components/ui/button';
import { TextField } from '@/components/ui/text-field';
import { Accent, Spacing, Radius } from '@/constants/theme';
import { useAsync } from '@/hooks/use-async';
import { createProject, listProjects } from '@/lib/data';

export default function ProjetsScreen() {
  const projects = useAsync(listProjects);
  const [creating, setCreating] = useState(false);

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
            Crée un projet, découpe-le en tâches, et IA Master te dira quelle IA utiliser pour chacune.
          </ThemedText>
        </ThemedView>
      )}

      <View style={styles.list}>
        {projects.data?.map((project) => (
          <Link key={project.id} href={`/projets/${project.id}`} asChild>
            <Pressable style={({ pressed }) => pressed && styles.pressed}>
              <ThemedView type="backgroundElement" style={styles.card}>
                <ThemedText type="smallBold" style={styles.cardTitle}>
                  {project.name}
                </ThemedText>
                {project.goal ? (
                  <ThemedText type="small" themeColor="textSecondary" numberOfLines={2}>
                    {project.goal}
                  </ThemedText>
                ) : null}
                <ThemedText type="small" themeColor="textSecondary">
                  {project.totalTasks === 0
                    ? 'Aucune tâche'
                    : `${project.openTasks} tâche${project.openTasks > 1 ? 's' : ''} ouverte${project.openTasks > 1 ? 's' : ''} sur ${project.totalTasks}`}
                </ThemedText>
              </ThemedView>
            </Pressable>
          </Link>
        ))}
      </View>
    </Screen>
  );
}

function NewProjectForm({ onCancel, onCreated }: { onCancel: () => void; onCreated: () => void }) {
  const [name, setName] = useState('');
  const [goal, setGoal] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    setSaving(true);
    setError(null);
    try {
      await createProject({ name: name.trim(), goal: goal.trim() });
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
  card: { padding: Spacing.three, borderRadius: Radius.large, gap: Spacing.one },
  cardTitle: { fontSize: 16 },
  pressed: { opacity: 0.7 },
  empty: { padding: Spacing.four, borderRadius: Radius.large, gap: Spacing.two },
  form: { padding: Spacing.three, borderRadius: Radius.large, gap: Spacing.three },
  formActions: { flexDirection: 'row', justifyContent: 'flex-end', gap: Spacing.two },
  multiline: { minHeight: 88, paddingTop: Spacing.two, textAlignVertical: 'top' },
  error: { color: Accent.danger },
});
