import {
  Tabs,
  TabList,
  TabTrigger,
  TabSlot,
  TabTriggerSlotProps,
  TabListProps,
} from 'expo-router/ui';
import { Pressable, type PressableProps, View, StyleSheet } from 'react-native';

import { Accent, MaxContentWidth, Radius, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';

import { ThemedText } from './themed-text';

export default function AppTabs() {
  return (
    <Tabs>
      <TabSlot style={{ height: '100%' }} />
      <TabList asChild>
        <CustomTabList>
          <TabTrigger name="atelier" href="/atelier" asChild>
            <TabButton>Atelier</TabButton>
          </TabTrigger>
          <TabTrigger name="projets" href="/projets" asChild>
            <TabButton>Projets</TabButton>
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

/** Onglet : texte en mono, souligné vermillon quand il est actif. */
export function TabButton({ children, isFocused, ...props }: TabTriggerSlotProps) {
  return (
    <Pressable {...(props as PressableProps)} style={({ pressed }) => [styles.tabButton, pressed && styles.pressed]}>
      <ThemedText type="label" themeColor={isFocused ? 'text' : 'textSecondary'}>
        {children}
      </ThemedText>
      <View style={[styles.underline, isFocused && { backgroundColor: Accent.primary }]} />
    </Pressable>
  );
}

export function CustomTabList(props: TabListProps) {
  const theme = useTheme();
  return (
    <View {...props} style={styles.tabListContainer}>
      <View style={[styles.innerContainer, { backgroundColor: theme.background, borderColor: theme.border }]}>
        <View style={styles.brand}>
          <ThemedText type="heading">IA</ThemedText>
          <View style={styles.brandBar} />
        </View>
        <View style={styles.spacer} />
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
  brand: { alignItems: 'flex-start' },
  brandBar: { height: 3, width: 22, backgroundColor: Accent.primary, marginTop: -2 },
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
});
