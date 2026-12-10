// Catalogue des IA gratuites (Réglages → « Ajouter une IA ») : une carte par IA, la clé collée part au serveur et
// n'est jamais réaffichée.
import { FREE_AI_CATALOG, type FreeAi } from '@ia-master/core';
import type { Href } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { ExternalLink } from '@/components/external-link';
import { ThemedText } from '@/components/themed-text';
import { Button } from '@/components/ui/button';
import { TextField } from '@/components/ui/text-field';
import { Accent, LinkTap, Radius, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { errorMessage } from '@/lib/errors';
import { addAi } from '@/lib/server';

type Props = {
  engineId: string;
  online: boolean;
  /** Identifiants des IA déjà ajoutées sur ce serveur. */
  added: readonly string[];
  onAdded: () => Promise<void>;
};

export function AiCatalog(props: Props) {
  return (
    <View style={styles.list}>
      {FREE_AI_CATALOG.map((ai) => (
        <AiCard key={ai.id} ai={ai} {...props} />
      ))}
    </View>
  );
}

function AiCard({ ai, engineId, online, added, onAdded }: Props & { ai: FreeAi }) {
  const theme = useTheme();
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const soon = ai.status === 'bientôt';
  const isAdded = added.includes(ai.id);

  async function add() {
    if (ai.status !== 'disponible') return;
    const typed = key;
    setKey('');
    setError(null);
    setBusy(true);
    try {
      await addAi(engineId, ai.id, typed);
      await onAdded();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <View style={[styles.card, { borderColor: theme.border }, soon && styles.soon]} aria-disabled={soon}>
      <ThemedText type="smallBold">
        {ai.name}
        {soon ? ' · bientôt' : ''}
      </ThemedText>
      <ThemedText type="small">{ai.specialty}</ThemedText>
      <ThemedText type="small" themeColor="textSecondary">
        {ai.freeAccess}
      </ThemedText>
      {!soon && isAdded && (
        <ThemedText type="small" themeColor="textSecondary">
          ✓ Déjà ajoutée. Pour changer de clé, retire-la d’abord.
        </ThemedText>
      )}
      {!soon && !isAdded && (
        <>
          <ExternalLink href={ai.url as Href & string} style={LinkTap}>
            <ThemedText type="linkPrimary">Créer ma clé gratuite ↗</ThemedText>
          </ExternalLink>
          <TextField
            label={`Clé ${ai.name}`}
            value={key}
            onChangeText={setKey}
            secureTextEntry
            autoCapitalize="none"
            autoCorrect={false}
            autoComplete="off"
            placeholder="Colle ta clé ici"
          />
          <View style={styles.row}>
            <Button label={`Ajouter ${ai.name}`} loading={busy} disabled={!online || !key.trim()} onPress={add} />
          </View>
          {!online && (
            <ThemedText type="small" themeColor="textSecondary">
              Ton serveur est hors ligne : attends qu’il revienne pour ajouter une IA.
            </ThemedText>
          )}
          {error && <ThemedText style={styles.error}>{error}</ThemedText>}
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  list: { gap: Spacing.two },
  card: { borderWidth: 1, borderRadius: Radius.medium, padding: Spacing.three, gap: Spacing.two },
  soon: { opacity: 0.5 },
  row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: Spacing.two },
  error: { color: Accent.danger },
});
