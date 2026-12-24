// Les infos utiles d'un projet, à côté de la conversation du Master : avancement, chantiers, réglages du Master
// (fusion automatique, kit Claude Code), prochaines étapes, GitHub.
import {
  isArchived,
  isFinished,
  kitInstallPrompt,
  parseRepoFullName,
  parseRepoUrl,
  repoUrlOf,
  TASK_STATUSES,
  type Project,
  type Task,
  type TaskStatus,
} from '@ia-master/core';
import * as Clipboard from 'expo-clipboard';
import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Switch, View } from 'react-native';

import { ChantierRow } from '@/components/chantier-parts';
import { DeleteProject } from '@/components/delete-project';
import { HistoryLink } from '@/components/history-link';
import { Ideas } from '@/components/ideas';
import { NextSteps } from '@/components/next-steps';
import { ProjectGithub } from '@/components/project-github';
import { StartChatButton } from '@/components/start-chat-button';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Button } from '@/components/ui/button';
import { Collapsible } from '@/components/ui/collapsible';
import { ColorPicker } from '@/components/ui/color-picker';
import { StatusBar } from '@/components/ui/status-bar';
import { TextField } from '@/components/ui/text-field';
import { Accent, projectColor, Radius, Spacing, Tap } from '@/constants/theme';
import { useScreenActive } from '@/hooks/use-screen-active';
import { useTheme } from '@/hooks/use-theme';
import { updateProject } from '@/lib/data';
import { errorMessage } from '@/lib/errors';

/** Nombre de chantiers dans chaque statut (le statut suit l'état : voir statusFor dans le paquet core). */
export function countByStatus(tasks: readonly Pick<Task, 'status'>[]): Record<TaskStatus, number> {
  return Object.fromEntries(TASK_STATUSES.map((s) => [s, tasks.filter((t) => t.status === s).length])) as Record<TaskStatus, number>;
}

export function ProjectPanel({
  project,
  tasks,
  onProjectChanged,
}: {
  project: Project;
  tasks: Task[];
  /** Le projet a changé (réglage, dépôt, texte) : l'écran relit le projet et le contexte du Master. */
  onProjectChanged: () => void;
}) {
  const color = projectColor(project.color);
  const [editing, setEditing] = useState(false);
  return (
    <View style={styles.panel}>
      {editing ? (
        <EditProject project={project} tasks={tasks} onClose={() => setEditing(false)} onSaved={onProjectChanged} />
      ) : (
        <ProjectHeader project={project} tasks={tasks} onEdit={() => setEditing(true)} />
      )}
      <ChantiersCard projectId={project.id} tasks={tasks} color={color} />
      <MasterSettings project={project} onChanged={onProjectChanged} />
      <NextSteps projectId={project.id} color={color} />
      <Ideas projectId={project.id} color={color} />
      <ProjectGithub projectId={project.id} repoUrl={project.repo_url} color={color} onRepoChanged={onProjectChanged} />
      <Collapsible title="Contexte transmis aux IA">
        <ThemedText type="small" themeColor={project.context_summary ? 'text' : 'textSecondary'}>
          {project.context_summary || 'Vide. Ce résumé est transmis à chaque IA qui travaille sur le projet.'}
        </ThemedText>
      </Collapsible>
      <View style={styles.actions}>
        <StartChatButton variant="outline" label="Discussion libre sur ce projet" projectId={project.id} />
      </View>
    </View>
  );
}

function ProjectHeader({ project, tasks, onEdit }: { project: Project; tasks: Task[]; onEdit: () => void }) {
  const color = projectColor(project.color);
  const counts = countByStatus(tasks);
  const total = tasks.length;
  const percent = total ? Math.round((counts.done / total) * 100) : 0;
  return (
    <View style={styles.header}>
      <View style={styles.headerRow}>
        <View style={[styles.swatch, { backgroundColor: color }]} />
        <View style={styles.flex}>
          <ThemedText type="heading">{project.name}</ThemedText>
          {project.goal ? <ThemedText themeColor="textSecondary">{project.goal}</ThemedText> : null}
        </View>
        <View style={styles.percent}>
          <ThemedText type="figure" style={{ color }}>
            {total ? `${percent}%` : '—'}
          </ThemedText>
          <ThemedText type="label" themeColor="textSecondary">
            {counts.done}/{total} finis
          </ThemedText>
        </View>
      </View>
      <StatusBar counts={counts} color={color} height={10} />
      <View style={styles.actions}>
        <Button variant="secondary" label="Modifier le projet" onPress={onEdit} />
      </View>
    </View>
  );
}

/** Liste compacte : état de chaque chantier et lien de sa PR. Les chantiers terminés se replient, les vieux ne restent que dans l'Historique. */
function ChantiersCard({ projectId, tasks, color }: { projectId: string; tasks: Task[]; color: string }) {
  const theme = useTheme();
  const [showAll, setShowAll] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const active = useScreenActive();
  useEffect(() => {
    if (!active) return;
    const first = setTimeout(() => setNow(Date.now()), 0);
    const tick = setInterval(() => setNow(Date.now()), 60_000);
    return () => {
      clearTimeout(first);
      clearInterval(tick);
    };
  }, [active]);
  const recent = tasks.filter((t) => !isArchived(t, now));
  // Le nombre du lien est celui de la page Historique : tous les terminés.
  const finished = tasks.filter((t) => isFinished(t.run_state)).length;
  const open = recent.filter((t) => !isFinished(t.run_state));
  const done = recent.filter((t) => isFinished(t.run_state));
  const shown = showAll ? done : done.slice(0, 3);
  return (
    <ThemedView type="backgroundElement" style={[styles.card, { borderColor: theme.border }]}>
      <View style={styles.cardHead}>
        <View style={[styles.pin, { backgroundColor: color }]} />
        <ThemedText type="label">Chantiers</ThemedText>
        <ThemedText type="code" themeColor="textSecondary">
          {recent.length || ''}
        </ThemedText>
      </View>
      {tasks.length === 0 ? (
        <ThemedText type="small" themeColor="textSecondary">
          Aucun chantier pour l’instant. Dis au Master ce que tu veux : il découpe le travail et lance Claude Code tout
          seul.
        </ThemedText>
      ) : recent.length === 0 ? (
        <ThemedText type="small" themeColor="textSecondary">
          Aucun chantier récent : les anciens sont rangés dans l’Historique.
        </ThemedText>
      ) : (
        <View>
          {open.map((t) => (
            <ChantierRow key={t.id} task={t} />
          ))}
          {shown.map((t) => (
            <ChantierRow key={t.id} task={t} />
          ))}
        </View>
      )}
      {done.length > 3 && (
        <Pressable
          role="button"
          aria-label={showAll ? 'Replier les chantiers terminés' : `Afficher les ${done.length} chantiers terminés`}
          onPress={() => setShowAll((v) => !v)}
          style={styles.more}>
          <ThemedText type="small" style={{ color: theme.accentText }}>
            {showAll ? 'Replier les terminés' : `Voir les ${done.length} terminés`}
          </ThemedText>
        </Pressable>
      )}
      {finished > 0 && <HistoryLink count={finished} projectId={projectId} />}
    </ThemedView>
  );
}

/** Deux interrupteurs qui s'appliquent tout de suite : fusion automatique des PR et kit Claude Code. */
function MasterSettings({ project, onChanged }: { project: Project; onChanged: () => void }) {
  const theme = useTheme();
  const [values, setValues] = useState({ auto_merge: project.auto_merge, claude_kit: project.claude_kit });
  const [error, setError] = useState<string | null>(null);
  // Le projet affiché peut venir de l'appareil : les interrupteurs suivent la lecture fraîche quand elle arrive.
  const [source, setSource] = useState(project);
  if (source.auto_merge !== project.auto_merge || source.claude_kit !== project.claude_kit) {
    setSource(project);
    setValues({ auto_merge: project.auto_merge, claude_kit: project.claude_kit });
  }

  async function toggle(key: 'auto_merge' | 'claude_kit', value: boolean) {
    setError(null);
    setValues((v) => ({ ...v, [key]: value }));
    try {
      await updateProject(project.id, { [key]: value });
      onChanged();
    } catch (e) {
      setValues((v) => ({ ...v, [key]: !value }));
      setError(errorMessage(e));
    }
  }

  return (
    <ThemedView type="backgroundElement" style={[styles.card, { borderColor: theme.border }]}>
      <ThemedText type="label">Réglages du Master</ThemedText>
      <View style={styles.switchRow}>
        {/* L'interrupteur est petit : toucher son texte le bascule aussi. */}
        <Pressable accessible={false} focusable={false} onPress={() => toggle('auto_merge', !values.auto_merge)} style={styles.flex}>
          <ThemedText type="smallBold">Fusion automatique</ThemedText>
          <ThemedText type="small" themeColor="textSecondary">
            {values.auto_merge
              ? 'Le Master fusionne lui-même une PR quand il l’a relue et que tous les tests sont réussis.'
              : 'Coupée : le Master ne fusionne rien, c’est toi qui fusionnes depuis la page d’un chantier.'}
          </ThemedText>
        </Pressable>
        <Switch
          aria-label="Fusion automatique"
          value={values.auto_merge}
          onValueChange={(v) => toggle('auto_merge', v)}
          trackColor={{ true: Accent.primary }}
        />
      </View>
      <View style={styles.switchRow}>
        <Pressable accessible={false} focusable={false} onPress={() => toggle('claude_kit', !values.claude_kit)} style={styles.flex}>
          <ThemedText type="smallBold">Kit Claude Code</ThemedText>
          <ThemedText type="small" themeColor="textSecondary">
            Installe les réglages Claude Code d’Antoine dans chaque chantier. Sonnet travaille seul ; Opus vient en renfort si ça bloque.
          </ThemedText>
        </Pressable>
        <Switch
          aria-label="Kit Claude Code"
          value={values.claude_kit}
          onValueChange={(v) => toggle('claude_kit', v)}
          trackColor={{ true: Accent.primary }}
        />
      </View>
      {values.claude_kit && <CopyKitButton />}
      {error && <ThemedText style={styles.error}>{error}</ThemedText>}
    </ThemedView>
  );
}

/** Copie le prompt qui installe le kit Claude Code dans un dépôt (pour l'utiliser aussi en dehors d'IA Master). */
function CopyKitButton() {
  const [copied, setCopied] = useState(false);
  return (
    <View style={styles.actions}>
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
    </View>
  );
}

function EditProject({
  project,
  tasks,
  onClose,
  onSaved,
}: {
  project: Project;
  tasks: Task[];
  onClose: () => void;
  onSaved: () => void;
}) {
  // Un champ non modifié (null) suit le projet : une valeur ancienne n'écrase jamais une plus récente.
  const [goalDraft, setGoal] = useState<string | null>(null);
  const [contextDraft, setContext] = useState<string | null>(null);
  const [colorDraft, setColor] = useState<string | null>(null);
  const [repoDraft, setRepo] = useState<string | null>(null);
  const goal = goalDraft ?? project.goal;
  const context = contextDraft ?? project.context_summary;
  const color = colorDraft ?? project.color;
  const repo = repoDraft ?? project.repo_url;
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
      {error && <ThemedText style={styles.error}>{error}</ThemedText>}
      <View style={styles.formActions}>
        <Button variant="secondary" label="Annuler" onPress={onClose} />
        <Button label="Enregistrer" onPress={save} loading={saving} />
      </View>
      <DeleteProject project={project} tasks={tasks} />
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  panel: { gap: Spacing.three },
  flex: { flex: 1, minWidth: 0, gap: Spacing.one },
  header: { gap: Spacing.three },
  headerRow: { flexDirection: 'row', alignItems: 'flex-start', gap: Spacing.three },
  swatch: { width: 12, alignSelf: 'stretch', borderRadius: Radius.small },
  percent: { alignItems: 'flex-end', gap: Spacing.half },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.two },
  card: { borderRadius: Radius.large, padding: Spacing.three, gap: Spacing.two, borderWidth: 1 },
  cardHead: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two },
  pin: { width: 10, height: 10, borderRadius: 2 },
  more: Tap,
  switchRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.three },
  form: { padding: Spacing.three, borderRadius: Radius.large, gap: Spacing.two },
  formActions: { flexDirection: 'row', justifyContent: 'flex-end', gap: Spacing.two },
  multiline: { minHeight: 72, paddingTop: Spacing.two, textAlignVertical: 'top' },
  tall: { minHeight: 140 },
  error: { color: Accent.danger },
});
