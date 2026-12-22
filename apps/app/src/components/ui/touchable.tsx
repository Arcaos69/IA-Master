import { Pressable, StyleSheet, type PressableProps, type StyleProp, type ViewStyle } from 'react-native';

/**
 * Carte pressable à mettre sous `<Link asChild>` : le lien remplace le `style` en fonction d'un Pressable direct, qui
 * perdait alors son retour visuel au toucher.
 */
export function Touchable({ style, ...rest }: Omit<PressableProps, 'style'> & { style?: StyleProp<ViewStyle> }) {
  return <Pressable {...rest} style={({ pressed }) => [style, pressed && styles.pressed]} />;
}

const styles = StyleSheet.create({
  pressed: { opacity: 0.7 },
});
