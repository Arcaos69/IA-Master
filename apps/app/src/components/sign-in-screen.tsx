import { useState } from 'react';
import { ScrollView, StyleSheet } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { BrandIcon } from '@/components/brand-icon';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Button } from '@/components/ui/button';
import { TextField } from '@/components/ui/text-field';
import { Accent, Spacing } from '@/constants/theme';
import { supabase } from '@/lib/supabase';

type Mode = 'sign-in' | 'sign-up';

export function SignInScreen() {
  const [mode, setMode] = useState<Mode>('sign-in');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState<{ kind: 'error' | 'info'; text: string } | null>(null);

  async function submit() {
    if (!supabase) return;
    setLoading(true);
    setMessage(null);
    const credentials = { email: email.trim(), password };
    const { data, error } =
      mode === 'sign-in'
        ? await supabase.auth.signInWithPassword(credentials)
        : await supabase.auth.signUp(credentials);
    setLoading(false);
    if (error) {
      setMessage({ kind: 'error', text: error.message });
    } else if (mode === 'sign-up' && !data.session) {
      setMessage({ kind: 'info', text: 'Compte créé. Confirme ton adresse depuis l’e-mail reçu, puis connecte-toi.' });
      setMode('sign-in');
    }
  }

  const isSignIn = mode === 'sign-in';

  return (
    <ThemedView style={styles.flex}>
      {/* Défilable : clavier ouvert, le bouton de connexion reste accessible. */}
      <ScrollView contentContainerStyle={styles.container} keyboardShouldPersistTaps="handled">
      <SafeAreaView style={styles.card}>
        <BrandIcon size={64} />
        <ThemedText type="subtitle">IA Master</ThemedText>
        <ThemedText themeColor="textSecondary">
          {isSignIn ? 'Connecte-toi pour retrouver tes projets.' : 'Crée ton compte IA Master.'}
        </ThemedText>

        <TextField
          label="E-mail"
          value={email}
          onChangeText={setEmail}
          autoCapitalize="none"
          autoComplete="email"
          keyboardType="email-address"
          inputMode="email"
        />
        <TextField
          label="Mot de passe"
          value={password}
          onChangeText={setPassword}
          secureTextEntry
          autoComplete={isSignIn ? 'current-password' : 'new-password'}
          onSubmitEditing={submit}
        />

        {message && (
          <ThemedText type="small" style={message.kind === 'error' ? styles.error : undefined}>
            {message.text}
          </ThemedText>
        )}

        <Button
          label={isSignIn ? 'Se connecter' : 'Créer le compte'}
          onPress={submit}
          loading={loading}
          disabled={!email || password.length < 8}
        />
        <Button
          variant="secondary"
          label={isSignIn ? 'Pas encore de compte ? Créer un compte' : 'J’ai déjà un compte'}
          onPress={() => {
            setMessage(null);
            setMode(isSignIn ? 'sign-up' : 'sign-in');
          }}
        />
        <ThemedText type="small" themeColor="textSecondary">
          Mot de passe de 8 caractères minimum.
        </ThemedText>
      </SafeAreaView>
      </ScrollView>
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  container: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', padding: Spacing.four },
  card: { width: '100%', maxWidth: 400, gap: Spacing.three },
  error: { color: Accent.danger },
});
