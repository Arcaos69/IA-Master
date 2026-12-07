import {
  buildTaskPrompt,
  LABELS,
  type AiProvider,
  type Recommendation,
  type Run,
  type Task,
} from '@ia-master/core';
import * as Clipboard from 'expo-clipboard';
import { Link, Stack, useLocalSearchParams } from 'expo-router';
import * as WebBrowser from 'expo-web-browser';
import { useCallback, useState } from 'react';
import { Linking, Platform, Pressable, StyleSheet, View } from 'react-native';

import { Screen } from '@/components/screen';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Button } from '@/components/ui/button';
import { Chip } from '@/components/ui/chip';
import { TextField } from '@/components/ui/text-field';
import { OFFICIAL_APPS } from '@/constants/official-apps';
import { Accent, Spacing } from '@/constants/theme';
import { useAsync } from '@/hooks/use-async';
import {
  getProject,
  getTask,
  listNotes,
  listRuns,
  listTasks,
  rateRun,
  saveManualRun,
  updateTaskStatus,
} from '@/lib/data';
import { loadRecommendationContext, recommendFor } from '@/lib/recommendation';

async function loadTaskBundle(taskId: string) {
  const task = await getTask(taskId);
  const [project, tasks, notes, runs, reco] = await Promise.all([
    getProject(task.project_id),
    listTasks(task.project_id),
    listNotes(task.project_id),
    listRuns(taskId),
    loadRecommendationContext(),
  ]);
  return {
    task,
    project,
    runs,
    prompt: buildTaskPrompt({ project, tasks, notes, task }),
    recommendations: recommendFor(reco, task.kind),
    hasAccounts: reco.hasAccounts,
  };
}

export default function TacheScreen() {
  const { taskId } = useLocalSearchParams<{ taskId: string }>();
  const bundle = useAsync(useCallback(() => loadTaskBundle(taskId), [taskId]));
  const data = bundle.data;

  return (
    <Screen
      title={data?.task.title}
      back={data ? { href: `/projets/${data.project.id}`, label: data.project.name } : undefined}>
      <Stack.Screen options={{ title: data?.task.title ?? 'Tâche' }} />
      {bundle.error && <ThemedText style={styles.error}>{bundle.error}</ThemedText>}
      {data && (
        <>
          <ThemedText themeColor="textSecondary">
            {LABELS.taskKind[data.task.kind]} · {LABELS.taskStatus[data.task.status]}
          </ThemedText>
          {data.task.description ? <ThemedText>{data.task.description}</ThemedText> : null}

          <RecommendationCard recommendations={data.recommendations} hasAccounts={data.hasAccounts} />
          <Gateway prompt={data.prompt} />
          <PasteResult
            key={data.recommendations[0]?.model.id}
            task={data.task}
            prompt={data.prompt}
            suggested={data.recommendations.find((r) => r.route.channel === 'manual')}
            onSaved={bundle.reload}
          />
          <Results task={data.task} runs={data.runs} onChange={bundle.reload} />
        </>
      )}
    </Screen>
  );
}

const ROUTE_HINT: Record<string, string> = {
  subscription_mcp: 'Dans Claude.ai ou Claude Code, demande : « prends la prochaine tâche dans IA Master ».',
  manual: 'Copie la consigne ci-dessous et colle-la dans l’app officielle.',
  api: 'Lancement direct depuis IA Master : arrive avec les clés API.',
};

function RecommendationCard({
  recommendations,
  hasAccounts,
}: {
  recommendations: Recommendation[];
  hasAccounts: boolean;
}) {
  const [first, ...others] = recommendations;
  return (
    <ThemedView type="backgroundElement" style={styles.card}>
      <ThemedText type="smallBold">IA conseillée</ThemedText>
      {first ? (
        <>
          <ThemedText type="subtitle" style={styles.recoTitle}>
            {first.model.label}
          </ThemedText>
          <ThemedText>{first.reason}</ThemedText>
          <ThemedText type="small" themeColor="textSecondary">
            {ROUTE_HINT[first.route.channel]}
          </ThemedText>
          {others.length > 0 && (
            <ThemedText type="small" themeColor="textSecondary">
              Sinon : {others.slice(0, 2).map((r) => r.model.label).join(', ')}.
            </ThemedText>
          )}
        </>
      ) : (
        <ThemedText themeColor="textSecondary">Aucune IA disponible pour ce type de tâche.</ThemedText>
      )}
      {!hasAccounts && (
        <Link href="/reglages">
          <ThemedText type="linkPrimary">Déclare tes abonnements dans Réglages pour des conseils sur mesure →</ThemedText>
        </Link>
      )}
    </ThemedView>
  );
}

/** Canal C : copier la consigne, ouvrir l'app officielle. */
function Gateway({ prompt }: { prompt: string }) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    await Clipboard.setStringAsync(prompt);
    setCopied(true);
    setTimeout(() => setCopied(false), 2500);
  }

  function open(url: string) {
    if (Platform.OS === 'web') Linking.openURL(url);
    else WebBrowser.openBrowserAsync(url);
  }

  return (
    <ThemedView type="backgroundElement" style={styles.card}>
      <ThemedText type="smallBold">Faire faire par une IA</ThemedText>
      <ThemedText type="small" themeColor="textSecondary">
        1. Copie la consigne (contexte du projet compris). 2. Ouvre l’app de ton choix et colle-la. 3. Recolle la
        réponse ci-dessous. Avec Claude, tu peux aussi passer par le connecteur IA Master.
      </ThemedText>
      <View style={styles.row}>
        <Button label={copied ? 'Consigne copiée' : 'Copier la consigne'} onPress={copy} />
        {OFFICIAL_APPS.map((app) => (
          <Button key={app.provider} variant="secondary" label={`Ouvrir ${app.label}`} onPress={() => open(app.url)} />
        ))}
      </View>
    </ThemedView>
  );
}

function PasteResult({
  task,
  prompt,
  suggested,
  onSaved,
}: {
  task: Task;
  prompt: string;
  suggested?: Recommendation;
  onSaved: () => void;
}) {
  const [provider, setProvider] = useState<AiProvider>(suggested?.model.provider ?? 'google');
  const [model, setModel] = useState(suggested?.model.id ?? 'gemini');
  const [output, setOutput] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    setSaving(true);
    setError(null);
    try {
      await saveManualRun({ task, provider, modelId: model.trim(), prompt, output: output.trim() });
      setOutput('');
      onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  }

  return (
    <View style={styles.section}>
      <ThemedText type="smallBold">Coller la réponse</ThemedText>
      <View style={styles.row}>
        {OFFICIAL_APPS.map((app) => (
          <Chip
            key={app.provider}
            label={app.label}
            selected={provider === app.provider}
            onPress={() => {
              setProvider(app.provider);
              setModel(app.defaultModel);
            }}
          />
        ))}
        <Chip label="Autre" selected={provider === 'other'} onPress={() => setProvider('other')} />
      </View>
      <TextField label="Modèle utilisé" value={model} onChangeText={setModel} placeholder="ex. gemini-pro, claude-opus" />
      <TextField
        label="Réponse de l’IA"
        value={output}
        onChangeText={setOutput}
        multiline
        style={styles.tall}
        placeholder="Colle ici la réponse complète"
      />
      {error && <ThemedText style={styles.error}>{error}</ThemedText>}
      <View style={styles.actions}>
        <Button label="Enregistrer le résultat" onPress={save} loading={saving} disabled={!output.trim() || !model.trim()} />
      </View>
    </View>
  );
}

function Results({ task, runs, onChange }: { task: Task; runs: Run[]; onChange: () => void }) {
  if (runs.length === 0) return null;
  return (
    <View style={styles.section}>
      <ThemedText type="smallBold">Résultats · {runs.length}</ThemedText>
      {task.status === 'review' && (
        <View style={styles.actionsStart}>
          <Button label="Valider la tâche" onPress={() => updateTaskStatus(task.id, 'done').then(onChange)} />
        </View>
      )}
      {runs.map((run) => (
        <RunCard key={run.id} run={run} onChange={onChange} />
      ))}
    </View>
  );
}

const PREVIEW = 600;

function RunCard({ run, onChange }: { run: Run; onChange: () => void }) {
  const [expanded, setExpanded] = useState(false);
  const long = run.output.length > PREVIEW;
  const date = new Date(run.created_at).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' });

  function rate(value: -1 | 1) {
    rateRun(run.id, run.rating === value ? null : value).then(onChange);
  }

  return (
    <ThemedView type="backgroundElement" style={styles.card}>
      <ThemedText type="small" themeColor="textSecondary">
        {run.model_id} · {LABELS.workChannel[run.channel]} · {date}
      </ThemedText>
      <ThemedText selectable>{expanded || !long ? run.output : `${run.output.slice(0, PREVIEW)}…`}</ThemedText>
      <View style={styles.row}>
        {long && (
          <Pressable role="button" onPress={() => setExpanded(!expanded)} hitSlop={8}>
            <ThemedText type="linkPrimary">{expanded ? 'Réduire' : 'Tout afficher'}</ThemedText>
          </Pressable>
        )}
        <View style={styles.spacer} />
        <Chip label="👍 Utile" selected={run.rating === 1} onPress={() => rate(1)} aria-label="Résultat utile" />
        <Chip label="👎 Décevant" selected={run.rating === -1} onPress={() => rate(-1)} aria-label="Résultat décevant" />
      </View>
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  card: { padding: Spacing.three, borderRadius: Spacing.three, gap: Spacing.two },
  section: { gap: Spacing.two },
  row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: Spacing.two },
  actions: { flexDirection: 'row', justifyContent: 'flex-end' },
  actionsStart: { flexDirection: 'row' },
  spacer: { flex: 1 },
  tall: { minHeight: 160, paddingTop: Spacing.two, textAlignVertical: 'top' },
  recoTitle: { fontSize: 24, lineHeight: 32 },
  error: { color: Accent.danger },
});
