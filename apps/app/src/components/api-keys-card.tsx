import { type AiProvider } from '@ia-master/core';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { Disclosure, ExpandButton, Hint, SaveStatus, SettingsBlock, SettingsRow } from '@/components/settings-ui';
import { Button } from '@/components/ui/button';
import { Chip } from '@/components/ui/chip';
import { ConfirmDelete } from '@/components/ui/confirm-delete';
import { Skeleton } from '@/components/ui/skeleton';
import { TextField } from '@/components/ui/text-field';
import { Spacing } from '@/constants/theme';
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
  const [adding, setAdding] = useState(false);
  const [preset, setPreset] = useState(API_PRESETS[0]);
  const [apiKey, setApiKey] = useState('');
  const [budget, setBudget] = useState('0');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const keys = accounts.data?.filter((a) => a.kind === 'api_key') ?? [];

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

  return (
    <SettingsBlock
      title="Clés API"
      intro="Chiffrées sur le serveur et jamais réaffichées ; une API payante n’est utilisée que si tu lui donnes un budget.">
      {accounts.loading && <Skeleton count={1} height={44} />}
      {accounts.data && keys.length === 0 && <Hint>Aucune clé ajoutée.</Hint>}
      {keys.map((a) => (
        <SettingsRow
          key={a.id}
          title={a.label}
          detail={`•••• ${a.key_hint ?? '?'} · budget ${Number(a.monthly_budget_usd)} $/mois`}
          action={
            <ConfirmDelete
              aria-label={`Supprimer la clé ${a.label}`}
              onConfirm={() => act(a.id, 'Clé supprimée.', () => deleteAccount(a.id))}
            />
          }
        />
      ))}

      <ExpandButton
        variant="button"
        label="Ajouter"
        aria-label="Ajouter une clé API"
        expanded={adding}
        onPress={() => setAdding((v) => !v)}
      />
      {adding && (
        <>
          <View style={styles.row}>
            {API_PRESETS.map((p) => (
              <Chip key={p.provider} label={p.label} selected={preset.provider === p.provider} onPress={() => setPreset(p)} />
            ))}
          </View>
          <Hint>{preset.hint}</Hint>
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
                act('add', 'Clé enregistrée.', async () => {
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
        </>
      )}
      <SaveStatus done={done} error={error ?? accounts.error} />
      <Disclosure about="les clés API">
        <Hint>Une clé API sert à lancer une tâche directement depuis IA Master.</Hint>
      </Disclosure>
    </SettingsBlock>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.two },
  // Le bouton passe sous le champ quand la place manque.
  addLine: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-end', gap: Spacing.two },
  grow: { flexGrow: 1, flexShrink: 1, flexBasis: 160, minWidth: 0 },
});
