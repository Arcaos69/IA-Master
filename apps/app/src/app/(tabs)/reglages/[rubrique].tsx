import { isSettingsSection } from '@ia-master/core';
import { Redirect, useLocalSearchParams } from 'expo-router';

import { SettingsSection } from '@/components/settings-page';

export default function RubriqueScreen() {
  const { rubrique } = useLocalSearchParams<{ rubrique: string }>();
  if (!isSettingsSection(rubrique)) return <Redirect href="/reglages" />;
  return <SettingsSection id={rubrique} />;
}
