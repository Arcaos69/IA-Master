import { errorMessage } from '@/lib/errors';
import { LABELS, type AiProvider } from '@ia-master/core';
import { useState } from 'react';
import { ActivityIndicator, StyleSheet, View } from 'react-native';

import { AgentAppearanceCard } from '@/components/agent-appearance-card';
import { AiRolesCard } from '@/components/ai-roles-card';
import { AppearanceCard } from '@/components/appearance-card';
import { VoiceCard } from '@/components/voice-card';
import { ApplicationsCard } from '@/components/applications-card';
import { EngineStatusCard } from '@/components/engine-status';
import { GithubCard } from '@/components/github-card';
import { NotificationsCard } from '@/components/notifications-card';
import { ServerCard } from '@/components/server-card';
import { Screen } from '@/components/screen';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Button } from '@/components/ui/button';
import { Chip } from '@/components/ui/chip';
import { Skeleton } from '@/components/ui/skeleton';
import { TextField } from '@/components/ui/text-field';
import { Touchable } from '@/components/ui/touchable';
import { Accent, Spacing, Radius, Tap } from '@/constants/theme';
import { useAsync } from '@/hooks/use-async';
import { useAuth } from '@/lib/auth';
import { addApiKey, addSubscription, deleteAccount, listAccounts } from '@/lib/data';
import { supabase } from '@/lib/supabase';

const MCP_URL = `${process.env.EXPO_PUBLIC_SUPABASE_URL ?? ''}/functions/v1/mcp`;

const SUBSCRIPTION_PRESETS: { provider: AiProvider; label: string }[] = [
  { provider: 'anthropic', label: 'Claude Pro' },
  { provider: 'google', label: 'Google AI Plus' },
];

export default function ReglagesScreen() {
  const { session } = useAuth();
  return (
    <Screen title="Réglages">
      <AppearanceCard />
      <AgentAppearanceCard />
      <VoiceCard />
      <ApplicationsCard />
      <ServerCard />
      <EngineStatusCard />
      <AiRolesCard />
      <NotificationsCard />
      <GithubCard />
      <Subscriptions />
      <ApiKeys />

      <ThemedView type="backgroundElement" style={styles.card}>
        <ThemedText type="smallBold">Connecteur pour Claude.ai et Claude Code</ThemedText>
        <ThemedText type="small" themeColor="textSecondary">
          Ajoute cette adresse comme connecteur personnalisé dans Claude.ai (Paramètres, Connecteurs) sur chacun de tes
          comptes, ou dans Claude Code. Ils pourront lire tes projets et y déposer leurs résultats,
          avec le quota de ton abonnement.
        </ThemedText>
        <ThemedText type="code" selectable>
          {MCP_URL}
        </ThemedText>
      </ThemedView>

      <View style={styles.account}>
        <ThemedText type="small" themeColor="textSecondary">
          Connecté en tant que {session?.user.email}
        </ThemedText>
        <Button variant="secondary" label="Se déconnecter" onPress={() => supabase?.auth.signOut()} />
      </View>
    </Screen>
  );
}

/** Abonnements déclarés : servent à la recommandation. Aucun identifiant n'est demandé. */
function Subscriptions() {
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

const API_PRESETS: { provider: AiProvider; label: string; hint: string }[] = [
  { provider: 'google', label: 'Gemini (gratuit)', hint: 'Clé gratuite sur aistudio.google.com. Les données peuvent servir à entraîner les modèles.' },
  { provider: 'anthropic', label: 'Claude (payant)', hint: 'Clé sur platform.claude.com, facturée à l’usage. Fixe un budget mensuel.' },
];

/** Clés API : saisies une fois, chiffrées côté serveur, jamais réaffichées. */
function ApiKeys() {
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

/** Retrait discret en bout de ligne : retour à l'appui, puis roue jusqu'à la réponse. */
function RemoveButton({ label, busy, ...rest }: { label: string; busy: boolean; disabled: boolean; onPress: () => void; 'aria-label': string }) {
  return (
    <Touchable role="button" aria-busy={busy || undefined} style={styles.remove} {...rest}>
      {busy ? (
        <ActivityIndicator color={Accent.danger} />
      ) : (
        <ThemedText type="small" style={styles.danger}>
          {label}
        </ThemedText>
      )}
    </Touchable>
  );
}

const styles = StyleSheet.create({
  card: { padding: Spacing.three, borderRadius: Radius.large, gap: Spacing.two },
  account: { alignItems: 'flex-start', gap: Spacing.one },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.two },
  line: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two, minHeight: 32 },
  // Le bouton passe sous le champ quand la place manque.
  addLine: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-end', gap: Spacing.two },
  grow: { flexGrow: 1, flexShrink: 1, flexBasis: 160, minWidth: 0 },
  remove: { ...Tap, alignItems: 'flex-end' },
  danger: { color: Accent.danger },
});
