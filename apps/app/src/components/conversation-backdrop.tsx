import { type ComponentRef, type ReactNode, type RefObject, useCallback, useEffect, useRef, useState } from 'react';
import { AppState, type GestureResponderEvent, type LayoutChangeEvent, Platform, StyleSheet, View, type ViewStyle } from 'react-native';
import Animated, {
  cancelAnimation,
  Easing,
  type SharedValue,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withSpring,
  withTiming,
} from 'react-native-reanimated';

import { Accent } from '@/constants/theme';
import { useColorScheme } from '@/hooks/use-color-scheme';

/**
 * Fond vivant d'une conversation : de grands halos doux qui dérivent lentement, une lueur qui suit la souris (web et PC)
 * et une onde qui part du point touché. Tout est posé DERRIÈRE le contenu, ne capte aucun événement (pointerEvents « none »,
 * écoute des pointeurs sans preventDefault ni stopPropagation) et n'utilise que transform et opacity, sur le fil de l'interface.
 * Seule exception (web) : un double ou triple clic sur le vide (hors bulle de message, champ, lien, bouton) est retenu par
 * preventDefault sur mousedown, pour que le navigateur ne sélectionne pas de texte à côté de l'onde (voir shouldBlockMultiClick).
 * « Réduire les animations », onglet ou app cachés : les halos s'arrêtent, ni lueur ni onde.
 */

const isWeb = Platform.OS === 'web';
/** Android : fond allégé (2 cercles par halo, pas d'onde au toucher), le téléphone n'est pas fait pour animer 12 cercles en continu. */
const isAndroid = Platform.OS === 'android';
const WARM = '#D99A2B';
const RIPPLES = 4;
const RIPPLE_SIZE = 260;
const GLOW_SIZE = 320;

/** Attribut posé sur chaque bulle de message (web) : le texte y reste sélectionnable. */
export const BUBBLE_ATTR = 'data-bubble';
const KEEP_SELECTOR = `[${BUBBLE_ATTR}],input,textarea,select,a,button,[contenteditable="true"],[role="button"],[role="link"]`;

/** Faut-il retenir ce clic (detail = nombre de clics rapprochés) ? Oui seulement à partir du 2e, hors zone utile. */
export function shouldBlockMultiClick(detail: number, target: Element | null): boolean {
  if (detail < 2 || !target) return false;
  return !target.closest(KEEP_SELECTOR);
}

function rgba(hex: string, alpha: number): string {
  const n = Number.parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`;
}

/** Style réservé au web (flou, dégradé radial) : ignoré ailleurs. */
function web(style: Record<string, string>): ViewStyle | null {
  return isWeb ? (style as unknown as ViewStyle) : null;
}

/** Vrai tant que l'app ou l'onglet est visible. */
function useVisible(): boolean {
  const [visible, setVisible] = useState(() => (isWeb && typeof document !== 'undefined' ? document.visibilityState === 'visible' : true));
  useEffect(() => {
    if (isWeb) {
      const on = () => setVisible(document.visibilityState === 'visible');
      document.addEventListener('visibilitychange', on);
      return () => document.removeEventListener('visibilitychange', on);
    }
    const sub = AppState.addEventListener('change', (s) => setVisible(s === 'active'));
    return () => sub.remove();
  }, []);
  return visible;
}

/** « Réduire les animations » : réglage de l'appareil (Reanimated) et préférence du navigateur. */
function useCalm(): boolean {
  const reanimated = useReducedMotion();
  const [media, setMedia] = useState(() => isWeb && typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
  useEffect(() => {
    if (!isWeb || typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const on = () => setMedia(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return reanimated || media;
}

type Ripple = { x: SharedValue<number>; y: SharedValue<number>; scale: SharedValue<number>; opacity: SharedValue<number> };

function useRipple(): Ripple {
  return { x: useSharedValue(0), y: useSharedValue(0), scale: useSharedValue(0), opacity: useSharedValue(0) };
}

export function ConversationBackdrop({
  hostRef,
  tint = Accent.primary,
  children,
}: {
  /** Conteneur de la conversation : le parent s'en sert aussi (glisser-déposer de fichiers). */
  hostRef: RefObject<ComponentRef<typeof View> | null>;
  /** Couleur du projet (le Master) ; sinon le vermillon. */
  tint?: string;
  children: ReactNode;
}) {
  const dark = useColorScheme() === 'dark';
  const calm = useCalm();
  const visible = useVisible();
  const running = visible && !calm;
  const width = useSharedValue(1);
  const height = useSharedValue(1);

  // Lueur de la souris (web) : position élastique, visible seulement quand la souris est dans la conversation.
  const glowX = useSharedValue(0);
  const glowY = useSharedValue(0);
  const glowOn = useSharedValue(0);
  const ripples = [useRipple(), useRipple(), useRipple(), useRipple()];
  const next = useRef(0);
  const live = useRef({ running, ripples });
  useEffect(() => {
    live.current = { running, ripples };
  });
  // Pause (onglet caché, réduire les animations) : plus de lueur ni d'onde.
  useEffect(() => {
    if (!running) glowOn.value = withTiming(0, { duration: 150 });
  }, [running, glowOn]);

  const fire = useCallback((x: number, y: number) => {
    const { running: on, ripples: slots } = live.current;
    if (!on) return;
    const r = slots[next.current++ % RIPPLES];
    r.x.value = x;
    r.y.value = y;
    r.scale.value = 0.15;
    r.opacity.value = 0.6;
    r.scale.value = withTiming(1, { duration: 700, easing: Easing.out(Easing.cubic) });
    r.opacity.value = withTiming(0, { duration: 700, easing: Easing.out(Easing.quad) });
  }, []);

  // Web : souris et clic écoutés sur le conteneur, sans rien bloquer (écouteurs passifs, aucun preventDefault).
  useEffect(() => {
    const node = isWeb ? (hostRef.current as unknown as HTMLElement | null) : null;
    if (!node || typeof node.addEventListener !== 'function') return;
    const local = (e: PointerEvent) => {
      const box = node.getBoundingClientRect();
      return { x: e.clientX - box.left, y: e.clientY - box.top };
    };
    const move = (e: PointerEvent) => {
      if (!live.current.running || e.pointerType === 'touch') return;
      const { x, y } = local(e);
      if (glowOn.value < 0.05) {
        glowX.value = x;
        glowY.value = y;
      } else {
        glowX.value = withSpring(x, { damping: 18, stiffness: 70, mass: 0.9 });
        glowY.value = withSpring(y, { damping: 18, stiffness: 70, mass: 0.9 });
      }
      glowOn.value = withTiming(1, { duration: 250 });
    };
    const leave = () => {
      glowOn.value = withTiming(0, { duration: 300 });
    };
    const down = (e: PointerEvent) => {
      const { x, y } = local(e);
      fire(x, y);
    };
    // Double ou triple clic sur le vide : le navigateur ne sélectionne plus le mot ou le paragraphe voisin.
    // Le premier clic n'est jamais bloqué (la sélection d'une bulle, le focus et les boutons restent intacts).
    const mousedown = (e: MouseEvent) => {
      if (shouldBlockMultiClick(e.detail, e.target instanceof Element ? e.target : null)) e.preventDefault();
    };
    const opts = { passive: true } as const;
    node.addEventListener('mousedown', mousedown, { passive: false });
    node.addEventListener('pointermove', move, opts);
    node.addEventListener('pointerleave', leave, opts);
    node.addEventListener('pointerdown', down, opts);
    return () => {
      node.removeEventListener('mousedown', mousedown);
      node.removeEventListener('pointermove', move);
      node.removeEventListener('pointerleave', leave);
      node.removeEventListener('pointerdown', down);
    };
  }, [hostRef, fire, glowOn, glowX, glowY]);

  // Téléphone : toucher écouté sur le conteneur (onTouchStart ne prend pas la main : clics et défilement restent intacts).
  const onTouchStart = isWeb || isAndroid
    ? undefined
    : (e: GestureResponderEvent) => {
        const { pageX, pageY } = e.nativeEvent;
        hostRef.current?.measureInWindow((left, top) => fire(pageX - left, pageY - top));
      };

  const onLayout = (e: LayoutChangeEvent) => {
    width.value = e.nativeEvent.layout.width;
    height.value = e.nativeEvent.layout.height;
  };

  const glowStyle = useAnimatedStyle(() => ({
    opacity: glowOn.value,
    transform: [{ translateX: glowX.value - GLOW_SIZE / 2 }, { translateY: glowY.value - GLOW_SIZE / 2 }],
  }));

  const strength = dark ? 0.15 : 0.2;
  return (
    <View ref={hostRef} style={styles.flex} onLayout={onLayout} onTouchStart={onTouchStart}>
      <View
        pointerEvents="none"
        aria-hidden
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={styles.layer}>
        <Halo color={tint} alpha={strength} running={running} width={width} height={height} duration={26000} phase={0.15} box={HALOS[0]} />
        <Halo color={Accent.primary} alpha={strength} running={running} width={width} height={height} duration={34000} phase={0.7} box={HALOS[1]} />
        <Halo color={WARM} alpha={strength * 0.8} running={running} width={width} height={height} duration={22000} phase={0.45} box={HALOS[2]} />
        {isWeb && !calm && (
          <Animated.View
            style={[
              styles.glow,
              web({ backgroundImage: `radial-gradient(circle, ${rgba(tint, dark ? 0.3 : 0.38)} 0%, ${rgba(tint, 0)} 70%)` }),
              glowStyle,
            ]}
          />
        )}
        {!calm && !isAndroid && ripples.map((r, i) => <RippleView key={i} ripple={r} color={tint} />)}
      </View>
      {children}
    </View>
  );
}

/** Position et taille de chaque halo, en pourcentage du conteneur (valable de 360 px à un grand écran). */
const HALOS = [
  { size: '95%', left: '-25%', top: '-30%', dx: 0.14, dy: 0.12 },
  { size: '80%', left: '45%', top: '40%', dx: -0.12, dy: -0.14 },
  { size: '60%', left: '5%', top: '55%', dx: 0.16, dy: -0.1 },
] as const;

/** Cercles superposés d'un halo (iOS : 4 ; Android : 2, un peu plus marqués pour garder la même lueur). */
const rings = isAndroid ? [1, 0.5] : [1, 0.74, 0.5, 0.28];

function Halo({
  color,
  alpha,
  running,
  width,
  height,
  duration,
  phase,
  box,
}: {
  color: string;
  alpha: number;
  running: boolean;
  width: SharedValue<number>;
  height: SharedValue<number>;
  duration: number;
  phase: number;
  box: (typeof HALOS)[number];
}) {
  const p = useSharedValue(phase);
  useEffect(() => {
    if (!running) {
      cancelAnimation(p);
      return;
    }
    p.value = withRepeat(withTiming(1, { duration, easing: Easing.inOut(Easing.sin) }), -1, true);
    return () => cancelAnimation(p);
  }, [running, duration, p]);

  const drift = useAnimatedStyle(() => ({
    transform: [{ translateX: (p.value - 0.5) * 2 * box.dx * width.value }, { translateY: (p.value - 0.5) * 2 * box.dy * height.value }],
  }));

  return (
    <Animated.View
      style={[
        styles.halo,
        { width: box.size, left: box.left, top: box.top },
        // Web : un seul cercle dégradé et flouté. Ailleurs : cercles superposés qui imitent le dégradé, sans flou coûteux.
        web({ backgroundImage: `radial-gradient(circle, ${rgba(color, alpha * 1.4)} 0%, ${rgba(color, 0)} 68%)`, filter: 'blur(36px)', willChange: 'transform' }),
        drift,
      ]}>
      {!isWeb &&
        rings.map((r) => (
          <View key={r} style={[styles.ring, { width: `${r * 100}%`, backgroundColor: rgba(color, alpha / (isAndroid ? 2.4 : 4.5)) }]} />
        ))}
    </Animated.View>
  );
}

function RippleView({ ripple, color }: { ripple: Ripple; color: string }) {
  const style = useAnimatedStyle(() => ({
    opacity: ripple.opacity.value,
    transform: [{ translateX: ripple.x.value - RIPPLE_SIZE / 2 }, { translateY: ripple.y.value - RIPPLE_SIZE / 2 }, { scale: ripple.scale.value }],
  }));
  return <Animated.View style={[styles.ripple, { borderColor: rgba(color, 0.7), backgroundColor: rgba(color, 0.1) }, style]} />;
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  layer: { ...StyleSheet.absoluteFill, overflow: 'hidden' },
  halo: { position: 'absolute', aspectRatio: 1, borderRadius: 9999, alignItems: 'center', justifyContent: 'center' },
  ring: { position: 'absolute', aspectRatio: 1, borderRadius: 9999 },
  glow: { position: 'absolute', left: 0, top: 0, width: GLOW_SIZE, height: GLOW_SIZE, borderRadius: GLOW_SIZE / 2 },
  ripple: { position: 'absolute', left: 0, top: 0, width: RIPPLE_SIZE, height: RIPPLE_SIZE, borderRadius: RIPPLE_SIZE / 2, borderWidth: 2, opacity: 0 },
});
