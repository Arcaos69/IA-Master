// Éléments de l'écran « Agents » : bandeau de capacité, schéma Master → chantiers, tableau en colonnes, fiche d'un
// chantier avec sa frise. Tout est en lecture : les données viennent de @ia-master/core (agents.ts).
import {
  buildTimeline,
  formatTokens,
  originalPrompt,
  reportSummary,
  type AgentBoardColumn,
  type AgentCard,
  type AgentInput,
  type Capacity,
  type ChantierTone,
  type OrchestrationGroup,
  type QuotaReading,
  type Task,
} from '@ia-master/core';
import { useRouter } from 'expo-router';
import { useEffect } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import Animated, { Easing, useAnimatedStyle, useSharedValue, withRepeat, withSequence, withTiming } from 'react-native-reanimated';

import { Fold, StateDot, toneLook } from '@/components/chantier-parts';
import { QuotaGauge } from '@/components/quota-gauge';
import { ThemedText } from '@/components/themed-text';
import { Accent, projectColor, Radius, Spacing } from '@/constants/theme';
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
// Bandeau de capacité
// ---------------------------------------------------------------------------

export function CapacityBanner({
  capacity,
  readings,
  accountLabel,
  now,
}: {
  capacity: Capacity;
  readings: readonly QuotaReading[];
  accountLabel: (profileId: string) => string;
  now: number;
}) {
  const theme = useTheme();
  const five = readings.filter((r) => r.window === 'five_hour' && r.profile_id !== 'antigravity');
  const full = capacity.running >= capacity.maxParallel;
  return (
    <View style={[styles.banner, { borderColor: theme.border, backgroundColor: theme.backgroundElement }]}>
      <ThemedText type="small" aria-live="polite">
        <ThemedText type="smallBold" style={full ? { color: Accent.warning } : undefined}>
          Places de travail : {capacity.running}/{capacity.maxParallel} occupées
        </ThemedText>
        {` · ${capacity.queued} en file · ${capacity.open}/${capacity.maxOpen} chantiers ouverts`}
      </ThemedText>
      {capacity.busiestProject > 0 && capacity.busiestProject !== capacity.open && (
        <ThemedText type="code" themeColor="textSecondary">
          Le plafond de {capacity.maxOpen} s’applique à chaque projet (le plus chargé en a {capacity.busiestProject}).
        </ThemedText>
      )}
      {five.length > 0 && (
        <View style={styles.gauges}>
          {five.map((r) => (
            <View key={r.id} style={styles.gauge}>
              <ThemedText type="label" themeColor="textSecondary">
                {accountLabel(r.profile_id)}
              </ThemedText>
              <QuotaGauge reading={r} now={now} compact />
            </View>
          ))}
        </View>
      )}
    </View>
  );
}

// ---------------------------------------------------------------------------
// Schéma d'orchestration
// ---------------------------------------------------------------------------

/** Le Master en haut, relié à ses chantiers actifs ; en liste verticale sur petit écran. */
export function OrchestrationMap({ groups, wide, onOpen }: { groups: OrchestrationGroup[]; wide: boolean; onOpen: (id: string) => void }) {
  const theme = useTheme();
  if (groups.length === 0) {
    return (
      <ThemedText themeColor="textSecondary">
        Aucun chantier actif pour l’instant : le Master n’a rien en cours. Demande-lui un chantier dans la page du projet.
      </ThemedText>
    );
  }
  return (
    <View style={styles.groups}>
      {groups.map((g) => (
        <View key={g.projectId} style={styles.group}>
          <View style={[styles.master, { borderColor: projectColor(g.color), backgroundColor: theme.backgroundElement }]}>
            <ThemedText type="label" themeColor="textSecondary">
              Master
            </ThemedText>
            <ThemedText type="smallBold" numberOfLines={1}>
              {g.name}
            </ThemedText>
          </View>
          <View style={[styles.stem, { backgroundColor: theme.border }]} />
          <View style={wide ? [styles.branchesWide, { borderTopColor: theme.border }] : [styles.branchesNarrow, { borderLeftColor: theme.border }]}>
            {g.nodes.map((n) => (
              <Pressable
                key={n.id}
                role="button"
                aria-label={`${n.title} : ${n.stateLabel}, ${who(n)}`}
                onPress={() => onOpen(n.id)}
                style={({ pressed }) => [
                  styles.node,
                  wide ? styles.nodeWide : styles.nodeNarrow,
                  { borderColor: toneLook(n.tone).color, backgroundColor: theme.backgroundElement },
                  pressed && styles.pressed,
                ]}>
                <View style={styles.row}>
                  <CardDot card={n} />
                  <ThemedText type="smallBold" numberOfLines={1} style={styles.flex}>
                    {n.title}
                  </ThemedText>
                </View>
                <ThemedText type="code" themeColor="textSecondary" numberOfLines={1}>
                  {n.stateLabel} · {who(n)}
                </ThemedText>
              </Pressable>
            ))}
          </View>
        </View>
      ))}
    </View>
  );
}

// ---------------------------------------------------------------------------
// Tableau en colonnes
// ---------------------------------------------------------------------------

export function CardView({ card, projectName, onOpen }: { card: AgentCard; projectName?: string | null; onOpen: (id: string) => void }) {
  const theme = useTheme();
  const color = toneLook(card.tone).color;
  return (
    <Pressable
      role="button"
      aria-label={`${card.title}, ${card.stateLabel}. Ouvrir la fiche.`}
      onPress={() => onOpen(card.id)}
      style={({ pressed }) => [styles.card, { borderColor: theme.border, backgroundColor: theme.backgroundElement, borderLeftColor: color }, pressed && styles.pressed]}>
      <View style={styles.row}>
        <CardDot card={card} />
        <ThemedText type="smallBold" numberOfLines={2} style={styles.flex}>
          {card.title}
        </ThemedText>
      </View>
      <ThemedText type="code" themeColor="textSecondary">
        {card.shortId}
        {projectName ? ` · ${projectName}` : ''}
      </ThemedText>
      <ThemedText type="code" themeColor="textSecondary">
        {card.elapsedText}
      </ThemedText>
      <ThemedText type="code" themeColor="textSecondary">
        Tentative n° {Math.max(1, card.attempt)} · {who(card)}
      </ThemedText>
      <ThemedText type="code" themeColor="textSecondary">
        Tokens : {card.tokens === null ? '—' : formatTokens(card.tokens)}
      </ThemedText>
      {card.state === 'merging' && (
        <ThemedText type="label" style={{ color: Accent.warning }}>
          Fusion en cours
        </ThemedText>
      )}
      {card.attention !== '' && (
        <ThemedText type="code" style={{ color: Accent.warning }} numberOfLines={3}>
          {card.attention}
        </ThemedText>
      )}
    </Pressable>
  );
}

export function Board({
  board,
  wide,
  projectNames,
  onOpen,
}: {
  board: AgentBoardColumn[];
  wide: boolean;
  projectNames: ReadonlyMap<string, string> | null;
  onOpen: (id: string) => void;
}) {
  const theme = useTheme();
  // Sur petit écran, les colonnes vides sont masquées : on ne fait pas défiler du vide.
  const columns = wide ? board : board.filter((c) => c.cards.length > 0);
  return (
    <View style={wide ? styles.boardWide : styles.boardNarrow}>
      {columns.map((col) => (
        <View key={col.id} style={[styles.column, wide ? styles.columnWide : null, { borderColor: theme.border }]}>
          <View style={styles.row}>
            <ThemedText type="label" style={styles.flex}>
              {col.label}
            </ThemedText>
            <ThemedText type="label" themeColor="textSecondary">
              {col.cards.length + col.hidden}
            </ThemedText>
          </View>
          {col.cards.length === 0 && (
            <ThemedText type="code" themeColor="textSecondary">
              Rien ici.
            </ThemedText>
          )}
          {col.cards.map((c) => (
            <CardView key={c.id} card={c} projectName={projectNames?.get(c.projectId) ?? null} onOpen={onOpen} />
          ))}
          {col.hidden > 0 && (
            <ThemedText type="code" themeColor="textSecondary">
              + {col.hidden} plus ancien{col.hidden > 1 ? 's' : ''}
            </ThemedText>
          )}
        </View>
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
            <Pressable role="button" aria-label="Fermer la fiche" hitSlop={8} onPress={onClose} style={styles.close}>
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
  banner: { borderWidth: 1, borderRadius: Radius.large, padding: Spacing.three, gap: Spacing.two },
  gauges: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.three },
  gauge: { minWidth: 140, flexGrow: 1, flexBasis: 140, gap: Spacing.one },
  groups: { gap: Spacing.four },
  group: { alignItems: 'stretch' },
  master: { alignSelf: 'center', minWidth: 180, maxWidth: '100%', borderWidth: 2, borderRadius: Radius.large, padding: Spacing.three, gap: Spacing.half, alignItems: 'center' },
  stem: { width: 2, height: Spacing.three, alignSelf: 'center' },
  branchesWide: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: Spacing.three, borderTopWidth: 2, paddingTop: Spacing.three },
  branchesNarrow: { borderLeftWidth: 2, marginLeft: Spacing.three, paddingLeft: Spacing.three, gap: Spacing.two },
  node: { borderWidth: 1.5, borderRadius: Radius.large, padding: Spacing.two + Spacing.one, gap: Spacing.one, minHeight: 44 },
  nodeWide: { width: 220 },
  nodeNarrow: { alignSelf: 'stretch' },
  card: { borderWidth: 1, borderLeftWidth: 4, borderRadius: Radius.medium, padding: Spacing.two + Spacing.one, gap: Spacing.one },
  boardWide: { flexDirection: 'row', alignItems: 'flex-start', gap: Spacing.two },
  boardNarrow: { gap: Spacing.three },
  column: { borderTopWidth: 2, paddingTop: Spacing.two, gap: Spacing.two },
  columnWide: { flex: 1, minWidth: 0 },
  backdrop: { flex: 1, backgroundColor: 'rgba(22,20,15,0.55)', justifyContent: 'center', alignItems: 'center', padding: Spacing.three },
  sheet: { width: '100%', maxWidth: 640, maxHeight: '90%', borderWidth: 1, borderRadius: Radius.large, padding: Spacing.three, gap: Spacing.two },
  sheetBody: { gap: Spacing.three, paddingBottom: Spacing.three },
  close: { minHeight: 32, justifyContent: 'center', paddingHorizontal: Spacing.two },
  links: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.two, alignItems: 'center' },
  link: { minHeight: 36, paddingHorizontal: Spacing.three, borderWidth: 1, borderRadius: Radius.small, justifyContent: 'center' },
  tlRow: { flexDirection: 'row', gap: Spacing.three },
  tlRail: { alignItems: 'center', width: 12, paddingTop: Spacing.one },
  tlLine: { width: 2, flex: 1, marginTop: Spacing.one },
  tlBody: { flex: 1, minWidth: 0, gap: Spacing.half, paddingBottom: Spacing.three },
});
