import {
  activeClaudeFocus,
  activeClaudeUrgence,
  bestClaudeAccount,
  focusFromChoice,
  formatDuration,
  formatParisClock,
  isApiTool,
  resumeNowCheck,
  shortProfileLabel,
  urgenceFromChoice,
} from '@ia-master/core';
import { Link, Stack } from 'expo-router';
import { StyleSheet, View } from 'react-native';
import Animated from 'react-native-reanimated';

import { CreditReportToggle } from '@/components/credit-report-toggle';
import { FocusCard } from '@/components/focus-card';
import { QuotaGauge } from '@/components/quota-gauge';
import { ResumeNowAction } from '@/components/resume-now';
import { Screen } from '@/components/screen';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { UrgenceCard } from '@/components/urgence-card';
import { UsageCard } from '@/components/usage-card';
import { enter } from '@/constants/motion';
import { Accent, Radius, Spacing } from '@/constants/theme';
import { useEngines } from '@/hooks/use-engines';
import { useQuotas } from '@/hooks/use-quotas';
import { useRefreshOnReturn } from '@/hooks/use-refresh';
import { useTheme } from '@/hooks/use-theme';
import { useAiChoice } from '@/lib/ai-choices';

/** Ce qu'il reste sur chaque compte, d'après les outils officiels uniquement. */
export default function QuotasScreen() {
  const theme = useTheme();
  const { targets, anyOnline, loading: enginesLoading } = useEngines();
  const { readings, resumes, cancel, loading, error, now } = useQuotas();

  // Un compte par profil connu (moteur) ou mesuré, Claude d'abord.
  // Les IA gratuites (Groq, OpenRouter) n'ont pas de quota mesuré : elles ne sont pas des comptes à suivre.
  const measurable = targets.filter((t) => !isApiTool(t.profile.tool));
  const ids = Array.from(new Set([...measurable.map((t) => t.profile.id), ...readings.map((r) => r.profile_id)])).sort(
    (a, b) => Number(a === 'antigravity') - Number(b === 'antigravity') || a.localeCompare(b),
  );
  const label = (id: string) =>
    shortProfileLabel(targets.find((t) => t.profile.id === id)?.profile.label ?? (id === 'antigravity' ? 'Gemini' : id));
  const claudeIds = ids.filter((id) => id !== 'antigravity');
  // Ceux sur lesquels le moteur peut démarrer un chantier.
  const readyClaude = targets.filter((t) => t.profile.tool === 'claude').map((t) => t.profile.id);
  const aiChoice = useAiChoice();
  const focus = focusFromChoice(aiChoice.data);
  const urgence = urgenceFromChoice(aiChoice.data);
  const urgent = activeClaudeUrgence(urgence, now) !== null;
  const best = bestClaudeAccount(readings, claudeIds, now, focus);
  // Activé ou arrêté depuis un autre appareil : relu quand on revient sur l'écran.
  useRefreshOnReturn(aiChoice.reload);
  // À la toute première ouverture seulement (ensuite le cache répond) : tout apparaît d'un coup, sans cartes qui se
  // poussent les unes les autres ni mode affiché comme inactif avant d'avoir été lu.
  const ready = !loading && !enginesLoading && !aiChoice.loading;

  return (
    <Screen title="Quotas">
      <Stack.Screen options={{ title: 'Quotas' }} />
      <ThemedText type="small" themeColor="textSecondary">
        Chiffres lus dans Claude Code et Antigravity eux-mêmes : pour Claude après chaque réponse, au hello de 6 h et
        toutes les 5 min ; pour Gemini toutes les 15 min. Quand un outil ne donne pas de pourcentage, seul l’état
        s’affiche.{' '}
        {urgent
          ? 'Urgence active : la tâche ne passe sur un autre compte Claude que quand le sien est à 100 % ou refusé, et reprend toute seule à la remise à zéro si tous sont pleins.'
          : 'Quand un compte Claude a 10 % ou moins de marge, la tâche passe sur l’autre compte, ou reprend toute seule à la remise à zéro. Le mode focus force un seul compte Claude jusqu’à 100 % de sa semaine.'}
      </ThemedText>

      {error && <ThemedText style={styles.error}>{error}</ThemedText>}
      {aiChoice.error && (
        <ThemedText type="smallBold" role="status">
          Réglages Focus et Urgence non relus : ce qui est affiché peut dater.
        </ThemedText>
      )}

      {!ready && <Skeleton count={3} height={120} />}

      {ready && <FocusCard claudeIds={claudeIds} label={label} focus={focus} readings={readings} now={now} urgenceActive={urgent} />}

      {ready && (claudeIds.length > 0 || urgent) && (
        <UrgenceCard urgence={urgence} focusActive={activeClaudeFocus(focus, readings, claudeIds, now) !== null} now={now} />
      )}

      {ready && best && (
        <View style={[styles.best, { borderColor: Accent.primary, backgroundColor: theme.backgroundElement }]}>
          <ThemedText type="label" style={{ color: theme.accentText }}>
            À utiliser maintenant
          </ThemedText>
          <ThemedText type="heading">{label(best)}</ThemedText>
        </View>
      )}

      {ready && resumes.length > 0 && (
        <ThemedView type="backgroundElement" style={styles.card}>
          <ThemedText type="heading">Reprises programmées</ThemedText>
          {resumes.map((r) => {
            const at = new Date(r.prevue_a);
            return (
              <View key={r.id} style={styles.resume}>
                {r.task ? <ThemedText type="smallBold">{r.task.title}</ThemedText> : null}
                <ThemedText>
                  À {formatParisClock(at)} sur {label(r.profile_id)}
                  {at.getTime() > now ? ` (dans ${formatDuration(at.getTime() - now)})` : ' (dans un instant)'}
                </ThemedText>
                {r.raison ? (
                  <ThemedText type="small" themeColor="textSecondary">
                    {r.raison}
                  </ThemedText>
                ) : null}
                {r.task_id ? (
                  <ResumeNowAction
                    check={resumeNowCheck({
                      readings,
                      claudeIds: readyClaude,
                      resumeProfileId: r.profile_id,
                      now,
                      focus,
                      urgence,
                      paused: !!r.task?.paused_at,
                      offline: !enginesLoading && !anyOnline,
                    })}
                    onResume={() => cancel(r.id)}
                  />
                ) : (
                  <Button label="Annuler" variant="outline" onPress={() => cancel(r.id)} />
                )}
              </View>
            );
          })}
        </ThemedView>
      )}

      {ready && ids.length === 0 && (
        <ThemedText themeColor="textSecondary">Aucun compte connecté pour l’instant. Va dans{' '}
          <Link href="/reglages/serveur" withAnchor>
            <ThemedText type="linkPrimary">Réglages</ThemedText>
          </Link>
          .
        </ThemedText>
      )}

      {ready && ids.map((id, i) => {
        const own = readings.filter((r) => r.profile_id === id);
        return (
          <Animated.View key={id} entering={enter(i)}>
            <ThemedView type="backgroundElement" style={styles.card}>
              <View style={styles.cardHead}>
                <ThemedText type="heading" style={styles.flex}>
                  {label(id)}
                </ThemedText>
                {id === 'antigravity' && (
                  <ThemedText type="label" themeColor="textSecondary">
                    secours manuel
                  </ThemedText>
                )}
              </View>
              {own.length === 0 ? (
                <ThemedText type="small" themeColor="textSecondary">
                  Pas encore de mesure.{' '}
                  {id === 'antigravity'
                    ? 'La première arrive dans les 15 minutes après la mise à jour du serveur.'
                    : 'La première arrive après ta prochaine réponse avec ce compte, ou au hello de 6 h en semaine.'}
                </ThemedText>
              ) : (
                own.map((r) => <QuotaGauge key={r.id} reading={r} now={now} />)
              )}
            </ThemedView>
          </Animated.View>
        );
      })}

      {ready && <UsageCard />}

      {ready && <CreditReportToggle />}
    </Screen>
  );
}

const styles = StyleSheet.create({
  best: { borderLeftWidth: 4, borderRadius: Radius.large, padding: Spacing.three, gap: Spacing.one },
  card: { borderRadius: Radius.large, padding: Spacing.three, gap: Spacing.three },
  cardHead: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two },
  flex: { flex: 1, minWidth: 0 },
  resume: { gap: Spacing.one },
  error: { color: Accent.danger },
});
