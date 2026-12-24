import { LABELS, type AiProvider } from '@ia-master/core';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { ExpandButton, Hint, SaveStatus, SettingsBlock, SettingsRow } from '@/components/settings-ui';
import { Button } from '@/components/ui/button';
import { Chip } from '@/components/ui/chip';
import { RemoveButton } from '@/components/ui/remove-button';
import { Skeleton } from '@/components/ui/skeleton';
import { TextField } from '@/components/ui/text-field';
import { Spacing } from '@/constants/theme';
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
  const [adding, setAdding] = useState(false);
  const [provider, setProvider] = useState<AiProvider>('anthropic');
  const [label, setLabel] = useState('Claude Pro');
  // « add » ou l'identifiant retiré : la roue reste jusqu'à la vraie réponse.
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  async function act(what: string, success: string, action: () => Promise<void>) {
    setError(null);
    setDone(null);
    setBusy(what);
    try {
      await action();
      await accounts.reload();
      setDone(success);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  }

  const subscriptions = accounts.data?.filter((a) => a.kind === 'subscription') ?? [];

  return (
    <SettingsBlock title="Mes abonnements" intro="Pour te conseiller la bonne IA ; aucun mot de passe n’est demandé.">
      {accounts.loading && <Skeleton count={1} height={44} />}
      {accounts.data && subscriptions.length === 0 && <Hint>Aucun abonnement ajouté.</Hint>}
      {subscriptions.map((a) => (
        <SettingsRow
          key={a.id}
          title={a.label}
          detail={LABELS.provider[a.provider]}
          action={
            <RemoveButton
              label="Retirer"
              aria-label={`Retirer ${a.label}`}
              busy={busy === a.id}
              disabled={busy !== null}
              onPress={() => act(a.id, 'Abonnement retiré.', () => deleteAccount(a.id))}
            />
          }
        />
      ))}

      <ExpandButton
        variant="button"
        label="Ajouter"
        aria-label="Ajouter un abonnement"
        expanded={adding}
        onPress={() => setAdding((v) => !v)}
      />
      {adding && (
        <>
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
              label="Enregistrer l’abonnement"
              loading={busy === 'add'}
              disabled={!label.trim() || busy !== null}
              onPress={() => act('add', 'Abonnement ajouté.', () => addSubscription(provider, label.trim()))}
            />
          </View>
        </>
      )}
      <SaveStatus done={done} error={error ?? accounts.error} />
    </SettingsBlock>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.two },
  // Le bouton passe sous le champ quand la place manque.
  addLine: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-end', gap: Spacing.two },
  grow: { flexGrow: 1, flexShrink: 1, flexBasis: 160, minWidth: 0 },
});
