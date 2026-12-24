import {
  githubSummary,
  modelsSummary,
  notificationsSummary,
  serverState,
  serverSummary,
  SETTINGS_SECTIONS,
  type SettingsSectionId,
  settingsTodos,
  THEME_LABELS,
  VOICE_SPEED_LABELS,
} from '@ia-master/core';
import { Link } from 'expo-router';
import { Platform, StyleSheet, View } from 'react-native';

import { OnlineDot } from '@/components/engine-status';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { AsyncButton, Button } from '@/components/ui/button';
import { Touchable } from '@/components/ui/touchable';
import { Accent, Radius, Spacing, Touch } from '@/constants/theme';
import { useAsync } from '@/hooks/use-async';
import { useThemePreference } from '@/hooks/use-color-scheme';
import { useEngines } from '@/hooks/use-engines';
import { useGithub } from '@/hooks/use-github';
import { useServerCommands } from '@/hooks/use-server-commands';
import { useTheme } from '@/hooks/use-theme';
import { useVoicePreferences } from '@/hooks/use-voice-preferences';
import { useAiChoice } from '@/lib/ai-choices';
import { useAuth } from '@/lib/auth';
import { desktopNotificationsEnabled } from '@/lib/desktop-notifications';
import { githubStatus } from '@/lib/github';
import { deviceState } from '@/lib/push';
import { sendCommand } from '@/lib/server';
import { supabase } from '@/lib/supabase';

type Props = {
  /** Grand écran : rubrique affichée à droite du menu. Absente sur la page d'accueil d'un petit écran. */
  active?: SettingsSectionId;
};

/**
 * Accueil des Réglages : état du serveur, « À régler », une ligne par rubrique et le compte. Ne lit que ce que les
 * résumés demandent (mêmes caches que les cartes).
 */
export function SettingsMenu({ active }: Props) {
  const { session } = useAuth();
  const theme = useTheme();
  const engines = useEngines();
  const choice = useAiChoice();
  const github = useGithub(githubStatus, 'github-status');
  const device = useAsync(deviceState, 'push-device');
  const { preference } = useThemePreference();
  const { prefs } = useVoicePreferences();

  const server = serverState(engines.known, engines.now);
  const githubData = github.error ? null : github.data;
  const todos = settingsTodos(server, githubData);

  let notifications: string | null = null;
  if (device.data && !device.error) {
    notifications = device.data.kind === 'desktop' ? (desktopNotificationsEnabled() ? 'on' : 'off') : device.data.kind;
  }

  const summaries: Record<SettingsSectionId, string | null> = {
    serveur: serverSummary(server),
    modeles: modelsSummary(
      engines.known ? engines.targets.map((t) => t.profile) : undefined,
      choice.loading || choice.error ? undefined : choice.data,
    ),
    notifications: notificationsSummary(notifications),
    apparence: `Thème : ${THEME_LABELS[preference]}`,
    voix: `Vitesse : ${VOICE_SPEED_LABELS[prefs.speed]}`,
    github: githubSummary(githubData),
    avance: Platform.OS === 'web' ? 'Clés API, connecteur, applications' : 'Clés API, connecteur',
  };

  return (
    <View style={styles.menu}>
      <ServerHeader engines={engines} />

      {todos.length > 0 && (
        <ThemedView type="backgroundElement" style={styles.card}>
          <ThemedText type="smallBold">À régler</ThemedText>
          {todos.map((t) => (
            <Link key={t.key} href={`/reglages/${t.section}`} replace={!!active} asChild>
              <Touchable role="link" style={styles.todo}>
                <ThemedText type="small" style={styles.todoText}>
                  {t.label}
                </ThemedText>
                <ThemedText aria-hidden themeColor="textSecondary">
                  ›
                </ThemedText>
              </Touchable>
            </Link>
          ))}
        </ThemedView>
      )}

      <View role="navigation" aria-label="Rubriques des réglages" style={styles.rows}>
        {SETTINGS_SECTIONS.map((s) => {
          const current = s.id === active;
          return (
            <Link key={s.id} href={`/reglages/${s.id}`} replace={!!active} asChild>
              <Touchable
                role="link"
                {...(current ? ({ 'aria-current': 'page' } as object) : {})}
                style={StyleSheet.flatten([
                  styles.row,
                  {
                    backgroundColor: current ? theme.backgroundSelected : theme.backgroundElement,
                    borderColor: current ? Accent.primary : 'transparent',
                  },
                ])}>
                <View style={styles.texts}>
                  <ThemedText type="smallBold">{s.name}</ThemedText>
                  {summaries[s.id] && (
                    <ThemedText type="small" themeColor="textSecondary">
                      {summaries[s.id]}
                    </ThemedText>
                  )}
                </View>
                <ThemedText aria-hidden themeColor="textSecondary">
                  ›
                </ThemedText>
              </Touchable>
            </Link>
          );
        })}
      </View>

      <View style={styles.account}>
        <ThemedText type="small" themeColor="textSecondary">
          Connecté en tant que {session?.user.email}
        </ThemedText>
        <Button variant="secondary" label="Se déconnecter" onPress={() => supabase?.auth.signOut()} />
      </View>
    </View>
  );
}

/** État du serveur et mise à jour : même commande et même suivi que la carte « Mon serveur IA ». */
function ServerHeader({ engines }: { engines: ReturnType<typeof useEngines> }) {
  const state = serverState(engines.known, engines.now);
  const servers = state.kind === 'online' ? state.servers : [];
  const ids = servers.map((s) => s.id).join(',');
  const { commands, error, act } = useServerCommands(ids, engines.reload);
  // La liste va de la plus récente à la plus ancienne : la première « update » de chaque serveur fait foi.
  const updates = servers.map((s) => commands.find((c) => c.kind === 'update' && c.engine_id === s.id));
  const updating = updates.some((c) => c?.status === 'pending' || c?.status === 'running');
  const failed = updates.find((c) => c?.status === 'error');
  const message = engines.error ?? error ?? (failed ? (failed.message ?? 'La mise à jour a échoué.') : null);

  const label = {
    unknown: engines.error ? 'Serveur : état inconnu' : 'Serveur : vérification…',
    none: 'Aucun serveur installé',
    offline: 'Serveur hors ligne',
    online: 'Serveur en ligne',
  }[state.kind];

  return (
    <ThemedView type="backgroundElement" style={styles.card}>
      <View style={styles.header}>
        <View style={styles.state}>
          {(state.kind === 'online' || state.kind === 'offline') && <OnlineDot online={state.kind === 'online'} />}
          <ThemedText type="smallBold">{label}</ThemedText>
        </View>
        {state.kind === 'online' && (
          <AsyncButton
            variant="outline"
            label="Mettre à jour"
            loading={updating}
            onPress={() =>
              act(async () => {
                for (const s of servers) await sendCommand(s.id, 'update');
              })
            }
          />
        )}
      </View>
      {updating && (
        <ThemedText type="small" themeColor="textSecondary" aria-live="polite">
          Mise à jour en cours…
        </ThemedText>
      )}
      {message && (
        <ThemedText type="small" style={styles.error} aria-live="polite">
          {message}
        </ThemedText>
      )}
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  menu: { gap: Spacing.three },
  card: { padding: Spacing.three, borderRadius: Radius.large, gap: Spacing.two },
  header: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: Spacing.two },
  state: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two },
  todo: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two, minHeight: Touch },
  todoText: { flex: 1 },
  rows: { gap: Spacing.two },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.two,
    minHeight: 56,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two,
    borderRadius: Radius.large,
    borderWidth: 2,
  },
  texts: { flex: 1, minWidth: 0 },
  account: { alignItems: 'flex-start', gap: Spacing.one },
  error: { color: Accent.danger },
});
