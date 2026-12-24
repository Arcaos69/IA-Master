import { bottomInset } from '@ia-master/core';
import { Link, type Href } from 'expo-router';
import type { ReactNode } from 'react';
import { FlatList, Platform, ScrollView, StyleSheet, View, type ListRenderItem } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { GridPaint } from '@/components/grid-paint';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { BottomTabInset, LinkTap, MaxContentWidth, Spacing } from '@/constants/theme';

type Props<T> = {
  /** Titre affiché dans la page sur le web (sur mobile, la barre de navigation l'affiche). */
  title?: string;
  /** Lien de retour affiché au-dessus du titre sur le web. */
  back?: { href: Href; label: string; dismiss?: boolean };
  /** Page large (tableau en colonnes) : jusqu'à 1240 px sur ordinateur. */
  wide?: boolean;
  children: ReactNode;
  /**
   * Liste qui peut devenir longue : seules les lignes proches de l'écran sont dessinées. `children` passe au-dessus,
   * `footer` en dessous ; l'espace entre les lignes est à la charge de `renderItem`.
   */
  list?: {
    data: readonly T[];
    keyExtractor: (item: T) => string;
    renderItem: ListRenderItem<T>;
    footer?: ReactNode;
  };
};

const isWeb = Platform.OS === 'web';

/** Conteneur défilant, centré et limité en largeur, commun aux écrans de l'app. */
export function Screen<T = never>({ title, back, wide, children, list }: Props<T>) {
  const insets = useSafeAreaInsets();
  const contentStyle = [styles.content, wide && styles.wide, isWeb && { paddingTop: Spacing.six + Spacing.four + insets.top }];
  const head = (
    <>
      {isWeb && back && (
        <Link href={back.href} dismissTo={back.dismiss} style={LinkTap}>
          <ThemedText type="linkPrimary">← {back.label}</ThemedText>
        </Link>
      )}
      {isWeb && title && <ThemedText type="subtitle">{title}</ThemedText>}
      {children}
    </>
  );
  return (
    // Sur le web, le fond transparent laisse voir le papier quadrillé (global.css).
    <ThemedView style={[styles.container, isWeb && styles.transparent]}>
      <GridPaint />
      {list ? (
        <FlatList
          data={list.data}
          keyExtractor={list.keyExtractor}
          renderItem={list.renderItem}
          // Des éléments et non des composants : un champ de saisie garde le focus d'un rendu à l'autre.
          ListHeaderComponent={<View style={styles.group}>{head}</View>}
          ListFooterComponent={list.footer ? <View style={[styles.group, styles.footer]}>{list.footer}</View> : undefined}
          // Pas de `gap` ici : il s'ajouterait aussi autour des cales de la virtualisation.
          contentContainerStyle={[contentStyle, styles.noGap]}
          keyboardShouldPersistTaps="handled"
        />
      ) : (
        <ScrollView contentContainerStyle={contentStyle} keyboardShouldPersistTaps="handled">
          {head}
        </ScrollView>
      )}
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  transparent: { backgroundColor: 'transparent' },
  wide: { maxWidth: 1240 },
  group: { gap: Spacing.four },
  footer: { marginTop: Spacing.four },
  noGap: { gap: 0 },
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
