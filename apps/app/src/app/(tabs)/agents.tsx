import { buildBoard, buildCards, orchestrationGroups, shortProfileLabel, summarizeCapacity } from '@ia-master/core';
import { Stack } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import { StyleSheet, useWindowDimensions, View } from 'react-native';

import { Board, CapacityBanner, ChantierSheet, OrchestrationMap } from '@/components/agents-parts';
import { HistoryLink } from '@/components/history-link';
import { Screen } from '@/components/screen';
import { ThemedText } from '@/components/themed-text';
import { Chip } from '@/components/ui/chip';
import { Accent, Spacing } from '@/constants/theme';
import { useAgents } from '@/hooks/use-agents';
import { useEngines } from '@/hooks/use-engines';
import { useQuotas } from '@/hooks/use-quotas';
import { countHistory } from '@/lib/historique';

/** Comment le Master pilote ses chantiers : places de travail, schéma, tableau par étape, fiche avec frise. */
export default function AgentsScreen() {
  const { width } = useWindowDimensions();
  const wide = width >= 900;
  const { data, projects, error, loading, now } = useAgents();
  const { readings, now: quotaNow } = useQuotas();
  const { targets } = useEngines();
  const [projectId, setProjectId] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);

  // Un projet supprimé ne doit pas laisser un filtre vide.
  const filter = projects.some((p) => p.id === projectId) ? projectId : null;

  const view = useMemo(() => {
    if (!data) return null;
    const tasks = filter ? data.tasks.filter((t) => t.project_id === filter) : data.tasks;
    const input = { ...data, tasks };
    const cards = buildCards(input, { now });
    return {
      input,
      cards,
      // La capacité est celle du serveur : elle compte tous les projets, quel que soit le filtre.
      capacity: summarizeCapacity(data.tasks),
      board: buildBoard(cards),
      groups: orchestrationGroups(cards, projects),
    };
  }, [data, filter, now, projects]);

  // Recompté chaque minute, et dès qu'une carte quitte le tableau. En cas d'échec, le lien reste sans nombre.
  const [history, setHistory] = useState<{ filter: string | null; count: number } | null>(null);
  const minute = Math.floor(now / 60_000);
  const shownCards = view?.cards.length;
  useEffect(() => {
    let alive = true;
    countHistory(filter, Date.now()).then(
      (count) => alive && setHistory({ filter, count }),
      () => alive && setHistory(null),
    );
    return () => {
      alive = false;
    };
  }, [filter, minute, shownCards]);
  const historyCount = history && history.filter === filter ? history.count : null;

  const projectNames = useMemo(() => new Map(projects.map((p) => [p.id, p.name])), [projects]);
  const accountLabel = (id: string) =>
    shortProfileLabel(targets.find((t) => t.profile.id === id)?.profile.label ?? (id === 'antigravity' ? 'Gemini' : id));

  const opened = view && openId ? view.cards.find((c) => c.id === openId) : undefined;
  const openedTask = opened ? data?.tasks.find((t) => t.id === opened.id) : undefined;

  return (
    <Screen title="Agents" wide>
      <Stack.Screen options={{ title: 'Agents' }} />
      <ThemedText type="small" themeColor="textSecondary">
        Ici, tu vois ce que fait le Master : quels chantiers il a lancés, lesquels travaillent, lesquels attendent, et
        où ils en sont. L’écran se met à jour tout seul.
      </ThemedText>

      {projects.length > 1 && (
        <View style={styles.chips} role="radiogroup" aria-label="Filtrer par projet">
          <Chip label="Tous les projets" selected={filter === null} onPress={() => setProjectId(null)} />
          {projects.map((p) => (
            <Chip key={p.id} label={p.name} selected={filter === p.id} onPress={() => setProjectId(p.id)} />
          ))}
        </View>
      )}

      {error && <ThemedText style={styles.error}>{error}</ThemedText>}
      {loading && <ThemedText themeColor="textSecondary">Chargement…</ThemedText>}

      {view && (
        <>
          <CapacityBanner capacity={view.capacity} readings={readings} accountLabel={accountLabel} now={quotaNow} />

          <ThemedText type="heading">Le Master et ses chantiers</ThemedText>
          <OrchestrationMap groups={view.groups} wide={wide} onOpen={setOpenId} />

          <ThemedText type="heading">Où en est chaque chantier</ThemedText>
          {view.cards.length === 0 ? (
            <ThemedText themeColor="textSecondary">
              {historyCount ? 'Aucun chantier récent.' : 'Aucun chantier lancé pour l’instant.'}
            </ThemedText>
          ) : (
            <Board board={view.board} wide={wide} projectNames={projects.length > 1 ? projectNames : null} onOpen={setOpenId} />
          )}
          <HistoryLink count={historyCount} projectId={filter} />
        </>
      )}

      {data && view && opened && openedTask && (
        <ChantierSheet
          card={opened}
          task={openedTask}
          input={data}
          projectName={projectNames.get(opened.projectId) ?? null}
          onClose={() => setOpenId(null)}
        />
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.two },
  error: { color: Accent.danger },
});
