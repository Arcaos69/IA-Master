import {
  Tabs,
  TabList,
  TabTrigger,
  TabSlot,
  TabTriggerSlotProps,
  TabListProps,
} from 'expo-router/ui';
import { Pressable, type PressableProps, useWindowDimensions, View, StyleSheet } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Accent, MaxContentWidth, Radius, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { useOpenQuestions } from '@/lib/open-questions';

import { BrandIcon } from './brand-icon';
import { ThemedText } from './themed-text';

export default function AppTabs() {
  const waiting = useOpenQuestions().questions.length;
  return (
    <Tabs>
      <TabSlot style={{ height: '100%' }} />
      <TabList asChild>
        <CustomTabList>
          <TabTrigger name="atelier" href="/atelier" asChild>
            <TabButton>Atelier</TabButton>
          </TabTrigger>
          <TabTrigger name="projets" href="/projets" asChild>
            <TabButton badge={waiting}>Projets</TabButton>
          </TabTrigger>
          <TabTrigger name="agents" href="/agents" asChild>
            <TabButton>Agents</TabButton>
          </TabTrigger>
          <TabTrigger name="quotas" href="/quotas" asChild>
            <TabButton>Quotas</TabButton>
          </TabTrigger>
          <TabTrigger name="reglages" href="/reglages" asChild>
            <TabButton>Réglages</TabButton>
          </TabTrigger>
        </CustomTabList>
      </TabList>
    </Tabs>
  );
}

/** Onglet : texte en mono, souligné vermillon quand il est actif. `badge` : questions qui attendent Antoine. */
export function TabButton({ children, isFocused, badge = 0, ...props }: TabTriggerSlotProps & { badge?: number }) {
  const narrow = useWindowDimensions().width < NARROW_MAX;
  return (
    <Pressable
      {...(props as PressableProps)}
      aria-label={
        badge ? `${String(children)}, ${badge} question${badge > 1 ? 's attendent' : ' attend'} ta réponse` : undefined
      }
      style={({ pressed }) => [styles.tabButton, narrow && styles.tabNarrow, pressed && styles.pressed]}>
      <ThemedText
        type="label"
        numberOfLines={1}
        style={narrow && styles.labelNarrow}
        themeColor={isFocused ? 'text' : 'textSecondary'}>
        {children}
      </ThemedText>
      <View style={[styles.underline, isFocused && { backgroundColor: Accent.primary }]} />
      {badge > 0 && (
        // Posée dans le coin : elle ne prend pas de largeur au libellé sur un écran de 360 px.
        <View aria-hidden style={styles.badge}>
          <ThemedText type="label" style={styles.badgeText}>
            {badge}
          </ThemedText>
        </View>
      )}
    </Pressable>
  );
}

/** En dessous de cette largeur, les cinq onglets se partagent toute la barre (sans le logo). */
const NARROW_MAX = 560;

export function CustomTabList(props: TabListProps) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const narrow = useWindowDimensions().width < NARROW_MAX;
  return (
    <View
      {...props}
      style={[styles.tabListContainer, narrow && styles.tabListNarrow, { paddingTop: Spacing.two + insets.top }]}>
      <View
        style={[
          styles.innerContainer,
          narrow && styles.innerNarrow,
          { backgroundColor: theme.background, borderColor: theme.border },
        ]}>
        {!narrow && (
          <>
            <BrandIcon size={28} />
            <View style={styles.spacer} />
          </>
        )}
        {props.children}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  tabListContainer: {
    position: 'absolute',
    width: '100%',
    paddingHorizontal: Spacing.three,
    paddingTop: Spacing.two,
    justifyContent: 'center',
    alignItems: 'center',
    flexDirection: 'row',
  },
  innerContainer: {
    paddingHorizontal: Spacing.three,
    borderRadius: Radius.large,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    flexGrow: 1,
    gap: Spacing.one,
    maxWidth: MaxContentWidth,
    minHeight: 52,
  },
  tabListNarrow: { paddingHorizontal: Spacing.two },
  innerNarrow: { paddingHorizontal: Spacing.one, gap: 0 },
  tabNarrow: { flexGrow: 1, flexShrink: 1, paddingHorizontal: Spacing.half },
  labelNarrow: { letterSpacing: 0.2 },
  spacer: { flex: 1 },
  pressed: { opacity: 0.7 },
  tabButton: {
    minHeight: 44,
    paddingHorizontal: Spacing.two + Spacing.one,
    justifyContent: 'center',
    alignItems: 'center',
    gap: Spacing.one,
  },
  underline: { height: 2, width: '100%', borderRadius: 1, backgroundColor: 'transparent' },
  badge: {
    position: 'absolute',
    top: -2,
    right: 0,
    minWidth: 16,
    height: 16,
    paddingHorizontal: Spacing.one,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: Accent.primary,
  },
  badgeText: { color: Accent.onPrimary, letterSpacing: 0 },
});
