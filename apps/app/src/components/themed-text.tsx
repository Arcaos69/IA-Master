import { Platform, StyleSheet, Text, type TextProps, type TextStyle } from 'react-native';

import { Fonts, ThemeColor } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

export type ThemedTextProps = TextProps & {
  type?:
    | 'default'
    | 'title'
    | 'small'
    | 'smallBold'
    | 'subtitle'
    | 'heading'
    | 'link'
    | 'linkPrimary'
    | 'code'
    /** Petite étiquette en capitales, police mono : « EN COURS », « 5 H ». */
    | 'label'
    /** Grand chiffre en mono : pourcentages, compteurs. */
    | 'figure';
  themeColor?: ThemeColor;
};

export function ThemedText({ style, type = 'default', themeColor, ...rest }: ThemedTextProps) {
  const theme = useTheme();
  const color = type === 'linkPrimary' ? theme.accentText : theme[themeColor ?? 'text'];
  return <Text style={[{ color }, styles.shrink, styles[type], style]} {...rest} />;
}

const styles = StyleSheet.create({
  // Dans une rangée, un texte doit pouvoir se resserrer et passer à la ligne au lieu d'élargir la page.
  // Web : un mot trop long (adresse, e-mail, nom collé) se coupe aussi quand le cadre se règle sur son texte.
  // « wordWrap » est l'ancien nom d'overflow-wrap : react-native-web l'emploie déjà, on le remplace donc à coup sûr.
  shrink: { minWidth: 0, ...(Platform.OS === 'web' ? ({ wordWrap: 'anywhere' } as unknown as TextStyle) : null) },
  small: { fontFamily: Fonts.body, fontSize: 14, lineHeight: 20 },
  smallBold: { fontFamily: Fonts.bold, fontSize: 14, lineHeight: 20 },
  default: { fontFamily: Fonts.body, fontSize: 16, lineHeight: 24 },
  title: { fontFamily: Fonts.bold, fontSize: 44, lineHeight: 46, letterSpacing: -1.5 },
  subtitle: { fontFamily: Fonts.bold, fontSize: 30, lineHeight: 34, letterSpacing: -0.8 },
  heading: { fontFamily: Fonts.display, fontSize: 20, lineHeight: 26, letterSpacing: -0.3 },
  link: { fontFamily: Fonts.medium, lineHeight: 30, fontSize: 14 },
  linkPrimary: { fontFamily: Fonts.medium, lineHeight: 30, fontSize: 14 },
  code: { fontFamily: Fonts.mono, fontSize: 12 },
  label: { fontFamily: Fonts.monoBold, fontSize: 11, lineHeight: 14, letterSpacing: 1.2, textTransform: 'uppercase' },
  figure: { fontFamily: Fonts.monoBold, fontSize: 28, lineHeight: 32, letterSpacing: -0.5 },
});
