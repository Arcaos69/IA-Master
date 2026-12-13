import { NativeTabs } from 'expo-router/native-tabs';
import { useColorScheme } from 'react-native';

import { Accent, Colors } from '@/constants/theme';
import { useOpenQuestions } from '@/lib/open-questions';

// Une icône système distincte par onglet : SF Symbols sur iOS, Material Symbols (`md`) sur Android.
export default function AppTabs() {
  const scheme = useColorScheme();
  const colors = Colors[scheme === 'dark' ? 'dark' : 'light'];
  // Questions du Master en attente : le nombre sur « Projets » (annoncé par le système avec l'onglet).
  const waiting = useOpenQuestions().questions.length;

  return (
    <NativeTabs
      backgroundColor={colors.background}
      indicatorColor={colors.backgroundElement}
      badgeBackgroundColor={Accent.primary}
      badgeTextColor={Accent.onPrimary}
      // Android : le nom reste affiché sous chaque icône (et pas seulement sous l'onglet choisi).
      labelVisibilityMode="labeled"
      iconColor={{ selected: Accent.primary }}
      labelStyle={{ selected: { color: colors.text } }}>
      <NativeTabs.Trigger name="atelier">
        <NativeTabs.Trigger.Label>Atelier</NativeTabs.Trigger.Label>
        <NativeTabs.Trigger.Icon sf="hammer" md="handyman" renderingMode="template" />
      </NativeTabs.Trigger>

      <NativeTabs.Trigger name="projets">
        <NativeTabs.Trigger.Label>Projets</NativeTabs.Trigger.Label>
        {/* Monté seulement s'il y a des questions : pas de « 0 ». */}
        {waiting > 0 && <NativeTabs.Trigger.Badge>{String(waiting)}</NativeTabs.Trigger.Badge>}
        <NativeTabs.Trigger.Icon sf="folder" md="folder" renderingMode="template" />
      </NativeTabs.Trigger>

      <NativeTabs.Trigger name="agents">
        <NativeTabs.Trigger.Label>Agents</NativeTabs.Trigger.Label>
        <NativeTabs.Trigger.Icon sf="person.3" md="smart_toy" renderingMode="template" />
      </NativeTabs.Trigger>

      <NativeTabs.Trigger name="quotas">
        <NativeTabs.Trigger.Label>Quotas</NativeTabs.Trigger.Label>
        <NativeTabs.Trigger.Icon sf="gauge" md="speed" renderingMode="template" />
      </NativeTabs.Trigger>

      <NativeTabs.Trigger name="reglages">
        <NativeTabs.Trigger.Label>Réglages</NativeTabs.Trigger.Label>
        <NativeTabs.Trigger.Icon sf="gearshape" md="settings" renderingMode="template" />
      </NativeTabs.Trigger>
    </NativeTabs>
  );
}
