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
import { DarkTheme, DefaultTheme, Stack, ThemeProvider, type Theme } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import type { ReactNode } from 'react';
import { ActivityIndicator, Platform, useColorScheme, View } from 'react-native';

import { Accent, Colors } from '@/constants/theme';
import { HideSplashScreen } from '@/components/splash';
import { SetupRequiredScreen } from '@/components/setup-required-screen';
import { SignInScreen } from '@/components/sign-in-screen';
import { useKeyboardViewport } from '@/hooks/use-keyboard-viewport';
import { AuthProvider, useAuth } from '@/lib/auth';
import { isSupabaseConfigured } from '@/lib/supabase';

SplashScreen.preventAutoHideAsync();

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
  if (!fontsReady) return null;

  return (
    <ThemeProvider value={navigationTheme(colorScheme === 'dark')}>
      <HideSplashScreen />
      <AuthProvider>
        <AuthGate>
          {/* Onglets de l'app, et pages hors onglets (consentement OAuth). */}
          <Stack screenOptions={{ headerShown: false }} />
        </AuthGate>
      </AuthProvider>
    </ThemeProvider>
  );
}

/** Seul un utilisateur connecté voit l'application. */
function AuthGate({ children }: { children: ReactNode }) {
  const { session, loading } = useAuth();
  if (!isSupabaseConfigured) return <SetupRequiredScreen />;
  if (loading) {
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
        <ActivityIndicator />
      </View>
    );
  }
  if (!session) return <SignInScreen />;
  return children;
}
