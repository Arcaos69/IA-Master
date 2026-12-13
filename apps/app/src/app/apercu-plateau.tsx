// TEMPORAIRE (non commité) : le Plateau avec des données FACTICES, sans connexion. ?mode=vide | anim | poses
import { type AgentCard, type QuotaReading, batterySlots, summarizeCapacity } from '@ia-master/core';
import { useLocalSearchParams } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import { ScrollView, useWindowDimensions, View } from 'react-native';

import { AgentsStage } from '@/components/agents-stage';
import { PIXEL_POSES, PixelAgent } from '@/components/pixel-agent';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';

const T0 = Date.parse('2026-12-13T10:00:00Z');
const iso = (min: number) => new Date(T0 - min * 60_000).toISOString();
const PROJECTS = [
  { id: 'p1', name: 'Recettes', color: 'ocre' },
  { id: 'p2', name: 'Atelier', color: 'sauge' },
];

function card(id: string, title: string, state: AgentCard['state'], column: AgentCard['column'], extra: Partial<AgentCard> = {}): AgentCard {
  const labels: Record<string, string> = { queued: 'En file', running: 'En cours', reported: 'À relire', merging: 'Fusion en cours', merged: 'Fusionné', failed: 'Échec', closed: 'Fermé' };
  return {
    id, shortId: id.slice(0, 8), title, projectId: 'p1', state, stateLabel: labels[state] ?? state, column, tone: 'neutral' as AgentCard['tone'],
    attention: '', attempt: 1, prNumber: null, prUrl: '', profileId: 'claude-1', account: 'Claude 1', model: 'Sonnet 5.5',
    working: state === 'running', tokens: 48200, elapsedMs: 720_000, elapsedText: 'travaille depuis 12 min', updatedAt: iso(5), finishedAt: null, ...extra,
  };
}

const done = (i: number, kind: 'merged' | 'closed' | 'failed'): AgentCard =>
  card(`aa${String(i).padStart(2, '0')}fe${i}c1`, `Chantier terminé n° ${i}`, kind, kind === 'merged' ? 'merged' : 'closed', {
    projectId: i % 3 === 0 ? 'p2' : 'p1', working: false, finishedAt: iso(30 + i * 40), updatedAt: iso(30 + i * 40), elapsedText: `a duré ${20 + i} min`, tokens: 30000 + i * 1700,
    account: i % 2 ? 'Claude 2' : 'Claude 1', profileId: i % 2 ? 'claude-2' : 'claude-1', attempt: 1 + (i % 3 === 0 ? 1 : 0),
  });

function readings(a: number, b: number): QuotaReading[] {
  const mk = (profile: string, window: string, pct: number): QuotaReading => ({
    id: `${profile}-${window}`, owner_id: 'x', engine_id: 'x', profile_id: profile, tool: 'claude', window, label: window, status: pct >= 90 ? 'allowed_warning' : 'allowed',
    used_pct: pct, resets_at: new Date(T0 + (window === 'five_hour' ? 2 : 60) * 3_600_000).toISOString(), source: 'officiel', measured_at: iso(1),
  } as QuotaReading);
  return [mk('claude-1', 'five_hour', a), mk('claude-1', 'seven_day', 31), mk('claude-2', 'five_hour', b), mk('claude-2', 'seven_day', 54)];
}

export default function ApercuPlateau() {
  const { mode } = useLocalSearchParams<{ mode?: string }>();
  const { width } = useWindowDimensions();
  const [step, setStep] = useState(0);
  useEffect(() => {
    if (mode !== 'anim') return;
    const t = setTimeout(() => setStep(1), 2500);
    return () => clearTimeout(t);
  }, [mode]);

  const cards = useMemo<AgentCard[]>(() => {
    if (mode === 'vide') return [];
    if (mode === 'anim') {
      return step === 0
        ? [card('9c81e635aa', 'Écran des recettes', 'running', 'running', { projectId: 'p1' }), card('b2f4a1c3', 'Page de réglages', 'queued', 'queued', { working: false, elapsedText: 'attend depuis 3 min' })]
        : [card('9c81e635aa', 'Écran des recettes', 'reported', 'review', { working: false, elapsedText: 'attend depuis 1 min' }), card('b2f4a1c3', 'Page de réglages', 'queued', 'queued', { working: false, elapsedText: 'attend depuis 4 min' })];
    }
    return [
      card('9c81e635', 'Écran des recettes', 'running', 'running'),
      card('b2f4a1c3', 'Page de réglages', 'queued', 'queued', { working: false, projectId: 'p2', elapsedText: 'attend depuis 3 min', updatedAt: iso(3) }),
      card('c7d90e12', 'Mode sombre', 'queued', 'queued', { working: false, elapsedText: 'attend depuis 1 min', updatedAt: iso(1) }),
      card('d41a77b0', 'Export des listes', 'reported', 'review', { working: false, projectId: 'p2', elapsedText: 'attend depuis 6 min', prNumber: 41 }),
      card('e5502c9d', 'Correction du titre', 'running', 'correction', { working: true, attempt: 2, account: 'Claude 2', profileId: 'claude-2' }),
      card('f6a31b84', 'Fusion de la recherche', 'merging', 'merged', { working: false, elapsedText: 'fusion en cours' }),
      card('0a9b8c7d', 'Synchronisation hors ligne', 'failed', 'closed', { working: false, elapsedText: 'a échoué après 9 min', tone: 'danger' as AgentCard['tone'], attention: 'Le moteur a planté' }),
      ...Array.from({ length: 15 }, (_, i) => done(i + 1, 'merged')),
      done(16, 'closed'),
      done(17, 'closed'),
    ];
  }, [mode, step]);
  const capacity = useMemo(() => summarizeCapacity([]), []);
  const cap = { ...capacity, maxParallel: 2, maxOpen: 12, running: cards.filter((c) => c.state === 'running').length, queued: cards.filter((c) => c.state === 'queued').length, open: mode === 'vide' ? 0 : cards.filter((c) => ['queued', 'running', 'reported', 'merging', 'failed'].includes(c.state)).length };
  const slots = useMemo(() => batterySlots([{ id: 'claude-1', label: 'Claude (compte 1)' }, { id: 'claude-2', label: 'Claude (compte 2)' }], readings(62, 91)), []);

  if (mode === 'poses') {
    return (
      <ThemedView style={{ flex: 1 }}>
        <ScrollView contentContainerStyle={{ padding: 16, flexDirection: 'row', flexWrap: 'wrap', gap: 20, backgroundColor: '#16140F' }}>
          {PIXEL_POSES.map((p) => (
            <View key={p} style={{ alignItems: 'center', gap: 6 }}>
              <PixelAgent pose={p} px={4} digit="2" letter="S" animate={false} />
              <ThemedText style={{ color: '#F2ECE0', fontSize: 11 }}>{p}</ThemedText>
            </View>
          ))}
          {(['idle', 'working', 'review', 'merging'] as const).map((p) => (
            <View key={`m${p}`} style={{ alignItems: 'center', gap: 6 }}>
              <PixelAgent master pose={p} px={4} animate={false} />
              <ThemedText style={{ color: '#F2ECE0', fontSize: 11 }}>master {p}</ThemedText>
            </View>
          ))}
        </ScrollView>
      </ThemedView>
    );
  }

  return (
    <ThemedView style={{ flex: 1 }}>
      <ScrollView contentContainerStyle={{ padding: 16 }}>
        <AgentsStage
          cards={cards}
          capacity={cap}
          readings={mode === 'anim' ? readings(62, 40) : readings(62, 91)}
          quotaNow={T0}
          now={T0}
          slots={slots}
          projects={PROJECTS}
          multi={mode !== 'vide'}
          filterKey="tous"
          loading={false}
          wide={width >= 900}
          historyCount={mode === 'vide' ? 0 : 38}
          historyProjectId={null}
          onOpen={() => {}}
        />
      </ScrollView>
    </ThemedView>
  );
}
