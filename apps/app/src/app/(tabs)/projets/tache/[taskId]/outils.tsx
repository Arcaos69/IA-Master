import { errorMessage } from '@/lib/errors';
import {
  buildTaskPrompt,
  recommend,
  LABELS,
  type AiProvider,
  type Recommendation,
  type Run,
  type Task,
} from '@ia-master/core';
import * as Clipboard from 'expo-clipboard';
import { Link, Stack, useLocalSearchParams, useRouter } from 'expo-router';
import * as WebBrowser from 'expo-web-browser';
import { useCallback, useEffect, useState } from 'react';
import { Linking, Platform, StyleSheet, View } from 'react-native';

import { Screen } from '@/components/screen';
import { StartChatButton } from '@/components/start-chat-button';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { AsyncButton, Button } from '@/components/ui/button';
import { Chip } from '@/components/ui/chip';
import { Skeleton } from '@/components/ui/skeleton';
import { TextField } from '@/components/ui/text-field';
import { Touchable } from '@/components/ui/touchable';
import { OFFICIAL_APPS } from '@/constants/official-apps';
import { Accent, LinkTap, Spacing, Radius, Tap } from '@/constants/theme';
import { useAsync } from '@/hooks/use-async';
import { useOptimisticSave } from '@/hooks/use-optimistic-save';
import {
  deleteTask,
  getProject,
  getTask,
  listNotes,
  listRuns,
  listTasks,
  rateRun,
  runTaskViaApi,
  saveManualRun,
} from '@/lib/data';
import { finishChantier } from '@/lib/chantiers';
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
    apiOptions: recommend({ kind: task.kind, channels: ['api'], feedback: reco.feedback[task.kind] }, reco.access),
    hasAccounts: reco.hasAccounts,
  };
}

export default function TacheScreen() {
  const { taskId } = useLocalSearchParams<{ taskId: string }>();
  const bundle = useAsync(useCallback(() => loadTaskBundle(taskId), [taskId]), `outils:${taskId}`);
  const data = bundle.data;

  return (
    <Screen
      title={data ? `${data.task.title} : autres façons de travailler` : undefined}
      back={data ? { href: `/projets/tache/${data.task.id}`, label: 'Retour à la partie' } : undefined}>
      <Stack.Screen options={{ title: 'Autres façons de travailler' }} />
      {bundle.error && <ThemedText style={styles.error}>{bundle.error}</ThemedText>}
      {!data && !bundle.error && <Skeleton count={3} height={160} />}
      {data && (
        <>
          <ThemedText themeColor="textSecondary">
            {LABELS.taskKind[data.task.kind]} · {LABELS.taskStatus[data.task.status]}
          </ThemedText>
          {data.task.description ? <ThemedText>{data.task.description}</ThemedText> : null}

          <RecommendationCard
            recommendations={data.recommendations}
            hasAccounts={data.hasAccounts}
            taskId={data.task.id}
          />
          {data.apiOptions.length > 0 && (
            <LaunchViaApi task={data.task} options={data.apiOptions} onDone={bundle.reload} />
          )}
          <Gateway prompt={data.prompt} />
          <PasteResult
            key={data.recommendations[0]?.model.id}
            task={data.task}
            prompt={data.prompt}
            suggested={data.recommendations[0]}
            onSaved={bundle.reload}
          />
          <Results task={data.task} runs={data.runs} onChange={bundle.reload} />
          <DeletePart taskId={data.task.id} projectId={data.project.id} />
        </>
      )}
    </Screen>
  );
}

/** Suppression en deux temps : un premier appui demande confirmation. */
function DeletePart({ taskId, projectId }: { taskId: string; projectId: string }) {
  const router = useRouter();
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function remove() {
    try {
      await deleteTask(taskId);
      router.replace(`/projets/${projectId}`);
    } catch (e) {
      setError(errorMessage(e));
    }
  }
  return (
    <View style={styles.deleteRow}>
      {error && <ThemedText style={styles.error}>{error}</ThemedText>}
      {confirm ? (
        <>
          <ThemedText type="small" themeColor="textSecondary">
            Supprimer cette partie et ses résultats ?
          </ThemedText>
          <Button variant="secondary" label="Annuler" onPress={() => setConfirm(false)} />
          <AsyncButton variant="outline" label="Supprimer" onPress={remove} />
        </>
      ) : (
        <Button variant="secondary" label="Supprimer cette partie" onPress={() => setConfirm(true)} />
      )}
    </View>
  );
}

const ROUTE_HINT: Record<string, string> = {
  local_engine: 'Clique « Discuter » : la réponse s’écrit ici, avec ton abonnement, via le moteur sur ton PC.',
  subscription_mcp: 'Dans Claude.ai ou Claude Code, demande : « prends la prochaine tâche dans IA Master ».',
  manual: 'Copie la consigne ci-dessous et colle-la dans l’app officielle.',
  api: 'Utilise « Lancer directement » ci-dessous : la réponse arrive ici.',
};

function RecommendationCard({
  recommendations,
  hasAccounts,
  taskId,
}: {
  recommendations: Recommendation[];
  hasAccounts: boolean;
  taskId: string;
}) {
  const viaEngine = recommendations.find((r) => r.route.channel === 'local_engine');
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
          <View style={styles.row}>
            <StartChatButton
              variant={viaEngine ? 'primary' : 'secondary'}
              label={viaEngine ? `Discuter avec ${viaEngine.model.label}` : 'Discuter de cette partie'}
              taskId={taskId}
              modelId={viaEngine?.model.id}
            />
          </View>
        </>
      ) : (
        <ThemedText themeColor="textSecondary">Aucune IA disponible pour ce type de travail.</ThemedText>
      )}
      {!hasAccounts && (
        <Link href="/reglages/serveur" withAnchor style={LinkTap}>
          <ThemedText type="linkPrimary">Déclare tes abonnements dans Réglages pour des conseils sur mesure →</ThemedText>
        </Link>
      )}
    </ThemedView>
  );
}

/** Canal B : lancement direct par API, avec les clés enregistrées. */
function LaunchViaApi({ task, options, onDone }: { task: Task; options: Recommendation[]; onDone: () => void }) {
  const [running, setRunning] = useState<string | null>(null);
  const [message, setMessage] = useState<{ error: boolean; text: string } | null>(null);

  async function launch(option: Recommendation) {
    setRunning(option.model.id);
    setMessage(null);
    try {
      const { cost_usd } = await runTaskViaApi(task.id, option.model.id);
      setMessage({ error: false, text: cost_usd > 0 ? `Terminé. Coût estimé : ${cost_usd.toFixed(3)} $.` : 'Terminé.' });
      onDone();
    } catch (e) {
      setMessage({ error: true, text: errorMessage(e) });
    } finally {
      setRunning(null);
    }
  }

  return (
    <ThemedView type="backgroundElement" style={styles.card}>
      <ThemedText type="smallBold">Lancer directement</ThemedText>
      <ThemedText type="small" themeColor="textSecondary">
        IA Master envoie la consigne avec ta clé API et enregistre la réponse. Cela peut prendre une minute.
      </ThemedText>
      <View style={styles.row}>
        {options.slice(0, 3).map((o, i) => (
          <Button
            key={o.model.id}
            variant={i === 0 ? 'primary' : 'secondary'}
            label={`${o.model.label}${o.route.cost === 'paid' ? ' (payant)' : ' (gratuit)'}`}
            onPress={() => launch(o)}
            loading={running === o.model.id}
            disabled={running !== null}
          />
        ))}
      </View>
      {message && <ThemedText style={message.error ? styles.error : undefined}>{message.text}</ThemedText>}
    </ThemedView>
  );
}

/** Canal C : copier la consigne, ouvrir l'app officielle. */
function Gateway({ prompt }: { prompt: string }) {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2500);
    return () => clearTimeout(timer);
  }, [copied]);

  async function copy() {
    await Clipboard.setStringAsync(prompt);
    setCopied(true);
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
      setError(errorMessage(e));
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
  const [error, setError] = useState<string | null>(null);
  if (runs.length === 0) return null;
  return (
    <View style={styles.section}>
      <ThemedText type="smallBold">Résultats · {runs.length}</ThemedText>
      {task.run_state === 'draft' && (
        <View style={styles.actionsStart}>
          <AsyncButton
            label="Marquer terminé"
            onPress={() => {
              setError(null);
              return finishChantier(task)
                .then(onChange)
                .catch((e) => setError(errorMessage(e)));
            }}
          />
        </View>
      )}
      {error && <ThemedText style={styles.error}>{error}</ThemedText>}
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

  // La note s'affiche dès l'appui et revient en arrière si la base la refuse.
  const rating = useOptimisticSave<number | null>(run.rating);

  function rate(value: -1 | 1) {
    const next = rating.value === value ? null : value;
    rating.save(next, () => rateRun(run.id, next).then(onChange));
  }

  return (
    <ThemedView type="backgroundElement" style={styles.card}>
      <ThemedText type="small" themeColor="textSecondary">
        {run.model_id} · {LABELS.workChannel[run.channel]} · {date}
      </ThemedText>
      <ThemedText selectable>{expanded || !long ? run.output : `${run.output.slice(0, PREVIEW)}…`}</ThemedText>
      <View style={styles.row}>
        {long && (
          <Touchable role="button" onPress={() => setExpanded(!expanded)} style={Tap}>
            <ThemedText type="linkPrimary">{expanded ? 'Réduire' : 'Tout afficher'}</ThemedText>
          </Touchable>
        )}
        <View style={styles.spacer} />
        <Chip label="👍 Utile" selected={rating.value === 1} onPress={() => rate(1)} aria-label="Résultat utile" />
        <Chip label="👎 Décevant" selected={rating.value === -1} onPress={() => rate(-1)} aria-label="Résultat décevant" />
      </View>
      {rating.error && (
        <ThemedText type="small" style={styles.error} aria-live="polite">
          Note non enregistrée : {rating.error}
        </ThemedText>
      )}
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  card: { padding: Spacing.three, borderRadius: Radius.large, gap: Spacing.two },
  section: { gap: Spacing.two },
  row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: Spacing.two },
  actions: { flexDirection: 'row', justifyContent: 'flex-end' },
  actionsStart: { flexDirection: 'row' },
  spacer: { flex: 1 },
  tall: { minHeight: 160, paddingTop: Spacing.two, textAlignVertical: 'top' },
  recoTitle: { fontSize: 24, lineHeight: 32 },
  error: { color: Accent.danger },
  deleteRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: Spacing.two },
});
