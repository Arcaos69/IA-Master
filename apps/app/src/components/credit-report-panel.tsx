import {
  buildCreditReport,
  compareSince,
  compareWeeks,
  CREDIT_HISTORY_DAYS,
  formatCost,
  formatLine,
  formatNumber,
  masterMessage,
  MASTER_SUMMARY_MAX_CHARS,
  masterInitialChoice,
  focusFromChoice,
  urgenceFromChoice,
  REASON_LABELS,
  savedChoice,
  snapshotOf,
  UNIT_LABELS,
  type Comparison,
  type CreditReport,
  type Loss,
  type Project,
} from '@ia-master/core';
import { useRouter } from 'expo-router';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Button } from '@/components/ui/button';
import { Chip } from '@/components/ui/chip';
import { Accent, Radius, Spacing, Touch } from '@/constants/theme';
import { useEngines } from '@/hooks/use-engines';
import { useQuotas } from '@/hooks/use-quotas';
import { useTheme } from '@/hooks/use-theme';
import { useAiChoice } from '@/lib/ai-choices';
import { getOrCreateMasterChat, sendMessage } from '@/lib/chat';
import { loadCreditData, saveSnapshot, savedSnapshots, type CreditData } from '@/lib/credit-report';
import { errorMessage } from '@/lib/errors';

const dateTime = new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });

/** Chantiers cités sous une perte : les 5 plus chers au plus. */
const LINKED_TASKS = 5;

/**
 * Le « Bilan des crédits » : lu une seule fois à l'ouverture du panneau (jamais au chargement de la page), puis calculé
 * sur l'appareil. Aucune IA n'est appelée, sauf si Antoine demande l'avis du Master.
 */
export function CreditReportPanel({ projectId, projects }: { projectId: string | null; projects: Project[] }) {
  const [attempt, setAttempt] = useState(0);
  // Le résultat porte la clé de la demande : celui d'un autre projet ne s'affiche jamais sous le nouveau.
  const key = `${projectId ?? ''}|${attempt}`;
  const [result, setResult] = useState<{
    key: string;
    data?: CreditData;
    error?: string;
    previousAt?: number | null;
    since?: Comparison | null;
  } | null>(null);

  useEffect(() => {
    let stale = false;
    loadCreditData(projectId).then(
      (loaded) => {
        if (stale) return;
        // Le bilan précédent sert à la comparaison ; le nouveau est gardé pour la prochaine fois.
        const previous = savedSnapshots(projectId)[0] ?? null;
        const since = previous ? compareSince(previous, loaded.report, loaded.now) : null;
        if (loaded.report.replyCount > 0) saveSnapshot(projectId, snapshotOf(loaded.report, loaded.now));
        setResult({ key, data: loaded, previousAt: previous?.at ?? null, since });
      },
      (e) => {
        if (!stale) setResult({ key, error: errorMessage(e) });
      },
    );
    return () => {
      stale = true;
    };
  }, [projectId, key]);

  const current = result?.key === key ? result : null;
  const data = current?.data ?? null;
  const error = current?.error ?? null;
  const previousAt = current?.previousAt ?? null;
  const since = current?.since ?? null;
  const weeks = useMemo(() => (data ? compareWeeks(data.report, data.now) : null), [data]);

  if (error) {
    return (
      <View style={styles.block}>
        <ThemedText style={styles.error} aria-live="polite">
          Impossible de calculer le bilan. {error}
        </ThemedText>
        <Button variant="secondary" label="Réessayer" onPress={() => setAttempt((n) => n + 1)} />
      </View>
    );
  }
  if (!data || !weeks) {
    return (
      <View style={styles.loading} aria-live="polite">
        <ActivityIndicator color={Accent.primary} />
        <ThemedText themeColor="textSecondary">Calcul du bilan sur ton appareil…</ThemedText>
      </View>
    );
  }
  const { report } = data;
  if (report.replyCount === 0) {
    return (
      <ThemedText themeColor="textSecondary">
        Pas encore de crédits mesurés sur les {CREDIT_HISTORY_DAYS} derniers jours : le bilan apparaîtra après quelques réponses des IA.
      </ThemedText>
    );
  }
  return (
    <View style={styles.sections}>
      <KeyFigures report={report} />
      <Notes data={data} />
      <Losses report={report} />
      <Advice report={report} />
      <Results weeks={weeks} since={since} previousAt={previousAt} />
      <AskMaster data={data} projects={projects} projectId={projectId} weeks={weeks} since={since} />
    </View>
  );
}

// ---------------------------------------------------------------------------
// Les quatre blocs
// ---------------------------------------------------------------------------

function Card({ children }: { children: ReactNode }) {
  const theme = useTheme();
  return <View style={[styles.card, { borderColor: theme.border, backgroundColor: theme.backgroundElement }]}>{children}</View>;
}

function Figure({ label, value, hint }: { label: string; value: string; hint?: string }) {
  const theme = useTheme();
  return (
    <View style={[styles.figure, { borderColor: theme.border, backgroundColor: theme.backgroundElement }]}>
      <ThemedText type="label" themeColor="textSecondary">
        {label}
      </ThemedText>
      <ThemedText type="figure">{value}</ThemedText>
      {hint ? (
        <ThemedText type="small" themeColor="textSecondary">
          {hint}
        </ThemedText>
      ) : null}
    </View>
  );
}

function KeyFigures({ report }: { report: CreditReport }) {
  const u = report.unit;
  const lostPct = report.totalCost > 0 ? Math.round((report.lostCost / report.totalCost) * 100) : 0;
  return (
    <View style={styles.figures}>
      <Figure label={`DÉPENSÉ, ${CREDIT_HISTORY_DAYS} JOURS`} value={formatCost(report.totalCost, u)} hint={`${report.replyCount} réponses d’IA`} />
      <Figure label="PERDU" value={formatCost(report.lostCost, u)} hint={`${lostPct} % du total (chantiers abandonnés et passages en plus)`} />
      <Figure
        label="MASTER"
        value={formatCost(report.masterCost, u)}
        hint={report.masterAvgCost !== null ? `${formatCost(report.masterAvgCost, u)} par réponse` : 'aucune réponse'}
      />
    </View>
  );
}

function Notes({ data }: { data: CreditData }) {
  const { report } = data;
  return (
    <View style={styles.notes}>
      <ThemedText type="small" themeColor="textSecondary">
        Les chiffres sont en {UNIT_LABELS[report.unit]}.
        {report.unit === 'quota'
          ? ' 1 point = 1 % de ta jauge de la semaine.'
          : ' La jauge de la semaine n’a pas été assez mesurée : c’est une estimation à partir du texte lu et écrit par l’IA, pas un compte exact.'}
        {report.converted > 0 ? ` ${report.converted} réponses sans mesure sont converties par estimation.` : ''}
      </ThemedText>
      {data.partial ? (
        <ThemedText type="small" themeColor="textSecondary">
          Bilan partiel : tu as beaucoup d’activité, seules les plus récentes lignes sont lues, donc les chiffres sont un peu sous la réalité.
        </ThemedText>
      ) : null}
      {data.promptsMissing ? (
        <ThemedText type="small" themeColor="textSecondary">
          Les raisons des passages en plus sont moins précises (les demandes de correction n’ont pas pu être relues).
        </ThemedText>
      ) : null}
    </View>
  );
}

function TaskLinks({ report, ids }: { report: CreditReport; ids: string[] }) {
  const theme = useTheme();
  const router = useRouter();
  const byId = new Map(report.tasks.map((t) => [t.id, t]));
  const items = ids
    .map((id) => byId.get(id))
    .filter((t): t is NonNullable<typeof t> => !!t)
    .sort((a, b) => b.cost - a.cost)
    .slice(0, LINKED_TASKS);
  if (items.length === 0) return null;
  return (
    <View style={styles.links}>
      {items.map((t) => (
        <Pressable
          key={t.id}
          role="link"
          aria-label={`${t.title}, ${formatCost(t.cost, report.unit)}. Ouvrir le chantier.`}
          onPress={() => router.push(`/projets/tache/${t.id}`)}
          style={({ pressed }) => [styles.link, { borderColor: theme.border }, pressed && styles.pressed]}>
          <ThemedText type="smallBold" numberOfLines={2} style={styles.flex}>
            {t.title}
          </ThemedText>
          <ThemedText type="code" themeColor="textSecondary">
            {formatCost(t.cost, report.unit)}
          </ThemedText>
        </Pressable>
      ))}
      {ids.length > items.length ? (
        <ThemedText type="small" themeColor="textSecondary">
          et {ids.length - items.length} autres
        </ThemedText>
      ) : null}
    </View>
  );
}

function LossCard({ report, loss }: { report: CreditReport; loss: Loss }) {
  const u = report.unit;
  return (
    <Card>
      <View style={styles.row}>
        <ThemedText type="smallBold" style={styles.flex}>
          {loss.title}
        </ThemedText>
        <ThemedText type="code">{formatCost(loss.cost, u)}</ThemedText>
      </View>
      <ThemedText type="small" themeColor="textSecondary">
        {Math.round(loss.share * 100)} % du total.{loss.overlaps ? ' Recoupe les autres lignes : ne les additionne pas.' : ''} {loss.explain}
      </ThemedText>
      {loss.reasons?.map((r) => (
        <ThemedText key={r.reason} type="small">
          {REASON_LABELS[r.reason]} : {formatCost(r.cost, u)} ({r.passes} passage{r.passes > 1 ? 's' : ''})
        </ThemedText>
      ))}
      <TaskLinks report={report} ids={loss.taskIds} />
    </Card>
  );
}

function Losses({ report }: { report: CreditReport }) {
  return (
    <View style={styles.block}>
      <ThemedText type="heading">Où sont partis tes crédits</ThemedText>
      {report.losses.length === 0 ? (
        <ThemedText themeColor="textSecondary">Rien de notable : aucune perte évitable détectée sur {CREDIT_HISTORY_DAYS} jours.</ThemedText>
      ) : (
        report.losses.map((l) => <LossCard key={l.id} report={report} loss={l} />)
      )}
      {report.tasks.some((t) => t.cost > 0) ? (
        <View style={styles.block}>
          <ThemedText type="smallBold">Les chantiers qui ont le plus coûté</ThemedText>
          <TaskLinks
            report={report}
            ids={[...report.tasks]
              .filter((t) => t.cost > 0)
              .sort((a, b) => b.cost - a.cost)
              .slice(0, LINKED_TASKS)
              .map((t) => t.id)}
          />
        </View>
      ) : null}
    </View>
  );
}

function Advice({ report }: { report: CreditReport }) {
  const u = report.unit;
  return (
    <View style={styles.block}>
      <ThemedText type="heading">Ce que je te conseille</ThemedText>
      {report.suggestions.length === 0 ? (
        <ThemedText themeColor="textSecondary">Rien à changer pour l’instant : les pertes sont trop petites pour valoir un conseil.</ThemedText>
      ) : (
        report.suggestions.map((s, i) => (
          <Card key={s.id}>
            <View style={styles.row}>
              <ThemedText type="smallBold" style={styles.flex}>
                {i + 1}. {s.title}
              </ThemedText>
              <ThemedText type="code" themeColor="textSecondary">
                ~{formatCost(s.gain, u)}
              </ThemedText>
            </View>
            <ThemedText type="small" themeColor="textSecondary">
              {s.why}
            </ThemedText>
            <ThemedText type="small">À regarder ensuite : {s.measure.text}</ThemedText>
          </Card>
        ))
      )}
    </View>
  );
}

function ComparisonBlock({ comparison, note }: { comparison: Comparison; note?: string }) {
  const theme = useTheme();
  return (
    <Card>
      <ThemedText type="smallBold">{comparison.title}</ThemedText>
      {note ? (
        <ThemedText type="small" themeColor="textSecondary">
          {note}
        </ThemedText>
      ) : null}
      {comparison.lines.map((l) => {
        const f = formatLine(l, comparison.unit);
        const change = l.changePct === null ? null : `${l.changePct > 0 ? '+' : ''}${formatNumber(l.changePct)} %`;
        return (
          <View key={l.key} style={[styles.cmp, { borderColor: theme.border }]}>
            <ThemedText type="small">{l.label}</ThemedText>
            <ThemedText type="code">
              {f.before} → {f.after}
              {change ? ` (${change})` : ''}
            </ThemedText>
            <ThemedText type="smallBold">{l.verdict === 'pas assez de données' ? 'Pas assez de données pour juger' : verdictLabel(l.verdict)}</ThemedText>
          </View>
        );
      })}
      <ThemedText type="small" themeColor="textSecondary">
        Chantiers fusionnés : {comparison.beforeCount} avant, {comparison.afterCount} après. Il en faut au moins 3 de chaque côté pour juger.
      </ThemedText>
    </Card>
  );
}

function verdictLabel(verdict: string): string {
  if (verdict === 'mieux') return 'Mieux qu’avant';
  if (verdict === 'moins bien') return 'Moins bien qu’avant';
  return 'À peu près pareil';
}

function Results({ weeks, since, previousAt }: { weeks: Comparison; since: Comparison | null; previousAt: number | null }) {
  return (
    <View style={styles.block}>
      <ThemedText type="heading">Est-ce que ça a marché ?</ThemedText>
      <ComparisonBlock comparison={weeks} />
      {since ? (
        <ComparisonBlock comparison={since} note={previousAt ? `Dernier bilan : ${dateTime.format(new Date(previousAt))}.` : undefined} />
      ) : (
        <ThemedText type="small" themeColor="textSecondary">
          {previousAt
            ? 'Le dernier bilan n’était pas dans la même unité : pas de comparaison possible.'
            : 'C’est ton premier bilan sur cet appareil. Reviens après quelques chantiers pour comparer avec celui-ci.'}
        </ThemedText>
      )}
    </View>
  );
}

// ---------------------------------------------------------------------------
// « Demander l'avis du Master » (seul envoi à l'IA, après confirmation)
// ---------------------------------------------------------------------------

function AskMaster({
  data,
  projects,
  projectId,
  weeks,
  since,
}: {
  data: CreditData;
  projects: Project[];
  projectId: string | null;
  weeks: Comparison;
  since: Comparison | null;
}) {
  const [open, setOpen] = useState(false);
  return (
    <View style={styles.block}>
      <ThemedText type="heading">Un avis en plus</ThemedText>
      <ThemedText type="small" themeColor="textSecondary">
        Tout ce qui précède est calculé gratuitement sur ton appareil. Tu peux aussi demander au Master de proposer 3 changements concrets : c’est le seul moment où une IA est appelée.
      </ThemedText>
      {open ? (
        <AskMasterForm data={data} projects={projects} projectId={projectId} weeks={weeks} since={since} onCancel={() => setOpen(false)} />
      ) : (
        <Button variant="outline" label="Demander l’avis du Master" onPress={() => setOpen(true)} />
      )}
    </View>
  );
}

function AskMasterForm({
  data,
  projects,
  projectId,
  weeks,
  since,
  onCancel,
}: {
  data: CreditData;
  projects: Project[];
  projectId: string | null;
  weeks: Comparison;
  since: Comparison | null;
  onCancel: () => void;
}) {
  const router = useRouter();
  // Ces lectures ne démarrent qu'une fois le formulaire ouvert.
  const engines = useEngines();
  const quotas = useQuotas();
  const ai = useAiChoice(true);
  const choices = useMemo(() => (projectId ? projects.filter((p) => p.id === projectId) : projects), [projects, projectId]);
  const [picked, setPicked] = useState<string | null>(projectId ?? (choices.length === 1 ? choices[0].id : null));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sentTo, setSentTo] = useState<string | null>(null);
  const project = choices.find((p) => p.id === picked) ?? null;
  const ready = !engines.loading && !ai.loading;

  async function send() {
    if (!project || busy) return;
    setBusy(true);
    setError(null);
    try {
      // Le résumé ne parle que du projet choisi : même calcul, sur les lignes déjà lues.
      const input = {
        ...data.input,
        tasks: data.input.tasks.filter((t) => t.project_id === project.id),
        chats: data.input.chats.filter((c) => c.project_id === project.id),
      };
      const report = buildCreditReport(input);
      const text = masterMessage(report, since ?? weeks, project.name);
      const chat = await getOrCreateMasterChat(project.id);
      const choice = masterInitialChoice(engines.targets, chat, savedChoice(ai.data, 'master'), quotas.readings, quotas.now, focusFromChoice(ai.data), urgenceFromChoice(ai.data));
      if (!choice) throw new Error('Aucune IA du Master n’est prête (moteur hors ligne ?).');
      await sendMessage({
        chat,
        content: text,
        engineId: choice.target.engineId,
        profileId: choice.target.profile.id,
        model: choice.model,
        isFirst: false,
      });
      setSentTo(project.id);
    } catch (e) {
      setError(errorMessage(e));
    }
    setBusy(false);
  }

  if (sentTo) {
    return (
      <View style={styles.block} aria-live="polite">
        <ThemedText>Envoyé au Master de « {project?.name} ». Sa réponse arrive dans sa conversation.</ThemedText>
        <Button variant="secondary" label="Ouvrir le Master" onPress={() => router.push(`/projets/${sentTo}`)} />
      </View>
    );
  }
  return (
    <Card>
      {choices.length > 1 ? (
        <View style={styles.block}>
          <ThemedText type="smallBold">Pour quel projet ?</ThemedText>
          <View style={styles.chips} role="radiogroup" aria-label="Projet du Master">
            {choices.map((p) => (
              <Chip key={p.id} label={p.name} selected={picked === p.id} onPress={() => setPicked(p.id)} />
            ))}
          </View>
        </View>
      ) : null}
      <ThemedText>
        {project
          ? `Ça envoie un résumé de quelques lignes (moins de ${formatNumber(MASTER_SUMMARY_MAX_CHARS)} caractères, que des chiffres et des titres) au Master de « ${project.name} ». Coût : environ une réponse du Master.`
          : 'Choisis le projet dont le Master doit donner son avis.'}
      </ThemedText>
      {error ? (
        <ThemedText style={styles.error} aria-live="polite">
          {error}
        </ThemedText>
      ) : null}
      <View style={styles.actions}>
        <Button label="Envoyer au Master" onPress={send} loading={busy} disabled={!project || !ready} />
        <Button variant="secondary" label="Annuler" onPress={onCancel} disabled={busy} />
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({
  sections: { gap: Spacing.four },
  block: { gap: Spacing.two },
  loading: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two },
  error: { color: Accent.danger },
  figures: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.two },
  figure: { flexGrow: 1, flexBasis: 150, minWidth: 0, borderWidth: 1, borderRadius: Radius.medium, padding: Spacing.three, gap: Spacing.one },
  notes: { gap: Spacing.one },
  card: { borderWidth: 1, borderRadius: Radius.medium, padding: Spacing.three, gap: Spacing.two },
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: Spacing.two },
  flex: { flex: 1, minWidth: 0 },
  links: { gap: Spacing.one },
  link: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two, minHeight: Touch, borderTopWidth: 1, paddingVertical: Spacing.one },
  cmp: { gap: Spacing.half, borderTopWidth: 1, paddingTop: Spacing.two },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.two },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.two },
  pressed: { opacity: 0.7 },
});
