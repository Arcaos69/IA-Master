import {
  JetBrainsMono_500Medium,
  JetBrainsMono_700Bold,
  useFonts as useMonoFonts,
} from '@expo-google-fonts/jetbrains-mono';
import {
  SpaceGrotesk_400Regular,
  SpaceGrotesk_500Medium,
  SpaceGrotesk_600SemiBold,
  SpaceGrotesk_700Bold,
  useFonts as useDisplayFonts,
} from '@expo-google-fonts/space-grotesk';
import { DarkTheme, DefaultTheme, Stack, ThemeProvider, useRouter, type Href, type Theme } from 'expo-router';
import { Fragment, useEffect, useState, type ReactNode } from 'react';
import { Platform, StyleSheet } from 'react-native';

import { Accent, Colors } from '@/constants/theme';
import { OpeningScreen } from '@/components/splash';
import { SetupRequiredScreen } from '@/components/setup-required-screen';
import { SignInScreen } from '@/components/sign-in-screen';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { UpdateBanner } from '@/components/update-banner';
import { AgentStylesProvider } from '@/hooks/use-agent-styles';
import { ThemePreferenceProvider, useColorScheme } from '@/hooks/use-color-scheme';
import { useKeyboardViewport } from '@/hooks/use-keyboard-viewport';
import { AuthProvider, useAuth } from '@/lib/auth';
import { startDesktopNotifications } from '@/lib/desktop-notifications';
import { OpenQuestionsProvider } from '@/lib/open-questions';
import { startNotificationOpening } from '@/lib/push';
import { isSupabaseConfigured } from '@/lib/supabase';

// Protection générale : une erreur d'affichage non rattrapée plus bas montre un écran au lieu de fermer l'application.
export { ErrorScreen as ErrorBoundary } from '@/components/error-screen';

/** En-têtes et fonds de navigation aux couleurs de l'atelier. */
function navigationTheme(dark: boolean): Theme {
  const base = dark ? DarkTheme : DefaultTheme;
  const c = Colors[dark ? 'dark' : 'light'];
  return {
    ...base,
    colors: {
      ...base.colors,
      primary: Accent.primary,
      // Sur le web, le papier quadrillé de global.css reste visible derrière les écrans.
      background: Platform.OS === 'web' ? 'transparent' : c.background,
      card: c.background,
      text: c.text,
      border: c.border,
      notification: Accent.primary,
    },
  };
}

export default function RootLayout() {
  // Le choix d'apparence (Automatique, Clair, Sombre) vaut pour toute l'application.
  return (
    <ThemePreferenceProvider>
      <AgentStylesProvider>
        <RootContent />
      </AgentStylesProvider>
    </ThemePreferenceProvider>
  );
}

function RootContent() {
  useKeyboardViewport();
  const colorScheme = useColorScheme();
  const [displayLoaded, displayError] = useDisplayFonts({
    SpaceGrotesk_400Regular,
    SpaceGrotesk_500Medium,
    SpaceGrotesk_600SemiBold,
    SpaceGrotesk_700Bold,
  });
  const [monoLoaded, monoError] = useMonoFonts({ JetBrainsMono_500Medium, JetBrainsMono_700Bold });
  // En cas d'échec de chargement, l'app s'affiche quand même avec les polices du système.
  const fontsReady = (displayLoaded || !!displayError) && (monoLoaded || !!monoError);
  const [sessionKnown, setSessionKnown] = useState(false);

  return (
    <>
      {/* La session se lit pendant que les polices chargent, pas après. */}
      <AuthProvider>
        {fontsReady && (
          <ThemeProvider value={navigationTheme(colorScheme === 'dark')}>
            <AuthGate onSessionKnown={setSessionKnown}>
              {/* Questions du Master en attente : lues une fois pour toutes les pages. */}
              <OpenQuestionsProvider>
                {/* Application Android : bandeau « Mettre à jour » quand une version plus récente existe. */}
                <UpdateBanner />
                {/* Application Android : toucher une notification ouvre l'écran concerné. */}
                <NotificationOpener />
                {/* Application PC : notifications Windows par la connexion temps réel. */}
                <DesktopNotifier />
                {/* Onglets de l'app, et pages hors onglets (consentement OAuth). */}
                <Stack screenOptions={{ headerShown: false }} />
              </OpenQuestionsProvider>
            </AuthGate>
          </ThemeProvider>
        )}
      </AuthProvider>
      {/* Par-dessus l'app, du lancement jusqu'à ce qu'elle soit prête. */}
      <OpeningScreen fontsReady={fontsReady} ready={fontsReady && sessionKnown} />
    </>
  );
}

/** Écoute les notifications touchées (Android seulement) et ouvre la page indiquée, si elle est sûre. */
function NotificationOpener() {
  const router = useRouter();
  useEffect(() => {
    let stop: (() => void) | undefined;
    let cancelled = false;
    startNotificationOpening((path) => router.push(path as Href))
      .then((fn) => {
        if (cancelled) fn();
        else stop = fn;
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      stop?.();
    };
  }, [router]);
  return null;
}

/** Application PC seulement : affiche une notification Windows quand la fenêtre n'a pas le focus. */
function DesktopNotifier() {
  const router = useRouter();
  useEffect(() => startDesktopNotifications((path) => router.push(path as Href)), [router]);
  return null;
}

/** Seul un utilisateur connecté voit l'application. */
function AuthGate({ children, onSessionKnown }: { children: ReactNode; onSessionKnown: (known: boolean) => void }) {
  const { session, loading } = useAuth();
  const known = !isSupabaseConfigured || !loading;

  useEffect(() => {
    if (known) onSessionKnown(true);
  }, [known, onSessionKnown]);

  if (!isSupabaseConfigured) return <SetupRequiredScreen />;
  // Caché par l'écran d'ouverture ; ne se voit que si la session tarde au-delà de son délai de sécurité.
  if (loading) {
    return (
      <ThemedView style={styles.waiting}>
        <ThemedText themeColor="textSecondary">Connexion en cours…</ThemedText>
      </ThemedView>
    );
  }
  if (!session) return <SignInScreen />;
  // Autre compte sans déconnexion (autre onglet du navigateur) : les écrans repartent de zéro.
  return <Fragment key={session.user.id}>{children}</Fragment>;
}

const styles = StyleSheet.create({
  waiting: { flex: 1, alignItems: 'center', justifyContent: 'center' },
});
