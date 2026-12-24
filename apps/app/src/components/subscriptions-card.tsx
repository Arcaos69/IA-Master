import { LABELS, type AiProvider } from '@ia-master/core';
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
import { addSubscription, deleteAccount, listAccounts } from '@/lib/data';
import { errorMessage } from '@/lib/errors';

const SUBSCRIPTION_PRESETS: { provider: AiProvider; label: string }[] = [
  { provider: 'anthropic', label: 'Claude Pro' },
  { provider: 'google', label: 'Google AI Plus' },
];

/** Abonnements déclarés : servent à la recommandation. Aucun identifiant n'est demandé. */
export function SubscriptionsCard() {
  const accounts = useAsync(listAccounts, 'accounts');
  const [provider, setProvider] = useState<AiProvider>('anthropic');
  const [label, setLabel] = useState('Claude Pro');
  // « add » ou l'identifiant retiré : la roue reste jusqu'à la vraie réponse.
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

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

  const subscriptions = accounts.data?.filter((a) => a.kind === 'subscription') ?? [];

  return (
    <ThemedView type="backgroundElement" style={styles.card}>
      <ThemedText type="smallBold">Mes abonnements</ThemedText>
      <ThemedText type="small" themeColor="textSecondary">
        IA Master s’en sert pour te conseiller la bonne IA. Aucun mot de passe n’est demandé : tu restes connecté dans
        les apps officielles.
      </ThemedText>

      {accounts.loading && <Skeleton count={1} height={44} />}
      {subscriptions.map((a) => (
        <View key={a.id} style={styles.line}>
          <ThemedText style={styles.grow}>
            {a.label} <ThemedText type="small" themeColor="textSecondary">· {LABELS.provider[a.provider]}</ThemedText>
          </ThemedText>
          <RemoveButton
            label="Retirer"
            aria-label={`Retirer ${a.label}`}
            busy={busy === a.id}
            disabled={busy !== null}
            onPress={() => act(a.id, () => deleteAccount(a.id))}
          />
        </View>
      ))}

      <View style={styles.row}>
        {SUBSCRIPTION_PRESETS.map((p) => (
          <Chip
            key={p.provider}
            label={p.label}
            selected={provider === p.provider}
            onPress={() => {
              setProvider(p.provider);
              setLabel(p.label);
            }}
          />
        ))}
      </View>
      <View style={styles.addLine}>
        <View style={styles.grow}>
          <TextField label="Nom affiché" value={label} onChangeText={setLabel} maxLength={80} />
        </View>
        <Button
          label="Ajouter"
          loading={busy === 'add'}
          disabled={!label.trim() || busy !== null}
          onPress={() => act('add', () => addSubscription(provider, label.trim()))}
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
