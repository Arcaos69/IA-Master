import type { AgentCard, AgentColumnId } from '@ia-master/core';
import { useLocalSearchParams } from 'expo-router';
import { ScrollView } from 'react-native';

import { AgentsStage } from '@/components/agents-stage';

const NOW = Date.now();
const DAY = 86_400_000;
const mk = (id: string, o: Partial<AgentCard> & { column: AgentColumnId | null }): AgentCard => ({
  id,
  shortId: id.toUpperCase().slice(0, 4),
  title: `Chantier ${id}`,
  projectId: 'p1',
  state: 'queued',
  stateLabel: 'En file',
  tone: 'neutral',
  attention: '',
  attempt: 1,
  prNumber: null,
  prUrl: '',
  profileId: 'claude-2',
  account: 'Claude 2',
  model: 'Sonnet',
  working: false,
  workingProfileId: null,
  tokens: 12_300,
  elapsedMs: 600_000,
  elapsedText: 'attend depuis 10 min',
  updatedAt: new Date(NOW - 3600_000).toISOString(),
  finishedAt: null,
  ...o,
} as AgentCard);

const merged = (id: string, projectId: string, daysAgo: number) =>
  mk(id, { column: null, state: 'merged', stateLabel: 'Fusionné', projectId, finishedAt: new Date(NOW - daysAgo * DAY).toISOString(), elapsedText: 'a duré 40 min' });

const demo = (empty: boolean): AgentCard[] =>
  empty
    ? []
    : [
        mk('a1', { column: 'queued', state: 'queued' }),
        mk('a2', { column: 'queued', state: 'queued', projectId: 'p2' }),
        mk('b1', { column: 'running', state: 'running', stateLabel: 'En cours', working: true, workingProfileId: 'claude-2', elapsedText: 'travaille depuis 12 min' }),
        mk('c1', { column: 'review', state: 'reported', stateLabel: 'Rapport reçu' }),
        mk('c2', { column: 'review', state: 'failed', stateLabel: 'En échec', attention: 'les tests échouent' }),
        mk('d1', { column: 'correction', state: 'queued', attempt: 2 }),
        mk('e1', { column: 'merging', state: 'merging', stateLabel: 'Fusion en cours', projectId: 'p2' }),
        merged('m1', 'p1', 6), merged('m2', 'p2', 5), merged('m3', 'p3', 4), merged('m4', 'p1', 2), merged('m5', 'p2', 1), merged('m6', 'p1', 0.2),
      ];

export default function Demo() {
  const { empty } = useLocalSearchParams<{ empty?: string }>();
  const cards = demo(empty === '1');
  return (
    <ScrollView style={{ backgroundColor: '#000' }}>
      <AgentsStage
        cards={cards}
        capacity={{ running: 1, maxParallel: 2, queued: 3, open: 7, busiestProject: 5, maxOpen: 12 }}
        readings={[]}
        quotaNow={NOW}
        now={NOW}
        slots={[{ profileId: 'claude-1', label: 'Claude 1' }, { profileId: 'claude-2', label: 'Claude 2' }]}
        projects={[{ id: 'p1', name: 'IA Master', color: 'orange' }, { id: 'p2', name: 'Site', color: 'blue' }, { id: 'p3', name: 'Outils', color: 'green' }]}
        multi
        filterKey="all"
        loading={false}
        wide
        historyCount={2}
        historyProjectId={null}
        onOpen={() => {}}
      />
    </ScrollView>
  );
}
