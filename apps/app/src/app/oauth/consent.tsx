import type { OAuthAuthorizationDetails } from '@supabase/supabase-js';
import { useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';
import { ActivityIndicator, Linking, Platform, StyleSheet, View } from 'react-native';

import { Screen } from '@/components/screen';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Button } from '@/components/ui/button';
import { Accent, Spacing, Radius } from '@/constants/theme';
import { supabase } from '@/lib/supabase';

/**
 * Page de consentement OAuth : Supabase y envoie Antoine quand Claude.ai, Claude Code ou Gemini CLI
 * demandent l'accès au connecteur MCP. L'écran de connexion s'affiche avant si besoin (AuthGate).
 */
export default function ConsentScreen() {
  const { authorization_id: authorizationId } = useLocalSearchParams<{ authorization_id?: string }>();
  const [details, setDetails] = useState<OAuthAuthorizationDetails | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'approve' | 'deny' | null>(null);

  useEffect(() => {
    if (!supabase || !authorizationId) return;
    supabase.auth.oauth.getAuthorizationDetails(authorizationId).then(({ data, error }) => {
      if (error) return setError(error.message);
      if ('authorization_id' in data) return setDetails(data);
      redirect(data.redirect_url); // déjà autorisé : retour direct vers l'application cliente
    });
  }, [authorizationId]);

  async function decide(approve: boolean) {
    if (!supabase || !authorizationId) return;
    setBusy(approve ? 'approve' : 'deny');
    const { data, error } = approve
      ? await supabase.auth.oauth.approveAuthorization(authorizationId)
      : await supabase.auth.oauth.denyAuthorization(authorizationId);
    if (error) {
      setBusy(null);
      return setError(error.message);
    }
    redirect(data.redirect_url);
  }

  if (!authorizationId) {
    return (
      <Screen title="Autorisation">
        <ThemedText style={styles.error}>Lien d’autorisation incomplet : identifiant manquant.</ThemedText>
      </Screen>
    );
  }

  return (
    <Screen title="Autoriser l’accès">
      {error && <ThemedText style={styles.error}>{error}</ThemedText>}
      {!details && !error && <ActivityIndicator />}
      {details && (
        <ThemedView type="backgroundElement" style={styles.card}>
          <ThemedText>
            <ThemedText type="smallBold">{details.client.name || 'Une application'}</ThemedText> demande à accéder à
            tes projets IA Master.
          </ThemedText>
          <ThemedText type="small" themeColor="textSecondary">
            Elle pourra lire tes projets, tâches et notes, créer des tâches et des notes, et déposer des résultats.
            Elle ne verra jamais tes clés API.
          </ThemedText>
          <ThemedText type="small" themeColor="textSecondary">
            Compte : {details.user.email}
            {'\n'}Retour vers : {details.redirect_uri}
          </ThemedText>
          <View style={styles.actions}>
            <Button variant="secondary" label="Refuser" onPress={() => decide(false)} loading={busy === 'deny'} disabled={busy !== null} />
            <Button label="Autoriser" onPress={() => decide(true)} loading={busy === 'approve'} disabled={busy !== null} />
          </View>
        </ThemedView>
      )}
    </Screen>
  );
}

function redirect(url: string) {
  if (Platform.OS === 'web') window.location.assign(url);
  else Linking.openURL(url).catch(() => {});
}

const styles = StyleSheet.create({
  card: { padding: Spacing.four, borderRadius: Radius.large, gap: Spacing.three },
  actions: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: Spacing.two },
  error: { color: Accent.danger },
});
