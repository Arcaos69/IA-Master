import { isApiTool, parseRepoUrl, repoFullName, shortProfileLabel, weekActivity } from '@ia-master/core';
import { Link, Stack, useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import Animated, { FadeInDown } from 'react-native-reanimated';

import { ChantierList, QuotaStrip, WeekStrip } from '@/components/atelier-widgets';
import { CI_LOOK, CiPill } from '@/components/ci-pill';
import { EngineStatusCard } from '@/components/engine-status';
import { QuestionAlert } from '@/components/question-parts';
import { Screen } from '@/components/screen';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Button } from '@/components/ui/button';
import { StatusBar } from '@/components/ui/status-bar';
import { Accent, LinkTap, projectColor, Radius, Spacing } from '@/constants/theme';
import { useAsync } from '@/hooks/use-async';
import { useEngines } from '@/hooks/use-engines';
import { useProjectsCi } from '@/hooks/use-projects-ci';
import { useQuotas } from '@/hooks/use-quotas';
import { useTheme } from '@/hooks/use-theme';
import { chatHref, createChat, listChats } from '@/lib/chat';
import { listActiveChantiers, listActivityStamps, listProjects, listReviewTasks } from '@/lib/data';
import { errorMessage } from '@/lib/errors';
import { useOpenQuestions } from '@/lib/open-questions';

/** Accueil : reprendre là où tu t'étais arrêté, voir tes projets en cours. */
export default function AtelierScreen() {
  const router = useRouter();
  const theme = useTheme();
  const projects = useAsync(listProjects);
  const chats = useAsync(useCallback(() => listChats(), []));
  const review = useAsync(listReviewTasks);
  const active = useAsync(listActiveChantiers);
  const activity = useAsync(listActivityStamps);
  const { targets } = useEngines();
  const quotas = useQuotas();
  const projectsCi = useProjectsCi(projects.data);
  const { questions, refresh: refreshQuestions } = useOpenQuestions();
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useFocusEffect(
    useCallback(() => {
      projects.reload();
      chats.reload();
      review.reload();
      active.reload();
      activity.reload();
      refreshQuestions();
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []),
  );

  async function startNew() {
    setCreating(true);
    setError(null);
    try {
      const chat = await createChat();
      router.push(`/atelier/discussions/${chat.id}`);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setCreating(false);
    }
  }

  const last = chats.data?.[0];
  const recent = chats.data?.slice(1, 4) ?? [];
  // Un compte par profil connu, Claude d'abord, Gemini (secours manuel) en dernier.
  // Sans les IA gratuites (Groq, OpenRouter), qui n'ont pas de quota mesuré.
  const measurable = targets.filter((t) => !isApiTool(t.profile.tool));
  const accounts = Array.from(new Set([...measurable.map((t) => t.profile.id), ...quotas.readings.map((r) => r.profile_id)]))
    .sort((a, b) => Number(a === 'antigravity') - Number(b === 'antigravity') || a.localeCompare(b))
    .map((id) => ({
      id,
      label: shortProfileLabel(
        targets.find((t) => t.profile.id === id)?.profile.label ?? (id === 'antigravity' ? 'Gemini' : id),
      ),
    }));
  const week = weekActivity(activity.data ?? [], new Date(quotas.now));
  const today = new Date().toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' });

  return (
    <Screen>
      <Stack.Screen options={{ title: 'Atelier' }} />

      <View style={styles.header}>
        <ThemedText type="label" themeColor="textSecondary">
          {today}
        </ThemedText>
        <ThemedText type="title">Atelier</ThemedText>
      </View>

      {questions.map((q) => (
        <QuestionAlert key={q.message_id} question={q} />
      ))}

      {last && (
        <Animated.View entering={FadeInDown.duration(350)}>
          <Link href={chatHref(last)} asChild>
            <Pressable style={({ pressed }) => pressed && styles.pressed}>
              <View style={[styles.resume, { borderColor: Accent.primary, backgroundColor: theme.backgroundElement }]}>
                <ThemedText type="label" style={{ color: theme.accentText }}>
                  Reprendre
                </ThemedText>
                <ThemedText type="heading" numberOfLines={2}>
                  {last.title}
                </ThemedText>
                <ThemedText type="small" themeColor="textSecondary">
                  {last.projectName ? `${last.projectName} · ` : ''}
                  {formatWhen(last.updated_at)}
                </ThemedText>
              </View>
            </Pressable>
          </Link>
        </Animated.View>
      )}

      {(review.data?.length ?? 0) > 0 && (
        <Animated.View entering={FadeInDown.delay(60).duration(350)} style={styles.section}>
          <ThemedText type="label" themeColor="textSecondary">
            À toi de jouer · {review.data!.length}
          </ThemedText>
          <ChantierList tasks={review.data!} mode="attention" />
        </Animated.View>
      )}

      {(active.data?.length ?? 0) > 0 && (
        <Animated.View entering={FadeInDown.delay(90).duration(350)} style={styles.section}>
          <ThemedText type="label" themeColor="textSecondary">
            Le Master travaille · {active.data!.length}
          </ThemedText>
          <ChantierList tasks={active.data!} mode="state" />
        </Animated.View>
      )}

      <View style={styles.duo}>
        <Animated.View entering={FadeInDown.delay(120).duration(350)} style={[styles.section, styles.duoItem]}>
          <View style={styles.sectionHead}>
            <ThemedText type="label" themeColor="textSecondary">
              Comptes
            </ThemedText>
            <Link href="/quotas" style={LinkTap}>
              <ThemedText type="linkPrimary">Détail</ThemedText>
            </Link>
          </View>
          <QuotaStrip accounts={accounts} readings={quotas.readings} now={quotas.now} />
          <EngineStatusCard compact />
        </Animated.View>
        <Animated.View entering={FadeInDown.delay(180).duration(350)} style={[styles.section, styles.duoItem]}>
          <View style={styles.sectionHead}>
            <ThemedText type="label" themeColor="textSecondary">
              Ta semaine
            </ThemedText>
          </View>
          <WeekStrip days={week} />
        </Animated.View>
      </View>

      <View style={styles.section}>
        <View style={styles.sectionHead}>
          <ThemedText type="label" themeColor="textSecondary">
            Projets en cours
          </ThemedText>
          <Link href="/projets" style={LinkTap}>
            <ThemedText type="linkPrimary">Tous les projets</ThemedText>
          </Link>
        </View>
        {projects.error && <ThemedText style={styles.error}>{projects.error}</ThemedText>}
        {projects.data?.length === 0 && (
          <ThemedText type="small" themeColor="textSecondary">
            Aucun projet pour l’instant. Crée-en un dans l’onglet Projets.
          </ThemedText>
        )}
        {projects.data
          ?.filter((p) => p.status === 'active')
          .slice(0, 6)
          .map((project, i) => {
            const done = project.totalTasks - project.openTasks;
            const repo = parseRepoUrl(project.repo_url);
            const line = repo ? projectsCi[repoFullName(repo)] : undefined;
            const ci = line && 'state' in line && line.state !== 'none' ? line : null;
            return (
              <Animated.View key={project.id} entering={FadeInDown.delay(80 * (i + 1)).duration(350)}>
                <Link href={`/projets/${project.id}`} asChild>
                  <Pressable style={({ pressed }) => pressed && styles.pressed}>
                    <ThemedView
                      type="backgroundElement"
                      style={[styles.project, { borderLeftColor: projectColor(project.color) }]}>
                      <View style={styles.projectRow}>
                        <ThemedText type="smallBold" style={styles.flex} numberOfLines={1}>
                          {project.name}
                        </ThemedText>
                        {ci && (
                          <CiPill
                            state={ci.state}
                            label={`${CI_LOOK[ci.state].label}${ci.failed.length ? ` : ${ci.failed.join(', ')}` : ''}`}
                          />
                        )}
                        <ThemedText type="code" themeColor="textSecondary">
                          {project.totalTasks === 0 ? '—' : `${done}/${project.totalTasks}`}
                        </ThemedText>
                      </View>
                      <StatusBar counts={project.byStatus} color={projectColor(project.color)} />
                    </ThemedView>
                  </Pressable>
                </Link>
              </Animated.View>
            );
          })}
      </View>

      <View style={styles.section}>
        <View style={styles.sectionHead}>
          <ThemedText type="label" themeColor="textSecondary">
            Discussions
          </ThemedText>
          <Link href="/atelier/discussions" style={LinkTap}>
            <ThemedText type="linkPrimary">Toutes les discussions</ThemedText>
          </Link>
        </View>
        {(chats.error || error) && <ThemedText style={styles.error}>{chats.error ?? error}</ThemedText>}
        {recent.map((chat) => (
          <Link key={chat.id} href={chatHref(chat)} asChild>
            <Pressable style={({ pressed }) => pressed && styles.pressed}>
              <View style={[styles.row, { borderColor: theme.border }]}>
                <ThemedText type="small" style={styles.flex} numberOfLines={1}>
                  {chat.title}
                </ThemedText>
                <ThemedText type="code" themeColor="textSecondary">
                  {formatWhen(chat.updated_at)}
                </ThemedText>
              </View>
            </Pressable>
          </Link>
        ))}
        <View style={styles.actions}>
          <Button variant="outline" label="Nouvelle discussion libre" onPress={startNew} loading={creating} />
        </View>
      </View>
    </Screen>
  );
}

function formatWhen(iso: string): string {
  const date = new Date(iso);
  const minutes = Math.round((Date.now() - date.getTime()) / 60000);
  if (minutes < 1) return 'à l’instant';
  if (minutes < 60) return `il y a ${minutes} min`;
  if (minutes < 60 * 24) return `il y a ${Math.round(minutes / 60)} h`;
  return date.toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });
}

const styles = StyleSheet.create({
  header: { gap: Spacing.one },
  resume: {
    padding: Spacing.four,
    borderRadius: Radius.large,
    borderLeftWidth: 4,
    gap: Spacing.two,
  },
  section: { gap: Spacing.two },
  sectionHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 28 },
  // Côte à côte sur grand écran, l'un sous l'autre sur téléphone.
  duo: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.four },
  duoItem: { flexGrow: 1, flexShrink: 1, flexBasis: 300, minWidth: 0 },
  project: { padding: Spacing.three, borderRadius: Radius.large, gap: Spacing.two, borderLeftWidth: 3 },
  projectRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    paddingVertical: Spacing.two + Spacing.one,
    borderBottomWidth: StyleSheet.hairlineWidth,
    minHeight: 44,
  },
  actions: { flexDirection: 'row', justifyContent: 'flex-start', paddingTop: Spacing.two },
  flex: { flex: 1 },
  pressed: { opacity: 0.7 },
  error: { color: Accent.danger },
});
