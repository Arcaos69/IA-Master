import { Pressable, StyleSheet, type PressableProps, type StyleProp, type ViewStyle } from 'react-native';

import { PRESSED, WEB_PRESS } from '@/constants/motion';

/**
 * Ligne, carte ou lien pressable avec le retour commun (appui, survol, clavier). Convient sous `<Link asChild>` : le lien
 * remplace le `style` en fonction d'un Pressable direct, qui perdait alors son retour visuel au toucher.
 */
export function Touchable({ style, ...rest }: Omit<PressableProps, 'style'> & { style?: StyleProp<ViewStyle> }) {
  return <Pressable {...WEB_PRESS} {...rest} style={({ pressed }) => [style, pressed && styles.pressed]} />;
}

const styles = StyleSheet.create({
  pressed: PRESSED.soft,
});
