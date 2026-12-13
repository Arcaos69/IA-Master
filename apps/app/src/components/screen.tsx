import { bottomInset } from '@ia-master/core';
import { Link, type Href } from 'expo-router';
import type { ReactNode } from 'react';
import { Platform, ScrollView, StyleSheet } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { BottomTabInset, LinkTap, MaxContentWidth, Spacing } from '@/constants/theme';

type Props = {
  /** Titre affiché dans la page sur le web (sur mobile, la barre de navigation l'affiche). */
  title?: string;
  /** Lien de retour affiché au-dessus du titre sur le web. */
  back?: { href: Href; label: string };
  /** Page large (tableau en colonnes) : jusqu'à 1240 px sur ordinateur. */
  wide?: boolean;
  children: ReactNode;
};

const isWeb = Platform.OS === 'web';

/** Conteneur défilant, centré et limité en largeur, commun aux écrans de l'app. */
export function Screen({ title, back, wide, children }: Props) {
  const insets = useSafeAreaInsets();
  return (
    // Sur le web, le fond transparent laisse voir le papier quadrillé (global.css).
    <ThemedView style={[styles.container, isWeb && styles.transparent]}>
      <ScrollView
        contentContainerStyle={[
          styles.content,
          wide && styles.wide,
          isWeb && { paddingTop: Spacing.six + Spacing.four + insets.top },
        ]}
        keyboardShouldPersistTaps="handled">
        {isWeb && back && (
          <Link href={back.href} style={LinkTap}>
            <ThemedText type="linkPrimary">← {back.label}</ThemedText>
          </Link>
        )}
        {isWeb && title && <ThemedText type="subtitle">{title}</ThemedText>}
        {children}
      </ScrollView>
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  transparent: { backgroundColor: 'transparent' },
  wide: { maxWidth: 1240 },
  content: {
    width: '100%',
    maxWidth: MaxContentWidth,
    alignSelf: 'center',
    padding: Spacing.four,
    // Sur le web, la barre d'onglets flotte en haut de la page.
    paddingTop: isWeb ? Spacing.six + Spacing.four : Spacing.four,
    // Android : les onglets natifs placent déjà le contenu au-dessus de la barre (pas de marge en double).
    paddingBottom: bottomInset(Platform.OS, BottomTabInset, Spacing.six),
    gap: Spacing.four,
  },
});
