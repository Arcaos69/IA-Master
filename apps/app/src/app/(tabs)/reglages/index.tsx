import { Stack, usePathname } from 'expo-router';

import { Screen } from '@/components/screen';
import { SettingsMenu } from '@/components/settings-menu';
import { SettingsSection, useWideSettings } from '@/components/settings-page';

export default function ReglagesScreen() {
  const wide = useWideSettings();
  const pathname = usePathname();

  if (wide) {
    // Grand écran : le menu est déjà à gauche. Sous une autre rubrique (lien direct), rien n'est monté ici.
    return pathname.startsWith('/reglages/') ? null : <SettingsSection id="serveur" />;
  }
  return (
    <>
      <Stack.Screen options={{ title: 'Réglages' }} />
      <Screen title="Réglages">
        <SettingsMenu />
      </Screen>
    </>
  );
}
