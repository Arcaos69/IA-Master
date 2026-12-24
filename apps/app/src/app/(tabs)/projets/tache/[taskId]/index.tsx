import {
  autoMessageBody,
  type Chat,
  type ChantierAction,
  chantierActions,
  chantierTone,
  chatEffortFor,
  isFinished,
  PILOT_ACTIONS,
  PILOT_EFFORT,
  PILOT_MODEL,
  type Project,
  type Task,
  workerAiLabel,
} from '@ia-master/core';
import { Link, Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import { Platform, StyleSheet, View } from 'react-native';

import { ChatView } from '@/components/chat-view';
import { Fold, StatePill, toneLook } from '@/components/chantier-parts';
import { Screen } from '@/components/screen';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Button } from '@/components/ui/button';
import { ConfirmDelete } from '@/components/ui/confirm-delete';
import { Skeleton } from '@/components/ui/skeleton';
import { Touchable } from '@/components/ui/touchable';
import { Accent, LinkTap, projectColor, Radius, Spacing, Tap } from '@/constants/theme';
import { useAsync } from '@/hooks/use-async';
import { useLiveRefresh } from '@/hooks/use-refresh';
import { useTheme } from '@/hooks/use-theme';
import { abandonChantier, finishChantier, mergeChantier, pauseChantier, resumeChantier, retryChantier, watchTasks } from '@/lib/chantiers';
import { findTaskChat } from '@/lib/chat';
import { deleteTask, getProject, getTask } from '@/lib/data';
import { errorMessage } from '@/lib/errors';
import { openUrl } from '@/lib/github';

const isWeb = Platform.OS === 'web';

const PILOT_QUICK_ACTIONS = [
  { label: 'Écrire le prompt pour Claude Code', send: PILOT_ACTIONS.writePrompt },
  { label: 'Relire le travail de Claude Code', prefill: PILOT_ACTIONS.reviewIntro },
];

async function loadChantier(taskId: string) {
  const task = await getTask(taskId);
  const [project, chat] = await Promise.all([getProject(task.project_id), findTaskChat(taskId)]);
  return { task, project, chat };
}

/** Un chantier du Master : son état, son prompt, ses rapports, sa PR et la conversation de Claude Code (en lecture). */
export default function ChantierScreen() {
  const { taskId } = useLocalSearchParams<{ taskId: string }>();
  const page = useAsync(useCallback(() => loadChantier(taskId), [taskId]), `chantier:${taskId}`);
  const reload = page.reload;

  // L'état avance tout seul (file, travail, rapport, fusion) : temps réel, avec une relecture de secours.
  const watch = useCallback((onChange: () => void) => watchTasks({ taskId }, onChange), [taskId]);
  useLiveRefresh(reload, watch, 20_000);

  if (page.error && !page.data) {
    return (
      <ThemedView style={styles.center}>
        <ThemedText style={styles.error}>{page.error}</ThemedText>
      </ThemedView>
    );
  }
  if (!page.data) {
    return (
      <ThemedView style={styles.loading}>
        <Skeleton count={3} height={120} />
      </ThemedView>
    );
  }

  const { task, project, chat } = page.data;
  const header = (
    <>
      {/* Actualisation ratée : dite, sans effacer ce qui est affiché. */}
      {page.error && (
        <ThemedText style={styles.error} aria-live="polite">
          {page.error}
        </ThemedText>
      )}
      <ChantierHeader task={task} project={project} chat={chat} onChanged={reload} />
    </>
  );

  // Pas encore de conversation : la session de Claude Code naît au lancement du chantier.
  if (!chat) {
    return (
      <Screen>
        <Stack.Screen options={{ title: task.title }} />
        {header}
      </Screen>
    );
  }

  // Ancienne conversation de pilotage d'une partie : on peut la continuer ; la session de Claude Code se lit seulement.
  const pilot = chat.kind === 'pilot';
  const ai = workerAiLabel(chat);
  return (
    <>
      <Stack.Screen options={{ title: task.title }} />
      <ChatView
        chatId={chat.id}
        header={header}
        stickToEnd={false}
        {...(pilot
          ? { pilot: { model: PILOT_MODEL, effort: chatEffortFor(chat, PILOT_MODEL) ?? PILOT_EFFORT }, quickActions: PILOT_QUICK_ACTIONS }
          : {
              readOnly: `Lecture seule : c’est le Master qui parle à ${ai}. Pour changer la consigne, écris au Master.`,
              userLabel: 'Consigne du Master',
              emptyText: `${ai} n’a encore rien écrit : sa conversation apparaît ici dès que le chantier démarre.`,
            })}
      />
    </>
  );
}

function ChantierHeader({ task, project, chat, onChanged }: { task: Task; project: Project; chat: Chat | null; onChanged: () => void }) {
  const theme = useTheme();
  const color = projectColor(project.color);
  const tone = chantierTone(task);
  const legacy = !task.branch && !task.prompt.trim();
  const ai = workerAiLabel(chat);
  const sub = legacy
    ? 'Ancienne partie (avant le Master)'
    : task.attempt > 0
      ? `Chantier du Master · passage ${task.attempt} de ${ai}`
      : 'Chantier du Master · pas encore lancé';
  return (
    <View style={styles.header}>
      <Link href={`/projets/${project.id}`} style={LinkTap}>
        <ThemedText type="linkPrimary">← {project.name}</ThemedText>
      </Link>
      <View style={styles.titleRow}>
        <View style={[styles.swatch, { backgroundColor: color }]} />
        <View style={styles.flex}>
          {isWeb && <ThemedText type="subtitle">{task.title}</ThemedText>}
          <ThemedText type="small" themeColor="textSecondary">
            {sub}
          </ThemedText>
        </View>
      </View>
      <View style={styles.facts}>
        <StatePill task={task} />
        {/* Demande en attente ou en cours ; le modèle réellement utilisé est dit dans le rapport et la conversation. */}
        {task.renfort ? (
          <ThemedText type="small" themeColor="textSecondary">
            Renfort Opus demandé
          </ThemedText>
        ) : null}
        {task.pr_url ? (
          <Touchable role="link" aria-label="Ouvrir la PR sur GitHub" onPress={() => openUrl(task.pr_url)} style={Tap}>
            <ThemedText type="small" style={{ color: theme.accentText }}>
              PR{task.pr_number ? ` n° ${task.pr_number}` : ''} sur GitHub →
            </ThemedText>
          </Touchable>
        ) : null}
        {task.branch ? (
          <ThemedText type="code" themeColor="textSecondary" selectable>
            {task.branch}
          </ThemedText>
        ) : null}
      </View>
      {task.attention.trim() ? (
        <View role="alert" style={[styles.attention, { borderColor: toneLook(tone).color, backgroundColor: theme.backgroundElement }]}>
          <ThemedText type="label" style={{ color: tone === 'failed' ? Accent.danger : theme.accentText }}>
            {tone === 'failed' ? 'En échec' : 'À toi de jouer'}
          </ThemedText>
          <ThemedText type="small" selectable>
            {task.attention}
          </ThemedText>
        </View>
      ) : null}
      <ChantierActions task={task} projectId={project.id} ai={ai} onChanged={onChanged} />
      {legacy ? (
        <ThemedText type="small" themeColor="textSecondary">
          Cette partie date d’avant le Master : elle n’est pas lancée automatiquement. Demande au Master de la refaire en
          chantier, ou termine-la.{' '}
          {task.run_state === 'draft' && (
            <Link href={`/projets/tache/${task.id}/outils`}>
              <ThemedText type="linkPrimary">Autres façons de travailler</ThemedText>
            </Link>
          )}
        </ThemedText>
      ) : (
        <>
          <Fold title={`Prompt donné à ${ai}`} text={task.prompt} empty="Pas de prompt." />
          <Fold title="Dernier rapport" text={autoMessageBody(task.last_report)} empty={`Pas encore de rapport : ${ai} travaille ou attend sa place.`} />
        </>
      )}
      <ThemedText type="label" themeColor="textSecondary">
        {!chat ? 'Conversation' : chat.kind === 'pilot' ? 'Ancien pilotage avec Claude Opus' : `Conversation de ${ai}`}
      </ThemedText>
      {!chat && (
        <ThemedText type="small" themeColor="textSecondary">
          {legacy
            ? 'Cette partie n’a pas de conversation.'
            : `La conversation de ${ai} apparaît ici dès que le chantier démarre.`}
        </ThemedText>
      )}
    </View>
  );
}

const ACTION_LABELS: Record<ChantierAction, string> = {
  merge: 'Fusionner la PR',
  abandon: 'Abandonner',
  retry: 'Relancer',
  finish: 'Marquer terminé',
  pause: 'Pause',
  resume: 'Reprendre',
};

/** Ce qu'Antoine peut faire à la main : la base et la fonction GitHub vérifient tout, l'écran affiche leur réponse. */
function ChantierActions({ task, projectId, ai, onChanged }: { task: Task; projectId: string; ai: string; onChanged: () => void }) {
  const router = useRouter();
  const actions = chantierActions(task);
  const [busy, setBusy] = useState<ChantierAction | null>(null);
  const [message, setMessage] = useState<{ error: boolean; text: string } | null>(null);
  const canDelete = isFinished(task.run_state) || task.run_state === 'draft';

  async function run(action: ChantierAction) {
    setBusy(action);
    setMessage(null);
    try {
      if (action === 'merge') {
        const r = await mergeChantier(task);
        setMessage({ error: !r.merged && !r.retry, text: r.merged ? (r.already ? 'La PR était déjà fusionnée.' : 'PR fusionnée ✓') : r.message });
      } else if (action === 'abandon') {
        const { warning } = await abandonChantier(task);
        if (warning) setMessage({ error: false, text: warning });
      } else if (action === 'retry') {
        await retryChantier(task);
      } else if (action === 'pause') {
        await pauseChantier(task);
        if (task.run_state === 'running') setMessage({ error: false, text: `${ai} s’arrête, son travail est gardé.` });
      } else if (action === 'resume') {
        await resumeChantier(task);
      } else {
        await finishChantier(task);
      }
      onChanged();
    } catch (e) {
      setMessage({ error: true, text: errorMessage(e) });
      onChanged();
    } finally {
      setBusy(null);
    }
  }

  async function remove() {
    try {
      await deleteTask(task.id);
      router.replace(`/projets/${projectId}`);
    } catch (e) {
      setMessage({ error: true, text: errorMessage(e) });
    }
  }

  if (actions.length === 0 && !canDelete) return null;
  return (
    <View style={styles.actions}>
      <View style={styles.actionRow}>
        {actions.includes('merge') && <Button label={ACTION_LABELS.merge} onPress={() => run('merge')} loading={busy === 'merge'} disabled={busy !== null} />}
        {actions.includes('retry') && (
          <Button label={ACTION_LABELS.retry} variant="outline" onPress={() => run('retry')} loading={busy === 'retry'} disabled={busy !== null} />
        )}
        {actions.includes('pause') && (
          <Button label={ACTION_LABELS.pause} icon="pause" variant="outline" onPress={() => run('pause')} loading={busy === 'pause'} disabled={busy !== null} />
        )}
        {actions.includes('resume') && (
          <Button label={ACTION_LABELS.resume} icon="play" onPress={() => run('resume')} loading={busy === 'resume'} disabled={busy !== null} />
        )}
        {actions.includes('finish') && (
          <Button label={ACTION_LABELS.finish} variant="outline" onPress={() => run('finish')} loading={busy === 'finish'} disabled={busy !== null} />
        )}
        {actions.includes('abandon') && (
          <ConfirmDelete label={ACTION_LABELS.abandon} aria-label="Abandonner ce chantier" onConfirm={() => run('abandon')} />
        )}
        {canDelete && <ConfirmDelete label="Supprimer le chantier" onConfirm={remove} />}
      </View>
      {actions.includes('merge') && (
        <ThemedText type="small" themeColor="textSecondary">
          Le serveur relit tout sur GitHub avant de fusionner : PR ouverte, sans conflit, tous les tests réussis.
        </ThemedText>
      )}
      {message && <ThemedText type="small" style={message.error ? styles.error : undefined}>{message.text}</ThemedText>}
    </View>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: Spacing.four },
  header: { gap: Spacing.three, paddingBottom: Spacing.two },
  titleRow: { flexDirection: 'row', gap: Spacing.three, alignItems: 'stretch' },
  swatch: { width: 8, borderRadius: Radius.small },
  flex: { flex: 1, gap: Spacing.half },
  facts: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: Spacing.three },
  attention: { borderWidth: 1, borderLeftWidth: 4, borderRadius: Radius.medium, padding: Spacing.three, gap: Spacing.one },
  actions: { gap: Spacing.two },
  actionRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: Spacing.two },
  loading: { flex: 1, padding: Spacing.four },
  error: { color: Accent.danger },
});
