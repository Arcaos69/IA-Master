// Éléments de l'écran « Agents » : fond quadrillé de la scène, fiche d'un chantier avec sa frise. Tout est en lecture : les données viennent de @ia-master/core (agents.ts).
import {
  afterLine,
  buildTimeline,
  formatTokens,
  originalPrompt,
  reportSummary,
  type AgentCard,
  type AgentInput,
  type ChantierTone,
  type Task,
} from '@ia-master/core';
import { useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { Modal, Platform, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import Animated, { Easing, useAnimatedStyle, useSharedValue, withRepeat, withSequence, withTiming } from 'react-native-reanimated';

import { Fold, StateDot } from '@/components/chantier-parts';
import { ThemedText } from '@/components/themed-text';
import { Accent, Radius, Spacing, Tap, Touch } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { openUrl } from '@/lib/github';

// ---------------------------------------------------------------------------
// Point animé (« ça travaille »)
// ---------------------------------------------------------------------------

/** Point vermillon qui pulse tant que Claude Code travaille. */
export function LiveDot({ size = 10 }: { size?: number }) {
  const pulse = useSharedValue(1);
  useEffect(() => {
    pulse.value = withRepeat(withSequence(withTiming(0.25, { duration: 700, easing: Easing.inOut(Easing.quad) }), withTiming(1, { duration: 700, easing: Easing.inOut(Easing.quad) })), -1);
  }, [pulse]);
  const style = useAnimatedStyle(() => ({ opacity: pulse.value, transform: [{ scale: 0.8 + 0.4 * pulse.value }] }));
  return <Animated.View aria-hidden style={[{ width: size, height: size, borderRadius: size / 2, backgroundColor: Accent.primary }, style]} />;
}

function CardDot({ card }: { card: Pick<AgentCard, 'working' | 'tone'> }) {
  return card.working ? <LiveDot /> : <StateDot tone={card.tone} />;
}

const who = (c: Pick<AgentCard, 'account' | 'model'>) => [c.account, c.model].filter(Boolean).join(' · ') || 'Compte pas encore connu';

// ---------------------------------------------------------------------------
// Schéma d'orchestration
// ---------------------------------------------------------------------------

export const CELL = 24;

/** Quadrillage fin : un dégradé CSS sur le web, des traits en View sur mobile. La couleur suit le thème de la scène. */
export function GridBackdrop({ color }: { color: string }) {
  const [size, setSize] = useState({ w: 0, h: 0 });
  if (Platform.OS === 'web') {
    const css = `linear-gradient(${color} 1px, transparent 1px), linear-gradient(90deg, ${color} 1px, transparent 1px)`;
    return <View aria-hidden pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundImage: css, backgroundSize: `${CELL}px ${CELL}px` } as object]} />;
  }
  const cols = Math.ceil(size.w / CELL);
  const rows = Math.ceil(size.h / CELL);
  return (
    <View
      aria-hidden
      pointerEvents="none"
      style={StyleSheet.absoluteFill}
      onLayout={(e) => setSize({ w: e.nativeEvent.layout.width, h: e.nativeEvent.layout.height })}>
      {Array.from({ length: cols }, (_, i) => (
        <View key={`v${i}`} style={{ position: 'absolute', top: 0, bottom: 0, left: i * CELL, width: 1, backgroundColor: color }} />
      ))}
      {Array.from({ length: rows }, (_, i) => (
        <View key={`h${i}`} style={{ position: 'absolute', left: 0, right: 0, top: i * CELL, height: 1, backgroundColor: color }} />
      ))}
    </View>
  );
}

// ---------------------------------------------------------------------------
// Fiche d'un chantier
// ---------------------------------------------------------------------------

const dateFormat = new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const when = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : dateFormat.format(d);
};

function TimelineRow({ tone, title, at, detail, prompt, last }: { tone: ChantierTone; title: string; at: string; detail: string | null; prompt: string | null; last: boolean }) {
  const theme = useTheme();
  return (
    <View style={styles.tlRow}>
      <View style={styles.tlRail}>
        <StateDot tone={tone} />
        {!last && <View style={[styles.tlLine, { backgroundColor: theme.border }]} />}
      </View>
      <View style={styles.tlBody}>
        <ThemedText type="smallBold">{title}</ThemedText>
        <ThemedText type="code" themeColor="textSecondary">
          {when(at)}
        </ThemedText>
        {detail ? (
          <ThemedText type="small" themeColor="textSecondary" selectable>
            {detail}
          </ThemedText>
        ) : null}
        {prompt ? <Fold title="Prompt de la correction" text={prompt} empty="" /> : null}
      </View>
    </View>
  );
}

export function ChantierSheet({
  card,
  task,
  input,
  projectName,
  onClose,
}: {
  card: AgentCard;
  task: Task;
  input: AgentInput;
  projectName: string | null;
  onClose: () => void;
}) {
  const theme = useTheme();
  const router = useRouter();
  const events = buildTimeline(task, input);
  const summary = reportSummary(task.last_report);
  const afterText = afterLine(task, input.tasks);
  const hasChat = input.chats.some((c) => c.kind === 'worker' && c.task_id === task.id);
  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <Pressable aria-label="Fermer la fiche" style={StyleSheet.absoluteFill} onPress={onClose} />
        <View style={[styles.sheet, { backgroundColor: theme.background, borderColor: theme.border }]}>
          <View style={styles.row}>
            <ThemedText type="heading" style={styles.flex} numberOfLines={2}>
              {card.title}
            </ThemedText>
            <Pressable role="button" aria-label="Fermer la fiche" onPress={onClose} style={styles.close}>
              <ThemedText type="label">Fermer</ThemedText>
            </Pressable>
          </View>
          <ScrollView contentContainerStyle={styles.sheetBody}>
            <View style={styles.row}>
              <CardDot card={card} />
              <ThemedText type="smallBold">{card.stateLabel}</ThemedText>
            </View>
            <ThemedText type="code" themeColor="textSecondary">
              {card.shortId}
              {projectName ? ` · ${projectName}` : ''} · {card.elapsedText} · tentative n° {Math.max(1, card.attempt)}
            </ThemedText>
            <ThemedText type="code" themeColor="textSecondary">
              {who(card)} · Tokens : {card.tokens === null ? '—' : formatTokens(card.tokens)}
            </ThemedText>
            {afterText !== null && <ThemedText type="small">{afterText}</ThemedText>}
            {card.attention !== '' && (
              <ThemedText type="small" style={{ color: Accent.warning }}>
                {card.attention}
              </ThemedText>
            )}

            <View style={styles.links}>
              {task.pr_url ? (
                <Pressable role="link" aria-label="Ouvrir la PR sur GitHub" onPress={() => openUrl(task.pr_url)} style={[styles.link, { borderColor: theme.border }]}>
                  <ThemedText type="label" style={{ color: theme.accentText }}>
                    PR{task.pr_number ? ` #${task.pr_number}` : ''} sur GitHub
                  </ThemedText>
                </Pressable>
              ) : (
                <ThemedText type="code" themeColor="textSecondary">
                  Pas encore de PR.
                </ThemedText>
              )}
              <Pressable
                role="link"
                aria-label="Ouvrir la conversation du chantier"
                onPress={() => {
                  onClose();
                  router.push(`/projets/tache/${task.id}`);
                }}
                style={[styles.link, { borderColor: theme.border }]}>
                <ThemedText type="label" style={{ color: theme.accentText }}>
                  {hasChat ? 'Voir la conversation' : 'Ouvrir le chantier'}
                </ThemedText>
              </Pressable>
            </View>

            <ThemedText type="label" themeColor="textSecondary">
              Frise
            </ThemedText>
            <View>
              {events.map((e, i) => (
                <TimelineRow key={e.id} tone={e.tone} title={e.title} at={e.at} detail={e.detail} prompt={e.prompt} last={i === events.length - 1} />
              ))}
            </View>

            <Fold title="Prompt d’origine" text={originalPrompt(task, input)} empty="Le prompt d’origine n’est pas disponible." />
            <Fold title="Résumé du rapport" text={summary} empty="Pas encore de rapport." startOpen />
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two },
  flex: { flex: 1, minWidth: 0 },
  pressed: { opacity: 0.7 },
  backdrop: { flex: 1, backgroundColor: 'rgba(22,20,15,0.55)', justifyContent: 'center', alignItems: 'center', padding: Spacing.three },
  sheet: { width: '100%', maxWidth: 640, maxHeight: '90%', borderWidth: 1, borderRadius: Radius.large, padding: Spacing.three, gap: Spacing.two },
  sheetBody: { gap: Spacing.three, paddingBottom: Spacing.three },
  close: { ...Tap, alignItems: 'center', paddingHorizontal: Spacing.two },
  links: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.two, alignItems: 'center' },
  link: { minHeight: Touch, paddingHorizontal: Spacing.three, borderWidth: 1, borderRadius: Radius.small, justifyContent: 'center' },
  tlRow: { flexDirection: 'row', gap: Spacing.three },
  tlRail: { alignItems: 'center', width: 12, paddingTop: Spacing.one },
  tlLine: { width: 2, flex: 1, marginTop: Spacing.one },
  tlBody: { flex: 1, minWidth: 0, gap: Spacing.half, paddingBottom: Spacing.three },
});
