import { groupByMonth, reuseUnchanged, RUN_STATE_LABELS, chantierTone, finishedDate } from '@ia-master/core';
import { Stack, useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { StateDot } from '@/components/chantier-parts';
import { LazyCreditReportPanel } from '@/components/credit-report-lazy';
import { Screen } from '@/components/screen';
import { ThemedText } from '@/components/themed-text';
import { Button } from '@/components/ui/button';
import { Chip } from '@/components/ui/chip';
import { Skeleton } from '@/components/ui/skeleton';
import { TextField } from '@/components/ui/text-field';
import { Accent, projectColor, Radius, Spacing, Tap, Touch } from '@/constants/theme';
import { useAsync } from '@/hooks/use-async';
import { useRefreshOnReturn } from '@/hooks/use-refresh';
import { useTheme } from '@/hooks/use-theme';
import { listProjects } from '@/lib/data';
import { errorMessage } from '@/lib/errors';
import { openUrl } from '@/lib/github';
import { listHistory, type HistoryItem } from '@/lib/historique';
import { screenCache } from '@/lib/screen-cache';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const dateFormat = new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' });

type List = { key: string; now: number; pages: number; items: HistoryItem[]; total: number };

/** Les chantiers terminés depuis longtemps, hors de la vue quotidienne. Rien n'est supprimé. */
export default function HistoriqueScreen() {
  const router = useRouter();
  const { projet } = useLocalSearchParams<{ projet?: string }>();
  const projectId = typeof projet === 'string' && UUID.test(projet) ? projet : null;
  // Les noms des projets ne servent qu'au filtre : sans eux, la liste reste lisible.
  const { data: knownProjects, reload: reloadProjects } = useAsync(listProjects, 'projects');
  const projects = knownProjects ?? [];
  useRefreshOnReturn(reloadProjects);
  const [typed, setTyped] = useState('');
  const [search, setSearch] = useState('');
  const [list, setList] = useState<List | null>(null);
  // `previous` : ce qu'il faut redemander avec « Réessayer » (la première page, ou la suite d'une liste).
  const [error, setError] = useState<{ message: string; previous: List | null } | null>(null);
  const [loading, setLoading] = useState(false);
  const [report, setReport] = useState(false);
  // Seule la dernière demande compte : une réponse en retard (ancienne recherche) est ignorée.
  const latest = useRef(0);
  // La recherche pour laquelle « Voir plus » a servi : on ne la recharge pas au retour d'un chantier.
  const extended = useRef<string | null>(null);
  const key = `${projectId ?? ''}|${search}`;

  // La recherche part quand on s'arrête de taper.
  useEffect(() => {
    const timer = setTimeout(() => setSearch(typed.trim()), 300);
    return () => clearTimeout(timer);
  }, [typed]);

  /** `previous` : la liste à compléter (« Voir plus ») ; sans elle, on repart de la première page. */
  const load = useCallback(
    async (previous: List | null) => {
      const request = ++latest.current;
      const now = previous?.now ?? Date.now();
      const page = previous?.pages ?? 0;
      // Une actualisation de la première page reste discrète : « Voir plus » ne tourne que pour la suite.
      setLoading(previous !== null);
      setError(null);
      const ticket = screenCache.ticket();
      try {
        const next = await listHistory({ now, projectId, search, page });
        if (request !== latest.current) return;
        const seen = new Set(previous?.items.map((i) => i.id));
        const items = [...(previous?.items ?? []), ...next.items.filter((i) => !seen.has(i.id))];
        extended.current = page > 0 ? key : null;
        const loaded = { key, now, pages: page + 1, items, total: next.total };
        const known = screenCache.get<List>(`historique:${key}`);
        // Lignes inchangées : mêmes références, elles ne se redessinent pas.
        if (page === 0) {
          loaded.items = reuseUnchanged(known?.items ?? null, items);
          screenCache.set(`historique:${key}`, loaded, ticket);
        }
        setList(loaded);
      } catch (e) {
        if (request !== latest.current) return;
        setError({ message: errorMessage(e), previous });
      }
      setLoading(false);
    },
    [projectId, search, key],
  );

  useFocusEffect(
    useCallback(() => {
      const timer = extended.current === key ? null : setTimeout(() => load(null), 0);
      return () => {
        if (timer) clearTimeout(timer);
      };
    }, [load, key]),
  );

  // La liste d'une autre recherche ne s'affiche pas sous la nouvelle.
  const current = list?.key === key ? list : screenCache.get<List>(`historique:${key}`);
  const filtered = projectId !== null || search !== '';

  const rows: Row[] = groupByMonth(current?.items ?? []).flatMap((group) => [
    { id: `mois:${group.label}`, month: group.label },
    ...group.items.map((item) => ({ id: item.id, item })),
  ]);
  const footer =
    current && current.items.length < current.total ? (
      <Button variant="secondary" label="Voir plus" loading={loading} onPress={() => load(current)} />
    ) : null;

  return (
    <Screen
      title="Historique"
      back={projectId ? { href: `/projets/${projectId}`, label: 'Projet' } : { href: '/agents', label: 'Agents' }}
      list={{ data: rows, keyExtractor: (row) => row.id, renderItem: renderRow, footer }}>
      <Stack.Screen options={{ title: 'Historique' }} />
      <ThemedText type="small" themeColor="textSecondary">
        Les chantiers terminés arrivent ici une semaine après leur fermeture. Rien n’est supprimé.
      </ThemedText>

      <TextField
        label="Chercher par titre"
        value={typed}
        onChangeText={setTyped}
        placeholder="Un mot du titre"
        autoCorrect={false}
        inputMode="search"
      />

      {(projects.length > 1 || projectId !== null) && (
        <View style={styles.chips} role="radiogroup" aria-label="Filtrer par projet">
          <Chip label="Tous les projets" selected={projectId === null} onPress={() => router.setParams({ projet: undefined })} />
          {projects.map((p) => (
            <Chip key={p.id} label={p.name} selected={projectId === p.id} onPress={() => router.setParams({ projet: p.id })} />
          ))}
        </View>
      )}

      {/* Rien n'est lu tant qu'on n'appuie pas : le bilan se calcule au clic (projet filtré : seulement celui-ci). */}
      <View style={styles.block}>
        <Button
          variant="outline"
          label={report ? 'Fermer le bilan des crédits' : 'Bilan des crédits'}
          onPress={() => setReport((open) => !open)}
        />
        {report ? <LazyCreditReportPanel projectId={projectId} projects={projects} /> : null}
      </View>

      {error && (
        <View style={styles.block}>
          <ThemedText style={styles.error} aria-live="polite">
            Impossible de charger l’historique. {error.message}
          </ThemedText>
          <Button variant="secondary" label="Réessayer" onPress={() => load(error.previous)} />
        </View>
      )}

      {!current && !error && <Skeleton count={4} height={96} />}

      {current && current.items.length === 0 && (
        <ThemedText themeColor="textSecondary">
          {filtered ? 'Aucun chantier ne correspond à ta recherche.' : 'L’historique est vide pour l’instant.'}
        </ThemedText>
      )}
    </Screen>
  );
}

type Row = { id: string; month: string } | { id: string; item: HistoryItem };

function renderRow({ item: row }: { item: Row }) {
  return 'month' in row ? (
    <ThemedText type="heading" style={styles.month}>
      {row.month}
    </ThemedText>
  ) : (
    <HistoryRow item={row.item} />
  );
}

const HistoryRow = memo(function HistoryRow({ item }: { item: HistoryItem }) {
  const theme = useTheme();
  const router = useRouter();
  const state = RUN_STATE_LABELS[item.run_state];
  const date = finishedDate(item);
  const when = date ? dateFormat.format(new Date(date)) : 'date inconnue';
  const project = item.projects?.name ?? 'Projet inconnu';
  return (
    <View style={[styles.card, { borderColor: theme.border, backgroundColor: theme.backgroundElement }]}>
      <Pressable
        role="link"
        aria-label={`${item.title}, projet ${project}, ${state}, le ${when}. Ouvrir le chantier.`}
        onPress={() => router.push(`/projets/tache/${item.id}`)}
        style={({ pressed }) => [styles.main, pressed && styles.pressed]}>
        <ThemedText type="smallBold" numberOfLines={3}>
          {item.title}
        </ThemedText>
        <View style={styles.line}>
          <View aria-hidden style={[styles.swatch, { backgroundColor: projectColor(item.projects?.color) }]} />
          <ThemedText type="code" themeColor="textSecondary" numberOfLines={1} style={styles.flex}>
            {project}
          </ThemedText>
        </View>
        <View style={styles.line}>
          <StateDot tone={chantierTone({ run_state: item.run_state, attention: '' })} />
          <ThemedText type="code" themeColor="textSecondary" style={styles.flex}>
            {state} · {when}
          </ThemedText>
        </View>
      </Pressable>
      {item.pr_url ? (
        <Pressable
          role="link"
          aria-label={`Ouvrir la PR ${item.pr_number ?? ''} sur GitHub`}
          onPress={() => openUrl(item.pr_url)}
          style={({ pressed }) => [styles.pr, pressed && styles.pressed]}>
          <ThemedText type="label" style={{ color: theme.accentText }}>
            PR{item.pr_number ? ` #${item.pr_number}` : ''}
          </ThemedText>
        </Pressable>
      ) : null}
    </View>
  );
});

const styles = StyleSheet.create({
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.two },
  block: { gap: Spacing.two },
  error: { color: Accent.danger },
  month: { marginTop: Spacing.four },
  card: { marginTop: Spacing.two, flexDirection: 'row', alignItems: 'center', gap: Spacing.two, borderWidth: 1, borderRadius: Radius.medium, paddingHorizontal: Spacing.three },
  main: { flex: 1, minWidth: 0, minHeight: Touch, gap: Spacing.one, paddingVertical: Spacing.two },
  line: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two },
  swatch: { width: 10, height: 10, borderRadius: 2 },
  flex: { flex: 1, minWidth: 0 },
  pr: { ...Tap, alignItems: 'flex-end' },
  pressed: { opacity: 0.7 },
});
