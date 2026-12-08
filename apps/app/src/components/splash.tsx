import * as SplashScreen from 'expo-splash-screen';
import { useEffect } from 'react';

/** Masque l'écran de démarrage natif dès que la première vue est prête. */
export function HideSplashScreen() {
  useEffect(() => {
    SplashScreen.hideAsync();
  }, []);
  return null;
}
