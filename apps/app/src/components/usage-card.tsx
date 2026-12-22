import { summarizeUsage, type UsageRow } from '@ia-master/core';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Chip } from '@/components/ui/chip';
import { Skeleton } from '@/components/ui/skeleton';
import { Accent, Radius, Spacing } from '@/constants/theme';
import { useScreenActive } from '@/hooks/use-screen-active';
import { useTheme } from '@/hooks/use-theme';
import { errorMessage } from '@/lib/errors';
import { listUsageRows } from '@/lib/quotas';
import { screenCache } from '@/lib/screen-cache';

const PERIODS = [
  { days: 1, label: '24 h' },
  { days: 7, label: '7 jours' },
] as const;

const DAY_MS = 24 * 60 * 60 * 1000;

function usd(n: number): string {
  return `${n.toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} $`;
}

function tokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} M`;
  if (n >= 1_000) return `${Math.round(n / 1_000).toLocaleString('fr-FR')} k`;
  return String(n);
}

/** Qui consomme les crédits : Master, chantiers, discussions, d'après ce que Claude Code a mesuré à chaque réponse. */
export function UsageCard() {
  const theme = useTheme();
  const [days, setDays] = useState<number>(7);
  const [rows, setRows] = useState<UsageRow[] | null>(() => screenCache.get<UsageRow[]>('usage'));
  const active = useScreenActive();
  const [error, setError] = useState<string | null>(null);
  // Lu une fois pour la période la plus longue ; la plus courte est filtrée ici.
  const [loadedAt, setLoadedAt] = useState(() => Date.now());

  const load = useCallback(async () => {
    const now = Date.now();
    const ticket = screenCache.ticket();
    try {
      const next = await listUsageRows(new Date(now - 7 * DAY_MS).toISOString());
      screenCache.set('usage', next, ticket);
      setRows(next);
      setError(null);
    } catch (e) {
      setError(errorMessage(e));
    }
    setLoadedAt(now);
  }, []);

  useEffect(() => {
    if (!active) return;
    const first = setTimeout(load, 0);
    const timer = setInterval(load, 5 * 60_000);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [active, load]);

  const { lines, totalUsd } = useMemo(() => summarizeUsage(rows ?? [], loadedAt - days * DAY_MS), [rows, loadedAt, days]);

  return (
    <ThemedView type="backgroundElement" style={styles.card}>
      <View style={styles.head}>
        <ThemedText type="heading" style={styles.flex}>
          Qui consomme
        </ThemedText>
        {PERIODS.map((p) => (
          <Chip key={p.days} label={p.label} selected={days === p.days} onPress={() => setDays(p.days)} />
        ))}
      </View>
      <ThemedText type="small" themeColor="textSecondary">
        Estimation de Claude Code au prix de l’API, pour comparer : ton abonnement ne te facture rien en plus.
      </ThemedText>
      {error && <ThemedText style={styles.error}>{error}</ThemedText>}
      {rows === null && !error && <Skeleton count={3} height={62} />}
      {rows !== null && lines.length === 0 && !error && (
        <ThemedText type="small" themeColor="textSecondary">
          Aucune réponse d’IA sur cette période.
        </ThemedText>
      )}
      {lines.map((l) => (
        <View key={l.source} style={styles.line}>
          <View style={styles.lineHead}>
            <ThemedText style={styles.flex}>{l.label}</ThemedText>
            <ThemedText type="code">{usd(l.costUsd)}</ThemedText>
          </View>
          <View style={[styles.track, { backgroundColor: theme.border }]}>
            <View style={[styles.bar, { width: `${Math.max(2, Math.round(l.share * 100))}%` }]} />
          </View>
          <ThemedText type="small" themeColor="textSecondary">
            {Math.round(l.share * 100)} % · {l.replies} réponse{l.replies > 1 ? 's' : ''} · {tokens(l.inputTokens)} jetons lus (
            {tokens(Math.round(l.inputTokens / l.replies))} par réponse) · {tokens(l.outputTokens)} écrits
            {l.cacheShare !== null ? ` · ${Math.round(l.cacheShare * 100)} % relus depuis le cache` : ''}
          </ThemedText>
        </View>
      ))}
      {lines.length > 0 && (
        <ThemedText type="label" themeColor="textSecondary">
          Total : {usd(totalUsd)}
        </ThemedText>
      )}
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  card: { borderRadius: Radius.large, padding: Spacing.three, gap: Spacing.three },
  head: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: Spacing.two },
  flex: { flex: 1, minWidth: 0 },
  line: { gap: Spacing.one },
  lineHead: { flexDirection: 'row', alignItems: 'baseline', gap: Spacing.two },
  track: { height: 6, borderRadius: 3, overflow: 'hidden' },
  bar: { height: 6, borderRadius: 3, backgroundColor: Accent.primary },
  error: { color: Accent.danger },
});
