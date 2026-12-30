import {
  activeClaudeFocus,
  activeClaudeUrgence,
  batterySlots,
  buildCards,
  focusFromChoice,
  isFinished,
  publishedChantierSlots,
  queueReasons,
  resumeNowCheck,
  summarizeCapacity,
  urgenceFromChoice,
  waitingCards,
  type WaitInfo,
} from '@ia-master/core';
import { Stack, useRouter } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import { Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';

import { ChantierSheet } from '@/components/agents-parts';
import { AgentsEstimate } from '@/components/agents-estimate';
import { AgentsStage } from '@/components/agents-stage';
import { AgentsWaiting } from '@/components/agents-waiting';
import { ResumeNowAction } from '@/components/resume-now';
import { Screen } from '@/components/screen';
import { ThemedText } from '@/components/themed-text';
import { Chip } from '@/components/ui/chip';
import { Accent, Spacing, Tap } from '@/constants/theme';
import { useAgents } from '@/hooks/use-agents';
import { useAiChoice } from '@/lib/ai-choices';
import { useEngines } from '@/hooks/use-engines';
import { useEstimate } from '@/hooks/use-estimate';
import { useQuotas } from '@/hooks/use-quotas';
import { useRefreshOnReturn } from '@/hooks/use-refresh';
import { countHistory } from '@/lib/historique';

// Une erreur d'affichage reste dans cet onglet : les autres restent utilisables.
export { ErrorScreen as ErrorBoundary } from '@/components/error-screen';

/** Largeur de fenêtre à partir de laquelle « En attente » passe à côté du Plateau (le Plateau garde alors plus de 840 px). */
const BESIDE_MIN = 1280;

/** Comment le Master pilote ses chantiers : places de travail, schéma, tableau par étape, fiche avec frise. */
export default function AgentsScreen() {
  const { width } = useWindowDimensions();
  const wide = width >= 900;
  const beside = width >= BESIDE_MIN;
  const router = useRouter();
  const { data, projects, error, loading, stale, now } = useAgents();
  const { readings, resumes, cancel, now: quotaNow } = useQuotas();
  const { targets, engines, anyOnline, loading: enginesLoading } = useEngines();
  const aiChoice = useAiChoice();
  const focus = focusFromChoice(aiChoice.data);
  const urgence = urgenceFromChoice(aiChoice.data);
  const urgent = activeClaudeUrgence(urgence, now) !== null;
  useRefreshOnReturn(aiChoice.reload);
  const [projectId, setProjectId] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);

  // Un projet supprimé ne doit pas laisser un filtre vide.
  const filter = projects.some((p) => p.id === projectId) ? projectId : null;

  const places = publishedChantierSlots(engines, now);

  const view = useMemo(() => {
    if (!data) return null;
    const tasks = filter ? data.tasks.filter((t) => t.project_id === filter) : data.tasks;
    const input = { ...data, tasks };
    const cards = buildCards(input, { now });
    return {
      input,
      cards,
      // La capacité est celle du serveur : elle compte tous les projets, quel que soit le filtre.
      capacity: summarizeCapacity(data.tasks, places),
    };
  }, [data, filter, now, places]);

  // Recompté chaque minute, et dès qu'un chantier se termine ou quitte le tableau. En cas d'échec, le lien reste sans nombre.
  const [history, setHistory] = useState<{ filter: string | null; count: number } | null>(null);
  const minute = Math.floor(now / 60_000);
  const shownCards = view?.cards.length;
  const finishedCards = view?.cards.filter((c) => isFinished(c.state)).length;
  useEffect(() => {
    let alive = true;
    countHistory(filter).then(
      (count) => alive && setHistory({ filter, count }),
      () => alive && setHistory(null),
    );
    return () => {
      alive = false;
    };
  }, [filter, minute, shownCards, finishedCards]);
  const historyCount = history && history.filter === filter ? history.count : null;

  const { estimate, minuteNow, accuracy } = useEstimate(data, readings, filter, now, places, focus, urgence);
  const estimates = estimate?.perChantier;

  const projectNames = useMemo(() => new Map(projects.map((p) => [p.id, p.name])), [projects]);
  const slots = useMemo(
    () => batterySlots(targets.map((t) => ({ id: t.profile.id, label: t.profile.label })), readings),
    [targets, readings],
  );
  const emptyCapacity = useMemo(() => summarizeCapacity([], places), [places]);

  const hasWaiting = useMemo(() => waitingCards(view?.cards ?? []).length > 0, [view]);
  const multi = filter === null && projects.length > 1;
  const opened = view && openId ? view.cards.find((c) => c.id === openId) : undefined;
  const openedTask = opened ? data?.tasks.find((t) => t.id === opened.id) : undefined;

  // Raisons d'attente : sur tous les projets, car les places et la file sont celles du serveur.
  const claudeIds = targets.filter((t) => t.profile.tool === 'claude').map((t) => t.profile.id);
  const focusProfileId = activeClaudeFocus(focus, readings, claudeIds, now)?.profileId ?? null;
  // Sans useMemo : React Compiler mémorise déjà, et refuse de garder celui écrit à la main ici.
  const reasons = data
    ? queueReasons(buildCards(data, { now }), data.tasks, {
        now,
        resumes,
        maxParallel: places,
        running: data.tasks.filter((t) => t.run_state === 'running').length,
        engines,
        focusProfileId,
      })
    : new Map<string, WaitInfo>();
  const openedResume = opened?.state === 'queued' ? resumes.find((r) => r.task_id === opened.id) : undefined;

  return (
    <Screen title="Agents" wide>
      <Stack.Screen options={{ title: 'Agents' }} />
      <ThemedText type="small" themeColor="textSecondary">
        Ici, tu vois ce que fait le Master : quels chantiers il a lancés, lesquels travaillent, lesquels attendent, et
        où ils en sont. L’écran se met à jour tout seul.
      </ThemedText>

      <Pressable role="link" aria-label="Personnaliser les agents (ouvre les Réglages)" onPress={() => router.push('/reglages/apparence', { withAnchor: true })} style={styles.customize}>
        <ThemedText type="small" themeColor="textSecondary">
          Personnaliser les agents →
        </ThemedText>
      </Pressable>

      {urgent && (
        <Pressable role="link" aria-label="Urgence active (ouvre les Quotas)" onPress={() => router.push('/quotas')} style={styles.customize}>
          <ThemedText type="smallBold" style={styles.error}>
            Urgence active →
          </ThemedText>
        </Pressable>
      )}

      {projects.length > 1 && (
        <View style={styles.chips} role="radiogroup" aria-label="Filtrer par projet">
          <Chip label="Tous les projets" selected={filter === null} onPress={() => setProjectId(null)} />
          {projects.map((p) => (
            <Chip key={p.id} label={p.name} selected={filter === p.id} onPress={() => setProjectId(p.id)} />
          ))}
        </View>
      )}

      {error && <ThemedText style={styles.error}>{error}</ThemedText>}
      {stale && (
        <ThemedText type="smallBold" role="status">
          Dernier état connu, pas en direct : {error ? 'actualisation impossible pour l’instant.' : 'actualisation en cours…'}
        </ThemedText>
      )}
      <View style={[styles.layout, beside && styles.layoutBeside]}>
        <View style={beside ? styles.stageBeside : styles.stageStack}>
          <AgentsEstimate estimate={estimate} accuracy={accuracy} now={minuteNow} filterKey={filter ?? 'tous'} />
          <AgentsStage
            estimates={estimates}
            clock={minuteNow}
            cards={view?.cards ?? []}
            capacity={view?.capacity ?? emptyCapacity}
            readings={readings}
            quotaNow={quotaNow}
            now={now}
            slots={slots}
            projects={projects}
            multi={multi}
            filterKey={filter ?? 'tous'}
            loading={loading && !view}
            wide={wide}
            historyCount={historyCount}
            historyProjectId={filter}
            onOpen={setOpenId}
            reasons={reasons}
            stale={stale}
          />
        </View>
        {/* Sous le Plateau sur écran étroit ou moyen, à côté dès qu'il reste assez de place pour les 5 stations. */}
        {hasWaiting && (
          <View style={beside ? styles.waitingBeside : undefined}>
            <AgentsWaiting cards={view?.cards ?? []} projectNames={projectNames} multi={multi} estimates={estimates} clock={minuteNow} builtAt={now} stale={stale} onOpen={setOpenId} reasons={reasons} />
          </View>
        )}
      </View>

      {data && view && opened && openedTask && (
        <ChantierSheet
          card={opened}
          task={openedTask}
          input={data}
          projectName={projectNames.get(opened.projectId) ?? null}
          onClose={() => setOpenId(null)}
          builtAt={now}
          stale={stale}
          waitText={reasons.get(opened.id)?.text}
          resume={
            openedResume && (
              <ResumeNowAction
                key={opened.id}
                check={resumeNowCheck({
                  readings,
                  claudeIds,
                  resumeProfileId: openedResume.profile_id,
                  now,
                  focus,
                  urgence,
                  paused: opened.paused,
                  offline: !enginesLoading && !anyOnline,
                })}
                onResume={() => cancel(openedResume.id)}
              />
            )
          }
        />
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  customize: { ...Tap, alignSelf: 'flex-start' },
  layout: { gap: Spacing.three },
  layoutBeside: { flexDirection: 'row', alignItems: 'flex-start' },
  stageBeside: { flex: 1, minWidth: 0, gap: Spacing.three },
  stageStack: { gap: Spacing.three },
  waitingBeside: { width: 300 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.two },
  error: { color: Accent.danger },
});
