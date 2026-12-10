import { chantierTone, MASTER_MODEL, MASTER_QUICK_ACTIONS, type Project, type Task } from '@ia-master/core';
import { Link, Stack, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { type ReactNode, useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Platform, Pressable, ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ChatView } from '@/components/chat-view';
import { countByStatus, ProjectPanel } from '@/components/project-panel';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Accent, LinkTap, projectColor, Radius, Spacing } from '@/constants/theme';
import { useAsync } from '@/hooks/use-async';
import { useTheme } from '@/hooks/use-theme';
import { getOrCreateMasterChat } from '@/lib/chat';
import { watchTasks } from '@/lib/chantiers';
import { getProject, listTasks } from '@/lib/data';

/** À partir de cette largeur, les infos du projet restent à droite de la conversation ; en dessous, elles se replient. */
const SIDE_PANEL_MIN = 1000;
const SIDE_PANEL_WIDTH = 400;
const isWeb = Platform.OS === 'web';

/**
 * La page d'un projet s'ouvre sur la conversation « Master » : Claude Opus (réflexion élevée) qui discute avec Antoine,
 * découpe le travail en chantiers, lance Claude Code, relit les rapports et fusionne. Les infos du projet sont à côté
 * (grand écran) ou repliables au-dessus (téléphone).
 */
export default function ProjetScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { width } = useWindowDimensions();
  const theme = useTheme();
  const wide = width >= SIDE_PANEL_MIN;
  const project = useAsync(useCallback(() => getProject(id), [id]));
  const tasks = useAsync(useCallback(() => listTasks(id), [id]));
  const master = useAsync(useCallback(() => getOrCreateMasterChat(id), [id]));
  const reloadProject = project.reload;
  const reloadTasks = tasks.reload;
  const reloadMaster = master.reload;

  useFocusEffect(
    useCallback(() => {
      reloadTasks();
      reloadProject();
    }, [reloadTasks, reloadProject]),
  );

  // Les chantiers avancent sans qu'on touche à rien : temps réel, avec une relecture de secours toutes les 20 secondes.
  useEffect(() => {
    const stop = watchTasks({ projectId: id }, reloadTasks);
    const timer = setInterval(reloadTasks, 20_000);
    return () => {
      stop();
      clearInterval(timer);
    };
  }, [id, reloadTasks]);

  const onProjectChanged = useCallback(() => {
    reloadProject();
    reloadMaster();
  }, [reloadProject, reloadMaster]);

  const error = project.error ?? master.error ?? tasks.error;
  const list = tasks.data ?? [];

  if (!project.data || !master.data) {
    return (
      <ThemedView style={styles.center}>
        <Stack.Screen options={{ title: project.data?.name ?? 'Projet' }} />
        {error ? <ThemedText style={styles.error}>{error}</ThemedText> : <ActivityIndicator color={Accent.primary} />}
      </ThemedView>
    );
  }

  const chat = (
    <ChatView
      chatId={master.data.id}
      master
      pilot={{ model: MASTER_MODEL, effortLabel: 'Réflexion élevée' }}
      quickActions={MASTER_QUICK_ACTIONS}
      emptyText={
        project.data.repo_url
          ? 'Dis au Master ce que tu veux faire sur ce projet. Il découpe le travail en chantiers, lance Claude Code, relit et fusionne : tu n’as rien à copier.'
          : 'Choisis d’abord le dépôt GitHub du projet (carte « GitHub »). Ensuite, dis au Master ce que tu veux faire : il s’occupe du reste.'
      }
      compactTop={!wide && isWeb}
      header={<MasterHeader project={project.data} error={error} />}
    />
  );

  return (
    <>
      <Stack.Screen options={{ title: project.data.name }} />
      {wide ? (
        <ThemedView style={styles.split}>
          <View style={styles.chatColumn}>{chat}</View>
          <ScrollView
            style={[styles.side, { borderLeftColor: theme.border }]}
            contentContainerStyle={styles.sideContent}
            keyboardShouldPersistTaps="handled">
            <ProjectPanel project={project.data} tasks={list} onProjectChanged={onProjectChanged} />
          </ScrollView>
        </ThemedView>
      ) : (
        <NarrowLayout project={project.data} tasks={list} onProjectChanged={onProjectChanged}>
          {chat}
        </NarrowLayout>
      )}
    </>
  );
}

/** En-tête de la conversation : retour aux projets, rôle du Master, alertes (dépôt manquant, chantiers qui attendent). */
function MasterHeader({ project, error }: { project: Project; error: string | null }) {
  const color = projectColor(project.color);
  return (
    <View style={styles.header}>
      {isWeb && (
        <Link href="/projets" style={LinkTap}>
          <ThemedText type="linkPrimary">← Projets</ThemedText>
        </Link>
      )}
      <View style={styles.titleRow}>
        <View style={[styles.swatch, { backgroundColor: color }]} />
        <View style={styles.flex}>
          {isWeb && <ThemedText type="subtitle">Master · {project.name}</ThemedText>}
          <ThemedText type="small" themeColor="textSecondary">
            Claude Opus, réflexion élevée. Il discute avec toi, écrit les prompts, lance Claude Code, relit les rapports et
            fusionne les PR.
          </ThemedText>
        </View>
      </View>
      {!project.repo_url && (
        <ThemedText type="small" style={styles.warning}>
          Pas de dépôt GitHub : le Master ne peut lancer aucun chantier. Choisis le dépôt dans la carte « GitHub ».
        </ThemedText>
      )}
      {error && <ThemedText style={styles.error}>{error}</ThemedText>}
    </View>
  );
}

/**
 * Téléphone : une barre « Infos du projet » reste en haut de l'écran, hors de la conversation qui défile. Elle dit déjà
 * ce qui compte ; un appui déplie les infos à la place de la conversation (qui reste en mémoire, avec ton brouillon).
 */
function NarrowLayout({
  project,
  tasks,
  onProjectChanged,
  children,
}: {
  project: Project;
  tasks: Task[];
  onProjectChanged: () => void;
  children: ReactNode;
}) {
  const theme = useTheme();
  const [open, setOpen] = useState(false);
  const insets = useSafeAreaInsets();
  const counts = countByStatus(tasks);
  const waiting = tasks.filter((t) => chantierTone(t) === 'attention' || chantierTone(t) === 'failed').length;
  // Ce qui demande Antoine d'abord : la phrase est coupée sur un petit écran.
  const summary = [
    waiting ? `${waiting} à toi de jouer` : null,
    counts.in_progress ? `${counts.in_progress} en cours` : null,
    tasks.length ? `${counts.done}/${tasks.length} finis` : 'Aucun chantier',
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <ThemedView style={styles.flex}>
      <View style={[styles.bar, isWeb && { paddingTop: Spacing.six + Spacing.three + insets.top }]}>
        <Pressable
          role="button"
          aria-expanded={open}
          aria-label={`${open ? 'Replier' : 'Déplier'} les infos du projet`}
          onPress={() => setOpen((v) => !v)}
          style={({ pressed }) => [
            styles.toggle,
            { borderColor: waiting ? Accent.warning : theme.border, backgroundColor: theme.backgroundElement },
            pressed && styles.pressed,
          ]}>
          <View style={styles.flex}>
            <ThemedText type="label">Infos du projet</ThemedText>
            <ThemedText type="small" themeColor="textSecondary" numberOfLines={1}>
              {summary}
            </ThemedText>
          </View>
          <ThemedText type="label" style={{ color: theme.accentText }}>
            {open ? 'Retour au Master' : 'Déplier'}
          </ThemedText>
        </Pressable>
      </View>
      {open && (
        <ScrollView style={styles.flex} contentContainerStyle={styles.infoScroll} keyboardShouldPersistTaps="handled">
          <ProjectPanel project={project} tasks={tasks} onProjectChanged={onProjectChanged} />
        </ScrollView>
      )}
      <View style={[styles.flex, open && styles.hidden]}>{children}</View>
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: Spacing.four },
  flex: { flex: 1, gap: Spacing.half },
  split: { flex: 1, flexDirection: 'row' },
  chatColumn: { flex: 1, minWidth: 0 },
  side: { width: SIDE_PANEL_WIDTH, flexGrow: 0, borderLeftWidth: StyleSheet.hairlineWidth },
  sideContent: {
    padding: Spacing.four,
    // Sur le web, la barre d'onglets flotte en haut de la page.
    paddingTop: isWeb ? Spacing.six + Spacing.four : Spacing.four,
    paddingBottom: Spacing.six,
  },
  header: { gap: Spacing.two, paddingBottom: Spacing.two },
  titleRow: { flexDirection: 'row', gap: Spacing.three, alignItems: 'stretch' },
  swatch: { width: 8, borderRadius: Radius.small },
  bar: {
    paddingHorizontal: Spacing.four,
    paddingTop: isWeb ? Spacing.six + Spacing.three : Spacing.two,
    paddingBottom: Spacing.two,
  },
  infoScroll: { padding: Spacing.four, paddingBottom: Spacing.six },
  hidden: { display: 'none' },
  toggle: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.three,
    minHeight: 52,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two,
    borderWidth: 1,
    borderRadius: Radius.large,
  },
  pressed: { opacity: 0.7 },
  warning: { color: Accent.warning },
  error: { color: Accent.danger },
});
