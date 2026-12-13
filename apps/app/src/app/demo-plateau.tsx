// TEMPORAIRE : route de démonstration pour les captures. Ne jamais committer.
import type { AgentCard, AgentColumnId, RunState } from '@ia-master/core';
import { ScrollView, View } from 'react-native';

import { AgentsStage } from '@/components/agents-stage';

const NOW = Date.now();
const min = (n: number) => new Date(NOW - n * 60_000).toISOString();

function mk(id: string, o: Partial<AgentCard> & { title: string; name: string; projectId: string; state: RunState; column: AgentColumnId | null }): AgentCard {
  return {
    id,
    shortId: id.slice(0, 7),
    stateLabel: o.state,
    tone: 'normal' as AgentCard['tone'],
    attention: '',
    attempt: 1,
    prNumber: null,
    prUrl: '',
    profileId: 'claude-1',
    account: 'Claude 1',
    model: 'Sonnet',
    working: false,
    workingProfileId: null,
    tokens: null,
    elapsedMs: 600_000,
    elapsedText: 'attend depuis 10 min',
    updatedAt: min(10),
    finishedAt: null,
    ...o,
  } as AgentCard;
}

const day = (d: number) => min(d * 24 * 60);

const cards: AgentCard[] = [
  mk('q1aaaaaa', { title: 'Écran de connexion', name: 'Écran connexion', projectId: 'p1', state: 'queued', column: 'queued', stateLabel: 'En file' }),
  mk('q2bbbbbb', { title: 'Site : page tarifs (refonte)', name: 'Page tarifs', projectId: 'p2', state: 'queued', column: 'queued', stateLabel: 'En file', tokens: 1200 }),
  mk('r1cccccc', {
    title: 'Agents : finitions du Plateau (5 étapes)',
    name: 'Finitions Plateau',
    projectId: 'p1',
    state: 'running',
    column: 'running',
    stateLabel: 'En cours',
    account: 'Claude 2',
    profileId: 'claude-2',
    model: 'Opus',
    working: true,
    workingProfileId: 'claude-2',
    tokens: 482_000,
    elapsedMs: 1_500_000,
    elapsedText: 'travaille depuis 25 min',
  }),
  mk('v1dddddd', { title: 'Outils : export CSV des tâches', name: 'Export CSV tâches', projectId: 'p3', state: 'reported', column: 'review', stateLabel: 'À relire', tokens: 64_000, elapsedText: 'attend depuis 1 h 02' }),
  mk('f1eeeeee', {
    title: 'Notifications push',
    name: 'Notifications push',
    projectId: 'p1',
    state: 'failed',
    column: 'review',
    stateLabel: 'À relire',
    attention: 'Les tests ont échoué (3 erreurs)',
    tokens: 9_400,
    attempt: 2,
    tone: 'danger' as AgentCard['tone'],
  }),
  mk('c1ffffff', { title: 'Corriger le menu du Plateau', name: 'Corriger menu Plateau', projectId: 'p1', state: 'running', column: 'correction', stateLabel: 'En correction', attempt: 2, tokens: 21_000, elapsedText: 'travaille depuis 4 min' }),
  mk('m1gggggg', { title: 'Site : mentions légales', name: 'Mentions légales', projectId: 'p2', state: 'merging', column: 'merging', stateLabel: 'En cours de fusion', prNumber: 64, tokens: 38_000 }),
  mk('w1', { title: 'Page d’accueil', name: 'Page accueil', projectId: 'p1', state: 'merged', column: null, stateLabel: 'Fusionné', tokens: 90_000, finishedAt: day(6), elapsedText: 'a duré 40 min' }),
  mk('w2', { title: 'Thème sombre', name: 'Thème sombre', projectId: 'p1', state: 'merged', column: null, stateLabel: 'Fusionné', tokens: 1_900_000, finishedAt: day(4), elapsedText: 'a duré 2 h 10', account: 'Claude 2', model: 'Opus' }),
  mk('w3', { title: 'Vérificateur de liens', name: 'Vérificateur liens', projectId: 'p1', state: 'merged', column: null, stateLabel: 'Fusionné', tokens: 15_000, finishedAt: day(1), elapsedText: 'a duré 15 min' }),
  mk('w4', { title: 'Site : galerie', name: 'Galerie', projectId: 'p2', state: 'merged', column: null, stateLabel: 'Fusionné', tokens: 240_000, finishedAt: day(3), elapsedText: 'a duré 1 h 05' }),
  mk('w5', { title: 'Site : formulaire de contact', name: 'Formulaire contact', projectId: 'p2', state: 'merged', column: null, stateLabel: 'Fusionné', tokens: null, finishedAt: day(2), elapsedText: 'a duré 20 min' }),
  mk('w6', { title: 'Outils : convertisseur', name: 'Convertisseur', projectId: 'p3', state: 'merged', column: null, stateLabel: 'Fusionné', tokens: 70_000, finishedAt: day(0.2), elapsedText: 'a duré 30 min' }),
  mk('w7', { title: 'Outils : minuteur', name: 'Minuteur', projectId: 'p3', state: 'merged', column: null, stateLabel: 'Fusionné', tokens: 8_000, finishedAt: day(5), elapsedText: 'a duré 12 min' }),
  mk('w8', { title: 'Outils : calculatrice', name: 'Calculatrice', projectId: 'p3', state: 'merged', column: null, stateLabel: 'Fusionné', tokens: 33_000, finishedAt: day(2.5), elapsedText: 'a duré 25 min' }),
];

const projects = [
  { id: 'p1', name: 'IA Master', color: 'ardoise' },
  { id: 'p2', name: 'Site vitrine', color: 'sauge' },
  { id: 'p3', name: 'Outils', color: 'prune' },
];

export default function DemoPlateau() {
  const empty = typeof window !== 'undefined' && window.location.search.includes('empty=1');
  return (
    <ScrollView style={{ flex: 1, backgroundColor: '#0E0C09' }} contentContainerStyle={{ padding: 8 }}>
      <View>
        <AgentsStage
          cards={empty ? [] : cards}
          capacity={empty ? { running: 0, maxParallel: 2, queued: 0, open: 0, busiestProject: 0, maxOpen: 12 } : { running: 1, maxParallel: 2, queued: 3, open: 7, busiestProject: 5, maxOpen: 12 }}
          readings={[]}
          quotaNow={NOW}
          now={NOW}
          slots={[
            { profileId: 'claude-1', label: 'Claude 1' },
            { profileId: 'claude-2', label: 'Claude 2' },
          ]}
          projects={projects}
          multi
          filterKey="all"
          loading={false}
          wide={typeof window !== 'undefined' && window.innerWidth >= 840}
          historyCount={12}
          historyProjectId={null}
          onOpen={() => {}}
        />
      </View>
    </ScrollView>
  );
}
