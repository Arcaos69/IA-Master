import { NOTIFICATION_INFO, NOTIFICATION_TYPES, type NotificationPrefs, type NotificationType } from '@ia-master/core';
import { useRouter, type Href } from 'expo-router';
import { useState } from 'react';
import { ActivityIndicator, Platform, Pressable, StyleSheet, Switch, View } from 'react-native';

import { Disclosure, Hint, SaveStatus, SettingsBlock } from '@/components/settings-ui';
import { ThemedText } from '@/components/themed-text';
import { Button } from '@/components/ui/button';
import { Touchable } from '@/components/ui/touchable';
import { Accent, Spacing, Tap } from '@/constants/theme';
import { useAsync } from '@/hooks/use-async';
import { desktopVersion } from '@/lib/bureau';
import {
  desktopNotificationsEnabled,
  setDesktopNotificationsEnabled,
  showDesktopTestNotification,
} from '@/lib/desktop-notifications';
import { errorMessage } from '@/lib/errors';
import {
  deviceState,
  disablePush,
  enablePush,
  listPrefs,
  sendAndroidTestNotification,
  sendTestNotification,
  setPref,
} from '@/lib/push';

/** « Notifications » : prévient Antoine sur cet appareil (réponse d'IA, rapport de chantier, PR fusionnée, question du Master, panne, limite). */
export function NotificationsCard() {
  if (Platform.OS !== 'web') return <NativeNotifications />;
  return desktopVersion() !== null ? <DesktopNotifications /> : <PushNotifications phone={false} />;
}

/** Réglages par type, communs à toutes les versions : l'interrupteur bouge tout de suite, et revient si l'enregistrement échoue. */
function useNotificationPrefs(setError: (error: string | null) => void) {
  const prefs = useAsync(listPrefs, 'notification-prefs');
  // Interrupteurs touchés pendant cette visite : ils s'affichent tout de suite, sans attendre la base.
  const [changed, setChanged] = useState<Partial<NotificationPrefs>>({});
  const values: NotificationPrefs | null = prefs.data && { ...prefs.data, ...changed };

  async function toggle(type: NotificationType, enabled: boolean) {
    setError(null);
    setChanged((c) => ({ ...c, [type]: enabled }));
    try {
      await setPref(type, enabled);
      // Met aussi à jour les réglages gardés en mémoire : à la prochaine visite, pas d'ancien état.
      await prefs.reload();
    } catch (e) {
      setChanged((c) => ({ ...c, [type]: !enabled }));
      setError(errorMessage(e));
    }
  }

  return { values, toggle, error: prefs.error, reload: prefs.reload };
}

function SwitchRow({ label, value, onChange }: { label: string; value: boolean; onChange: (value: boolean) => void }) {
  return (
    <View style={styles.switchRow}>
      {/* L'interrupteur est petit : toucher son texte le bascule aussi. */}
      <Pressable accessible={false} focusable={false} onPress={() => onChange(!value)} style={styles.label}>
        <ThemedText type="small">{label}</ThemedText>
      </Pressable>
      <Switch aria-label={label} value={value} onValueChange={onChange} trackColor={{ true: Accent.primary }} />
    </View>
  );
}

/** Un interrupteur par type d'alerte ; le détail de chacun est sous « En savoir plus ». */
function TypeSwitches({ types, prefs }: { types: readonly NotificationType[]; prefs: ReturnType<typeof useNotificationPrefs> }) {
  const { values, toggle, error } = prefs;
  return (
    <>
      {values && (
        <>
          <View>
            {types.map((type) => (
              <SwitchRow
                key={type}
                label={NOTIFICATION_INFO[type].label}
                value={values[type]}
                onChange={(enabled) => toggle(type, enabled)}
              />
            ))}
          </View>
          <Disclosure about="les types d’alerte">
            {types.map((type) => (
              <Hint key={type}>
                {NOTIFICATION_INFO[type].label} : {NOTIFICATION_INFO[type].hint}
              </Hint>
            ))}
          </Disclosure>
        </>
      )}
      <SaveStatus error={error} />
    </>
  );
}

/** Application PC : notifications Windows tant que l'app est ouverte (même réduite), mêmes interrupteurs par type. */
function DesktopNotifications() {
  const router = useRouter();
  const [deviceOn, setDeviceOn] = useState(desktopNotificationsEnabled);
  const [info, setInfo] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const prefs = useNotificationPrefs(setError);

  function switchDevice(enabled: boolean) {
    setDeviceOn(enabled);
    setDesktopNotificationsEnabled(enabled);
  }

  function test() {
    setError(null);
    setInfo(null);
    try {
      showDesktopTestNotification((path) => router.push(path as Href));
      setInfo('Notification envoyée : regarde en bas à droite de l’écran.');
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  return (
    <SettingsBlock
      title="Notifications"
      intro="IA Master te prévient sous Windows quand l’application est ouverte ou réduite et pas au premier plan ; fermée, elle n’envoie rien.">
      <SwitchRow label="Notifications sur ce PC" value={deviceOn} onChange={switchDevice} />
      <View style={styles.row}>
        <Button variant="secondary" label="Notification de test" onPress={test} />
      </View>
      <SaveStatus done={info} error={error} />
      <TypeSwitches types={DESKTOP_TYPES} prefs={prefs} />
      <Hint>Les alertes de panne, de limite et de remise à zéro ne s’affichent pas sur le PC.</Hint>
      <Disclosure about="les notifications sur PC">
        <Hint>
          « Notifications sur ce PC » est propre à cet ordinateur : les autres appareils ne changent pas. Les alertes de
          panne, de limite et de remise à zéro viennent du serveur. Pour être prévenu même application fermée, utilise le
          site dans ton navigateur.
        </Hint>
      </Disclosure>
    </SettingsBlock>
  );
}

/** Types détectés côté PC (down, limit et reset sont calculés par le serveur). */
const DESKTOP_TYPES: readonly NotificationType[] = ['reply', 'review', 'report', 'merged', 'failed'];

function NativeNotifications() {
  if (Platform.OS === 'android') return <PushNotifications phone />;
  return (
    <SettingsBlock
      title="Notifications"
      intro="Les notifications ne sont pas encore disponibles sur cet appareil. En attendant, garde IA Master ouverte ou utilise le site."
    />
  );
}

/** Web et application Android (Firebase) : mêmes types et mêmes réglages ; `phone` choisit les mots d'Android. */
function PushNotifications({ phone }: { phone: boolean }) {
  const device = useAsync(deviceState, 'push-device');
  const [busy, setBusy] = useState<'enable' | 'disable' | 'test' | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const prefs = useNotificationPrefs(setError);
  const state = device.data;
  const here = phone ? 'ce téléphone' : 'cet appareil';
  const on = state?.kind === 'android-on' || state?.kind === 'on';

  async function run(kind: 'enable' | 'disable' | 'test', action: () => Promise<string | void>) {
    setError(null);
    setInfo(null);
    setBusy(kind);
    try {
      const done = await action();
      if (done) setInfo(done);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(null);
      await device.reload();
    }
  }

  return (
    <SettingsBlock
      title="Notifications"
      intro={
        phone
          ? 'IA Master te prévient sur ce téléphone, même quand l’app est fermée.'
          : 'IA Master te prévient sur cet appareil, même quand l’app est fermée : c’est gratuit et sans compte en plus.'
      }>
      {!state && !device.error && <Hint>Vérification de {here}…</Hint>}

      {state?.kind === 'android-no-firebase' && (
        <ThemedText type="small">
          Cette version de l’application a été fabriquée sans Firebase : les notifications ne peuvent pas marcher. Il
          faut ajouter le secret GOOGLE_SERVICES_JSON sur GitHub, puis refabriquer et réinstaller l’application.
        </ThemedText>
      )}

      {state?.kind === 'unsupported' && (
        <ThemedText type="small">
          Ce navigateur ne sait pas recevoir de notifications. Essaie avec une version récente de Chrome, Edge, Firefox
          ou Safari.
        </ThemedText>
      )}

      {state?.kind === 'ios-install' && (
        <View style={styles.steps}>
          <ThemedText type="small">
            Sur iPhone et iPad, les notifications ne marchent que si IA Master est ajoutée à l’écran d’accueil
            (iOS 16.4 ou plus récent) :
          </ThemedText>
          <ThemedText type="small">1. Dans Safari, touche le bouton Partager (le carré avec une flèche).</ThemedText>
          <ThemedText type="small">2. Choisis « Sur l’écran d’accueil », puis « Ajouter ».</ThemedText>
          <ThemedText type="small">
            3. Ouvre IA Master depuis sa nouvelle icône, puis reviens dans Réglages pour activer les notifications.
          </ThemedText>
        </View>
      )}

      {state?.kind === 'blocked' && (
        <ThemedText type="small">
          {phone
            ? 'Les notifications sont bloquées pour IA Master. Autorise-les dans les réglages d’Android (Applications, IA Master, Notifications), puis reviens ici.'
            : 'Les notifications sont bloquées pour ce site. Autorise-les dans les réglages de ton navigateur (le cadenas à côté de l’adresse), puis recharge la page.'}
        </ThemedText>
      )}

      {state?.kind === 'off' && (
        <View style={styles.row}>
          <Button
            label={`Activer sur ${here}`}
            loading={busy === 'enable'}
            onPress={() =>
              run('enable', async () => {
                await enablePush();
                await prefs.reload();
                return `Notifications activées sur ${here}.`;
              })
            }
          />
        </View>
      )}

      {on && (
        <View style={styles.row}>
          <View style={styles.dot} />
          <ThemedText type="smallBold">Activées sur {here}</ThemedText>
          <Button
            variant="secondary"
            label="Envoyer une notification test"
            loading={busy === 'test'}
            onPress={() =>
              run('test', async () => {
                if (state.kind === 'android-on') await sendAndroidTestNotification(state.token);
                else await sendTestNotification(state.endpoint);
                return 'Notification envoyée : elle arrive dans quelques secondes.';
              })
            }
          />
          <Touchable
            role="button"
            aria-label={`Désactiver les notifications sur ${here}`}
            aria-busy={busy === 'disable' || undefined}
            style={Tap}
            disabled={busy !== null}
            onPress={() => run('disable', async () => void (await disablePush()))}>
            <ThemedText type="small" style={styles.danger}>
              Désactiver sur {here}
            </ThemedText>
          </Touchable>
          {busy === 'disable' && <ActivityIndicator color={Accent.danger} />}
        </View>
      )}

      <SaveStatus done={info} error={error ?? device.error} />
      {on && <TypeSwitches types={NOTIFICATION_TYPES} prefs={prefs} />}
    </SettingsBlock>
  );
}

const styles = StyleSheet.create({
  steps: { gap: Spacing.one },
  row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: Spacing.three },
  switchRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.three, minHeight: 44 },
  label: { flex: 1, minHeight: 44, justifyContent: 'center' },
  dot: { width: 10, height: 10, borderRadius: 5, backgroundColor: Accent.success },
  danger: { color: Accent.danger },
});
