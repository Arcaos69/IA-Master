import { Linking, Platform } from 'react-native';

import { Disclosure, Hint, SettingsBlock, SettingsRow } from '@/components/settings-ui';
import { Button } from '@/components/ui/button';
import { ANDROID_APP_URL, desktopVersion, WINDOWS_APP_URL } from '@/lib/bureau';

/** « Applications » : installer IA Master sur ses appareils (Windows et Android). */
export function ApplicationsCard() {
  // L'app mobile n'a rien à proposer ici pour l'instant.
  if (Platform.OS !== 'web') return null;
  const version = desktopVersion();

  if (version !== null) {
    return (
      <SettingsBlock title="Applications">
        <SettingsRow title={`Application Windows, version ${version}`} detail="Mises à jour automatiques." />
      </SettingsBlock>
    );
  }

  return (
    <SettingsBlock title="Applications" intro="IA Master sur ton PC ou ton téléphone Android.">
      <SettingsRow
        title="Windows"
        detail="Sa propre fenêtre, une icône sur le bureau."
        action={<Button label="Télécharger pour Windows" onPress={() => Linking.openURL(WINDOWS_APP_URL)} />}>
        <Hint>Si Windows affiche un avertissement, clique « Informations complémentaires » puis « Exécuter quand même ».</Hint>
      </SettingsRow>
      <SettingsRow
        title="Android"
        detail="Une vraie application. Android peut demander d’autoriser ton navigateur à installer des applications."
        action={<Button label="Application Android" onPress={() => Linking.openURL(ANDROID_APP_URL)} />}>
        <Disclosure label="Comment l’installer" about="application Android">
          <Hint>1. Ouvre ce site sur ton téléphone et touche le bouton : le fichier se télécharge.</Hint>
          <Hint>
            2. Si Android le demande, autorise ton navigateur à installer des applications (« Autoriser depuis cette
            source »).
          </Hint>
          <Hint>3. Ouvre le fichier téléchargé, puis touche « Installer ». Pour une mise à jour, refais la même chose.</Hint>
        </Disclosure>
      </SettingsRow>
    </SettingsBlock>
  );
}
