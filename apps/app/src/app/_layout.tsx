import { DarkTheme, DefaultTheme, Stack, ThemeProvider } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import type { ReactNode } from 'react';
import { ActivityIndicator, useColorScheme, View } from 'react-native';

import { HideSplashScreen } from '@/components/splash';
import { SetupRequiredScreen } from '@/components/setup-required-screen';
import { SignInScreen } from '@/components/sign-in-screen';
import { AuthProvider, useAuth } from '@/lib/auth';
import { isSupabaseConfigured } from '@/lib/supabase';

SplashScreen.preventAutoHideAsync();

export default function RootLayout() {
  const colorScheme = useColorScheme();
  return (
    <ThemeProvider value={colorScheme === 'dark' ? DarkTheme : DefaultTheme}>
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
