import { SETTINGS_SECTIONS, type SettingsSectionId } from '@ia-master/core';
import { Stack } from 'expo-router';
import { useWindowDimensions } from 'react-native';

import { AgentAppearanceCard } from '@/components/agent-appearance-card';
import { AiRolesCard } from '@/components/ai-roles-card';
import { ApiKeysCard } from '@/components/api-keys-card';
import { AppearanceCard } from '@/components/appearance-card';
import { ApplicationsCard } from '@/components/applications-card';
import { EngineStatusCard } from '@/components/engine-status';
import { GithubCard } from '@/components/github-card';
import { McpConnectorCard } from '@/components/mcp-connector-card';
import { NotificationsCard } from '@/components/notifications-card';
import { Screen } from '@/components/screen';
import { ServerCard } from '@/components/server-card';
import { SubscriptionsCard } from '@/components/subscriptions-card';
import { VoiceCard } from '@/components/voice-card';

/** À partir de cette largeur : menu à gauche, rubrique à droite. */
export function useWideSettings() {
  return useWindowDimensions().width >= 900;
}

function Section({ id }: { id: SettingsSectionId }) {
  switch (id) {
    case 'serveur':
      return (
        <>
          <ServerCard />
          <EngineStatusCard />
          <SubscriptionsCard />
        </>
      );
    case 'modeles':
      return <AiRolesCard />;
    case 'notifications':
      return <NotificationsCard />;
    case 'apparence':
      return (
        <>
          <AppearanceCard />
          <AgentAppearanceCard />
        </>
      );
    case 'voix':
      return <VoiceCard />;
    case 'github':
      return <GithubCard />;
    case 'avance':
      return (
        <>
          <ApiKeysCard />
          <McpConnectorCard />
          <ApplicationsCard />
        </>
      );
  }
}

/** Une rubrique des Réglages ; seule celle-ci est montée. */
export function SettingsSection({ id }: { id: SettingsSectionId }) {
  const wide = useWideSettings();
  const name = SETTINGS_SECTIONS.find((s) => s.id === id)!.name;
  return (
    <>
      <Stack.Screen options={{ title: name }} />
      <Screen title={name} back={wide ? undefined : { href: '/reglages', label: 'Réglages', dismiss: true }}>
        <Section id={id} />
      </Screen>
    </>
  );
}
