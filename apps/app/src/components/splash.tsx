import { Image } from 'expo-image';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, {
  Easing,
  FadeIn,
  FadeOut,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withRepeat,
  withSequence,
  withTiming,
} from 'react-native-reanimated';

import { Fonts } from '@/constants/theme';

const FADE_MS = 250;
/** Filet de sécurité : l'écran d'ouverture ne reste jamais bloqué. */
const MAX_WAIT_MS = 12_000;

SplashScreen.preventAutoHideAsync();
SplashScreen.setOptions({ duration: FADE_MS, fade: true });

export type OpeningScreenProps = {
  fontsReady: boolean;
  /** Polices chargées et session connue : on entre dans l'app. */
  ready: boolean;
};

/**
 * Écran d'ouverture d'Android et iOS (version web : splash.web.tsx). Il prend la suite de l'écran natif avec le même
 * logo, à la même taille et au même endroit (« imageWidth » dans app.json), puis le point bat la mesure.
 */
export function OpeningScreen({ fontsReady, ready }: OpeningScreenProps) {
  const [expired, setExpired] = useState(false);
  const [drawn, setDrawn] = useState({ m: false, point: false });
  const visible = !ready && !expired;
  // L'écran natif ne s'en va que lorsque le même logo est dessiné dessous (ou s'il n'y a plus rien à attendre).
  const handOver = (drawn.m && drawn.point) || !visible;
  const reducedMotion = useReducedMotion();
  const lift = useSharedValue(0);
  const pointStyle = useAnimatedStyle(() => ({ transform: [{ translateY: lift.get() }] }));

  const markM = useCallback(() => setDrawn((d) => ({ ...d, m: true })), []);
  const markPoint = useCallback(() => setDrawn((d) => ({ ...d, point: true })), []);

  useEffect(() => {
    const timer = setTimeout(() => setExpired(true), MAX_WAIT_MS);
    return () => clearTimeout(timer);
  }, []);

  useEffect(() => {
    if (!handOver) return;
    SplashScreen.hide();
    if (reducedMotion) return;
    // Départ après le fondu de l'écran natif, sinon on verrait deux points.
    lift.set(
      withDelay(
        FADE_MS,
        withRepeat(
          withSequence(
            withTiming(-10, { duration: 500, easing: Easing.out(Easing.cubic) }),
            withTiming(0, { duration: 500, easing: Easing.in(Easing.cubic) }),
            withTiming(0, { duration: 100 }),
          ),
          -1,
        ),
      ),
    );
  }, [handOver, reducedMotion, lift]);

  if (!visible) return null;

  return (
    <Animated.View
      exiting={FadeOut.duration(FADE_MS)}
      style={styles.screen}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants">
      <StatusBar style="light" />
      <View style={styles.logo}>
        <Image source={require('@/assets/images/splash-m.png')} style={StyleSheet.absoluteFill} onDisplay={markM} />
        <Animated.View style={[StyleSheet.absoluteFill, pointStyle]}>
          <Image
            source={require('@/assets/images/splash-point.png')}
            style={StyleSheet.absoluteFill}
            onDisplay={markPoint}
          />
        </Animated.View>
      </View>
      {fontsReady && (
        <Animated.Text entering={FadeIn.duration(FADE_MS)} style={styles.name}>
          IA Master
        </Animated.Text>
      )}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  screen: { ...StyleSheet.absoluteFill, zIndex: 10, backgroundColor: '#16140F' },
  logo: { position: 'absolute', left: '50%', top: '50%', width: 216, height: 216, marginLeft: -108, marginTop: -108 },
  // Placé à part : le logo reste exactement au centre, comme sur l'écran natif.
  name: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: '50%',
    marginTop: 84,
    textAlign: 'center',
    color: '#F4EFE4',
    fontFamily: Fonts.display,
    fontSize: 22,
    lineHeight: 28,
  },
});
