// Éléments visuels de la conversation vocale, dessinés sans police d'icônes : icône d'onde du bouton,
// icône de micro barré, croix, et grand indicateur animé de l'écran plein écran.
import type { VoicePhase } from '@ia-master/core';
import { useEffect, useState } from 'react';
import { Animated, Easing, Platform, StyleSheet, View } from 'react-native';

import { MicIcon } from '@/components/dictation-parts';
import { Accent } from '@/constants/theme';
import type { LevelRef } from '@/lib/dictation';

const WAVE_HEIGHTS = [6, 12, 18, 12, 6];
// Même épaisseur de trait que les autres icônes de la zone de saisie.

/** Icône « conversation vocale » : cinq barres de hauteurs différentes, comme une onde. */
export function VoiceIcon({ color }: { color: string }) {
  return (
    <View style={styles.waveIcon} aria-hidden>
      {WAVE_HEIGHTS.map((h, i) => (
        <View key={i} style={[styles.waveBar, { height: h, backgroundColor: color }]} />
      ))}
    </View>
  );
}

/** Micro, barré d'un trait quand il est en pause. */
export function PauseMicIcon({ color, paused }: { color: string; paused: boolean }) {
  return (
    <View style={styles.pauseHost} aria-hidden>
      <MicIcon color={color} />
      {paused ? <View style={[styles.slash, { backgroundColor: color }]} /> : null}
    </View>
  );
}

/** Croix de fermeture. */
export function CloseIcon({ color }: { color: string }) {
  return (
    <View style={styles.pauseHost} aria-hidden>
      <View style={[styles.cross, { backgroundColor: color, transform: [{ rotate: '45deg' }] }]} />
      <View style={[styles.cross, { backgroundColor: color, transform: [{ rotate: '-45deg' }] }]} />
    </View>
  );
}

const useNative = Platform.OS !== 'web';

/**
 * Grand indicateur : il suit la voix pendant l'écoute, bat doucement pendant l'envoi et l'attente,
 * et respire plus largement pendant que l'IA parle. Immobile et grisé quand le micro est en pause.
 */
export function VoiceOrb({
  phase,
  paused,
  level,
  size,
}: {
  phase: VoicePhase;
  paused: boolean;
  level: LevelRef;
  size: number;
}) {
  const [scale] = useState(() => new Animated.Value(1));
  const [halo] = useState(() => new Animated.Value(0));

  useEffect(() => {
    scale.stopAnimation();
    halo.stopAnimation();
    if (phase === 'listening' && paused) {
      Animated.timing(scale, { toValue: 0.9, duration: 200, useNativeDriver: useNative }).start();
      Animated.timing(halo, { toValue: 0, duration: 200, useNativeDriver: useNative }).start();
      return;
    }
    if (phase === 'listening') {
      Animated.timing(halo, { toValue: 0.35, duration: 200, useNativeDriver: useNative }).start();
      const id = setInterval(() => {
        const l = Math.min(1, level.current);
        Animated.timing(scale, { toValue: 1 + l * 0.4, duration: 90, easing: Easing.out(Easing.quad), useNativeDriver: useNative }).start();
      }, 90);
      return () => clearInterval(id);
    }
    const speaking = phase === 'speaking';
    const high = speaking ? 1.22 : 1.1;
    const half = speaking ? 520 : 800;
    Animated.timing(halo, { toValue: speaking ? 0.6 : 0.25, duration: 200, useNativeDriver: useNative }).start();
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(scale, { toValue: high, duration: half, easing: Easing.inOut(Easing.sin), useNativeDriver: useNative }),
        Animated.timing(scale, { toValue: 0.94, duration: half, easing: Easing.inOut(Easing.sin), useNativeDriver: useNative }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [phase, paused, level, scale, halo]);

  const color = paused && phase === 'listening' ? Accent.muted : Accent.primary;
  const outer = size * 1.45;
  return (
    <View style={{ width: outer, height: outer, alignItems: 'center', justifyContent: 'center' }} aria-hidden>
      <Animated.View
        style={[
          styles.circle,
          { width: outer, height: outer, borderRadius: outer / 2, backgroundColor: color, opacity: halo, transform: [{ scale }] },
        ]}
      />
      <Animated.View
        style={[styles.circle, { width: size, height: size, borderRadius: size / 2, backgroundColor: color, transform: [{ scale }] }]}
      />
      <View style={styles.orbIcon}>
        <View style={styles.orbBars}>
          {WAVE_HEIGHTS.map((h, i) => (
            <View
              key={i}
              style={[styles.orbBar, { height: h * (size / 90), width: Math.max(4, size / 22), backgroundColor: Accent.onPrimary }]}
            />
          ))}
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  waveIcon: { width: 22, height: 20, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 2 },
  waveBar: { width: 2, borderRadius: 1 },
  pauseHost: { width: 24, height: 24, alignItems: 'center', justifyContent: 'center' },
  slash: { position: 'absolute', width: 26, height: 2, borderRadius: 1, transform: [{ rotate: '-45deg' }] },
  cross: { position: 'absolute', width: 24, height: 2.5, borderRadius: 1 },
  circle: { position: 'absolute' },
  orbIcon: { position: 'absolute', alignItems: 'center', justifyContent: 'center' },
  orbBars: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  orbBar: { borderRadius: 4 },
});
