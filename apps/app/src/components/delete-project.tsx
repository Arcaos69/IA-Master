// « Zone sensible » de la fiche d'un projet : suppression définitive, avec une confirmation dans l'application
// (une carte, pas Alert.alert ni window.confirm : ils ne marchent pas partout).
import { canDeleteProject, type Project, type Task } from '@ia-master/core';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Button } from '@/components/ui/button';
import { Accent, Radius, Spacing } from '@/constants/theme';
import { countProjectNotes, deleteProject } from '@/lib/data';
import { errorMessage } from '@/lib/errors';
import { useOpenQuestions } from '@/lib/open-questions';

type Counts = { steps: number | null; ideas: number | null };

function plural(n: number, one: string, many: string): string {
  return `${n} ${n > 1 ? many : one}`;
}

export function DeleteProject({ project, tasks }: { project: Project; tasks: Task[] }) {
  const router = useRouter();
  const { refresh } = useOpenQuestions();
  const check = canDeleteProject(tasks);
  const [confirming, setConfirming] = useState(false);
  const [counts, setCounts] = useState<Counts>({ steps: null, ideas: null });
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function ask() {
    setError(null);
    setConfirming(true);
    setCounts({ steps: null, ideas: null });
    // Les nombres sont un plus : si la lecture échoue, la confirmation reste valable sans eux.
    countProjectNotes(project.id).then(setCounts, () => {});
  }

  async function confirm() {
    setDeleting(true);
    setError(null);
    try {
      await deleteProject(project.id);
    } catch (e) {
      // Rien n'a changé : le projet est toujours là.
      setError(errorMessage(e));
      setDeleting(false);
      return;
    }
    // Les questions du Master de ce projet (et le badge de l'onglet) disparaissent avec lui.
    refresh();
    // replace : le projet supprimé ne reste pas dans l'historique, « retour » ne peut pas y revenir.
    router.replace('/projets');
  }

  const erased = [
    plural(tasks.length, 'chantier', 'chantiers'),
    'la conversation avec le Master',
    counts.steps === null ? 'les prochaines étapes' : plural(counts.steps, 'prochaine étape', 'prochaines étapes'),
    counts.ideas === null ? 'les idées' : plural(counts.ideas, 'idée', 'idées'),
  ];

  return (
    <View style={styles.zone}>
      <ThemedText type="label" style={styles.title}>
        Zone sensible
      </ThemedText>
      {!confirming ? (
        <>
          {!check.allowed && (
            <ThemedText type="small" style={styles.blocked} role="alert">
              {check.reason}
            </ThemedText>
          )}
          <View style={styles.actions}>
            <Button variant="outline" label="Supprimer ce projet" onPress={ask} disabled={!check.allowed} />
          </View>
        </>
      ) : (
        <View style={styles.confirm} accessible role="alert">
          <ThemedText type="smallBold">Supprimer « {project.name} » ? C’est définitif.</ThemedText>
          <ThemedText type="small">Sera effacé :</ThemedText>
          {erased.map((line) => (
            <ThemedText key={line} type="small" themeColor="textSecondary">
              • {line}
            </ThemedText>
          ))}
          <ThemedText type="small">Sera gardé :</ThemedText>
          <ThemedText type="small" themeColor="textSecondary">
            • les discussions libres (elles restent dans l’Atelier, sans projet)
          </ThemedText>
          <ThemedText type="small" themeColor="textSecondary">
            • le dépôt GitHub, qui n’est jamais touché
          </ThemedText>
          {error && <ThemedText style={styles.error}>{error}</ThemedText>}
          <View style={styles.actions}>
            <Button variant="secondary" label="Annuler" onPress={() => setConfirming(false)} disabled={deleting} />
            <Button
              variant="danger"
              label="Supprimer définitivement"
              onPress={confirm}
              loading={deleting}
              disabled={!check.allowed}
            />
          </View>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  zone: {
    gap: Spacing.two,
    padding: Spacing.three,
    borderWidth: 1,
    borderColor: Accent.danger,
    borderRadius: Radius.large,
  },
  title: { color: Accent.danger },
  confirm: { gap: Spacing.one },
  actions: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: Spacing.two, marginTop: Spacing.two },
  blocked: { color: Accent.warning },
  error: { color: Accent.danger },
});
