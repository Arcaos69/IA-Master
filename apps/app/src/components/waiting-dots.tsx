import { useEffect } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, {
  Easing,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withRepeat,
  withSequence,
  withTiming,
} from 'react-native-reanimated';

import { Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

const EASE = { duration: 420, easing: Easing.inOut(Easing.quad) };

/**
 * Trois points qui respirent pendant que la réponse se fait attendre. La ligne a la hauteur d'une ligne de texte :
 * quand le texte arrive à sa place, la page ne saute pas.
 */
export function WaitingDots({ label }: { label: string }) {
  return (
    <View role="status" aria-label={label} style={styles.row}>
      <Dot delay={0} />
      <Dot delay={140} />
      <Dot delay={280} />
    </View>
  );
}

function Dot({ delay }: { delay: number }) {
  const theme = useTheme();
  const still = useReducedMotion();
  const beat = useSharedValue(0);
  useEffect(() => {
    if (still) return;
    beat.value = withDelay(delay, withRepeat(withSequence(withTiming(1, EASE), withTiming(0, EASE)), -1));
  }, [beat, delay, still]);
  const style = useAnimatedStyle(() => ({ opacity: 0.35 + 0.65 * beat.value, transform: [{ translateY: -3 * beat.value }] }));
  return <Animated.View style={[styles.dot, { backgroundColor: theme.textSecondary }, style]} />;
}

const styles = StyleSheet.create({
  // Même hauteur que l'interligne du texte des réponses.
  row: { height: 24, flexDirection: 'row', alignItems: 'center', gap: Spacing.one },
  dot: { width: 6, height: 6, borderRadius: 3 },
});
