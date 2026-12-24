/**
 * Identité visuelle « carnet d'atelier » : anthracite chaud, papier crème, une seule couleur signal.
 * Les noms des couleurs (text, background…) sont partagés par tous les écrans : changer une valeur ici
 * change toute l'application.
 */

import '@/global.css';

import { Platform } from 'react-native';

export const Colors = {
  light: {
    text: '#1C1A16',
    background: '#F4EFE4',
    backgroundElement: '#FBF8F1',
    backgroundSelected: '#E8E0CF',
    textSecondary: '#6B6457',
    border: '#DDD4C1',
    /** Couleur signal lisible comme texte sur ce fond. */
    accentText: '#B23A0B',
  },
  dark: {
    text: '#F2ECE0',
    background: '#16140F',
    backgroundElement: '#211E18',
    backgroundSelected: '#302B23',
    textSecondary: '#A39A8A',
    border: '#3A342A',
    accentText: '#FF7A45',
  },
} as const;

export type ThemeColor = keyof typeof Colors.light & keyof typeof Colors.dark;

/**
 * Familles chargées par useAppFonts (app/_layout.tsx). Avec une police personnalisée, la graisse se choisit
 * par la famille (fontWeight ne change pas de fichier sur mobile).
 */
export const Fonts = {
  body: 'SpaceGrotesk_400Regular',
  medium: 'SpaceGrotesk_500Medium',
  display: 'SpaceGrotesk_600SemiBold',
  bold: 'SpaceGrotesk_700Bold',
  mono: 'JetBrainsMono_500Medium',
  monoBold: 'JetBrainsMono_700Bold',
} as const;

/** Couleurs communes aux deux thèmes. */
export const Accent = {
  /** Vermillon : action principale et « en cours ». Le texte posé dessus est l'encre sombre. */
  primary: '#FF5A1F',
  onPrimary: '#16140F',
  danger: '#D6452B',
  success: '#5E8C61',
  warning: '#D99A2B',
  muted: '#8A8172',
} as const;

/** Huit teintes « crayon de couleur » au choix pour chaque projet. */
export const ProjectColors = [
  { id: 'vermillon', label: 'Vermillon', value: '#FF5A1F' },
  { id: 'ocre', label: 'Ocre', value: '#D99A2B' },
  { id: 'sauge', label: 'Sauge', value: '#7FA67A' },
  { id: 'ardoise', label: 'Ardoise', value: '#5F86B3' },
  { id: 'prune', label: 'Prune', value: '#A0628C' },
  { id: 'sable', label: 'Sable', value: '#C8B48A' },
  { id: 'lagon', label: 'Lagon', value: '#3FA3A0' },
  { id: 'brique', label: 'Brique', value: '#B5523B' },
] as const;
export type ProjectColorId = (typeof ProjectColors)[number]['id'];

export function projectColor(id: string | null | undefined): string {
  return ProjectColors.find((c) => c.id === id)?.value ?? ProjectColors[1].value;
}

/**
 * Une couleur par compte (emplacement de batterie 1 puis 2) : vermillon et bleu, qui restent distincts pour un
 * daltonien. Sert aux câbles et aux repères, jamais aux jauges (elles disent le niveau).
 */
export const AccountColors = {
  light: ['#D9480F', '#2F6690'],
  dark: ['#FF5A1F', '#5FA8E8'],
} as const;

export const Spacing = {
  half: 2,
  one: 4,
  two: 8,
  three: 16,
  four: 24,
  five: 32,
  six: 64,
} as const;

/** Coins peu arrondis : un outil, pas un jouet. */
export const Radius = {
  small: 4,
  medium: 6,
  large: 10,
} as const;

/**
 * Zones touchables d'au moins 44×44 sur téléphone. `hitSlop` n'a aucun effet sur le web (react-native-web) : c'est la
 * zone elle-même qui doit être assez grande.
 */
export const Touch = 44;
/** Texte ou petit élément pressable. */
export const Tap = { minHeight: Touch, minWidth: Touch, justifyContent: 'center' } as const;
/** Lien « linkPrimary » (30 px de haut) : zone de 44 px sans déplacer le reste. */
export const LinkTap = { paddingVertical: 7, marginVertical: -7 } as const;

export const BottomTabInset = Platform.select({ ios: 50, android: 80 }) ?? 0;
export const MaxContentWidth = 880;
