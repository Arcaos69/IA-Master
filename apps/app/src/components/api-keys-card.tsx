import { type AiProvider } from '@ia-master/core';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Button } from '@/components/ui/button';
import { Chip } from '@/components/ui/chip';
import { RemoveButton } from '@/components/ui/remove-button';
import { Skeleton } from '@/components/ui/skeleton';
import { TextField } from '@/components/ui/text-field';
import { Accent, Spacing, Radius } from '@/constants/theme';
import { useAsync } from '@/hooks/use-async';
import { addApiKey, deleteAccount, listAccounts } from '@/lib/data';
import { errorMessage } from '@/lib/errors';

const API_PRESETS: { provider: AiProvider; label: string; hint: string }[] = [
  { provider: 'google', label: 'Gemini (gratuit)', hint: 'Clé gratuite sur aistudio.google.com. Les données peuvent servir à entraîner les modèles.' },
  { provider: 'anthropic', label: 'Claude (payant)', hint: 'Clé sur platform.claude.com, facturée à l’usage. Fixe un budget mensuel.' },
];

/** Clés API : saisies une fois, chiffrées côté serveur, jamais réaffichées. */
export function ApiKeysCard() {
  const accounts = useAsync(listAccounts, 'accounts');
  const [preset, setPreset] = useState(API_PRESETS[0]);
  const [apiKey, setApiKey] = useState('');
  const [budget, setBudget] = useState('0');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const keys = accounts.data?.filter((a) => a.kind === 'api_key') ?? [];

  async function act(what: string, action: () => Promise<void>) {
    setError(null);
    setBusy(what);
    try {
      await action();
      await accounts.reload();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  }

  return (
    <ThemedView type="backgroundElement" style={styles.card}>
      <ThemedText type="smallBold">Clés API</ThemedText>
      <ThemedText type="small" themeColor="textSecondary">
        Pour lancer une tâche directement depuis IA Master. La clé est chiffrée sur le serveur et ne s’affiche plus
        jamais ici. Une API payante n’est utilisée que si tu lui donnes un budget.
      </ThemedText>

      {accounts.loading && <Skeleton count={1} height={44} />}
      {keys.map((a) => (
        <View key={a.id} style={styles.line}>
          <ThemedText style={styles.grow}>
            {a.label}{' '}
            <ThemedText type="small" themeColor="textSecondary">
              · •••• {a.key_hint ?? '?'} · budget {Number(a.monthly_budget_usd)} $/mois
            </ThemedText>
          </ThemedText>
          <RemoveButton
            label="Supprimer"
            aria-label={`Supprimer la clé ${a.label}`}
            busy={busy === a.id}
            disabled={busy !== null}
            onPress={() => act(a.id, () => deleteAccount(a.id))}
          />
        </View>
      ))}

      <View style={styles.row}>
        {API_PRESETS.map((p) => (
          <Chip key={p.provider} label={p.label} selected={preset.provider === p.provider} onPress={() => setPreset(p)} />
        ))}
      </View>
      <ThemedText type="small" themeColor="textSecondary">
        {preset.hint}
      </ThemedText>
      <TextField
        label="Clé API"
        value={apiKey}
        onChangeText={setApiKey}
        secureTextEntry
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="off"
      />
      <View style={styles.addLine}>
        <View style={styles.grow}>
          <TextField label="Budget mensuel ($)" value={budget} onChangeText={setBudget} inputMode="decimal" />
        </View>
        <Button
          label="Enregistrer la clé"
          loading={busy === 'add'}
          disabled={apiKey.trim().length < 8 || busy !== null}
          onPress={() =>
            act('add', async () => {
              await addApiKey({
                provider: preset.provider,
                label: preset.label,
                apiKey: apiKey.trim(),
                monthlyBudgetUsd: Math.max(0, Number(budget.replace(',', '.')) || 0),
              });
              setApiKey('');
            })
          }
        />
      </View>
      {error && <ThemedText style={styles.danger}>{error}</ThemedText>}
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  card: { padding: Spacing.three, borderRadius: Radius.large, gap: Spacing.two },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.two },
  line: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two, minHeight: 32 },
  // Le bouton passe sous le champ quand la place manque.
  addLine: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-end', gap: Spacing.two },
  grow: { flexGrow: 1, flexShrink: 1, flexBasis: 160, minWidth: 0 },
  danger: { color: Accent.danger },
});
