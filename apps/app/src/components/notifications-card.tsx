import { NOTIFICATION_INFO, NOTIFICATION_TYPES, type NotificationPrefs, type NotificationType } from '@ia-master/core';
import { useRouter, type Href } from 'expo-router';
import { useState } from 'react';
import { ActivityIndicator, Platform, Pressable, StyleSheet, Switch, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Button } from '@/components/ui/button';
import { Touchable } from '@/components/ui/touchable';
import { Accent, Radius, Spacing, Tap } from '@/constants/theme';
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
  return desktopVersion() !== null ? <DesktopNotifications /> : <WebNotifications />;
}

/** Application PC : notifications Windows tant que l'app est ouverte (même réduite), mêmes interrupteurs par type. */
function DesktopNotifications() {
  const router = useRouter();
  const prefs = useAsync(listPrefs, 'notification-prefs');
  const [changed, setChanged] = useState<Partial<NotificationPrefs>>({});
  const [deviceOn, setDeviceOn] = useState(desktopNotificationsEnabled);
  const [info, setInfo] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const values: NotificationPrefs | null = prefs.data && { ...prefs.data, ...changed };

  function switchDevice(enabled: boolean) {
    setDeviceOn(enabled);
    setDesktopNotificationsEnabled(enabled);
  }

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
    <ThemedView type="backgroundElement" style={styles.card}>
      <ThemedText type="smallBold">Notifications</ThemedText>
      <ThemedText type="small" themeColor="textSecondary">
        IA Master te prévient avec une notification Windows quand l’application est ouverte ou réduite dans la barre des
        tâches, et que sa fenêtre n’est pas au premier plan. Fermée, elle ne peut rien envoyer : utilise le site dans
        ton navigateur pour être prévenu même quand elle est fermée.
      </ThemedText>

      <View style={styles.switchRow}>
        <Pressable accessible={false} focusable={false} onPress={() => switchDevice(!deviceOn)} style={styles.grow}>
          <ThemedText type="smallBold">Notifications sur ce PC</ThemedText>
          <ThemedText type="small" themeColor="textSecondary">
            Propre à cet ordinateur : les autres appareils ne changent pas.
          </ThemedText>
        </Pressable>
        <Switch
          aria-label="Notifications sur ce PC"
          value={deviceOn}
          onValueChange={switchDevice}
          trackColor={{ true: Accent.primary }}
        />
      </View>

      {values &&
        NOTIFICATION_TYPES.filter((type) => DESKTOP_TYPES.includes(type)).map((type) => (
          <View key={type} style={styles.switchRow}>
            <Pressable accessible={false} focusable={false} onPress={() => toggle(type, !values[type])} style={styles.grow}>
              <ThemedText type="smallBold">{NOTIFICATION_INFO[type].label}</ThemedText>
              <ThemedText type="small" themeColor="textSecondary">
                {NOTIFICATION_INFO[type].hint}
              </ThemedText>
            </Pressable>
            <Switch
              aria-label={NOTIFICATION_INFO[type].label}
              value={values[type]}
              onValueChange={(enabled) => toggle(type, enabled)}
              trackColor={{ true: Accent.primary }}
            />
          </View>
        ))}
      {prefs.error && <ThemedText style={styles.danger}>{prefs.error}</ThemedText>}
      <ThemedText type="small" themeColor="textSecondary">
        Les alertes de panne, de limite et de remise à zéro ne s’affichent pas sur le PC (elles viennent du serveur).
      </ThemedText>

      <View style={styles.row}>
        <Button variant="secondary" label="Notification de test" onPress={test} />
      </View>

      {info && <ThemedText type="small">{info}</ThemedText>}
      {error && <ThemedText style={styles.danger}>{error}</ThemedText>}
    </ThemedView>
  );
}

/** Types détectés côté PC (down, limit et reset sont calculés par le serveur). */
const DESKTOP_TYPES: readonly NotificationType[] = ['reply', 'review', 'report', 'merged', 'failed'];

function NativeNotifications() {
  if (Platform.OS === 'android') return <AndroidNotifications />;
  return (
    <ThemedView type="backgroundElement" style={styles.card}>
      <ThemedText type="smallBold">Notifications</ThemedText>
      <ThemedText type="small" themeColor="textSecondary">
        Les notifications ne sont pas encore disponibles sur cet appareil. En attendant, garde IA Master ouverte ou
        utilise le site.
      </ThemedText>
    </ThemedView>
  );
}

/** Application Android : notifications Firebase, mêmes types et mêmes réglages que sur le web. */
function AndroidNotifications() {
  const device = useAsync(deviceState, 'push-device');
  const prefs = useAsync(listPrefs, 'notification-prefs');
  const [changed, setChanged] = useState<Partial<NotificationPrefs>>({});
  const [busy, setBusy] = useState<'enable' | 'disable' | 'test' | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const state = device.data;
  const values: NotificationPrefs | null = prefs.data && { ...prefs.data, ...changed };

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

  async function toggle(type: NotificationType, enabled: boolean) {
    setError(null);
    setChanged((c) => ({ ...c, [type]: enabled }));
    try {
      await setPref(type, enabled);
      await prefs.reload();
    } catch (e) {
      setChanged((c) => ({ ...c, [type]: !enabled }));
      setError(errorMessage(e));
    }
  }

  return (
    <ThemedView type="backgroundElement" style={styles.card}>
      <ThemedText type="smallBold">Notifications</ThemedText>
      <ThemedText type="small" themeColor="textSecondary">
        IA Master te prévient sur ce téléphone, même quand l’app est fermée. Choisis ce qui compte pour toi.
      </ThemedText>

      {!state && !device.error && (
        <ThemedText type="small" themeColor="textSecondary">
          Vérification de ce téléphone…
        </ThemedText>
      )}

      {state?.kind === 'android-no-firebase' && (
        <ThemedText type="small">
          Cette version de l’application a été fabriquée sans Firebase : les notifications ne peuvent pas marcher. Il
          faut ajouter le secret GOOGLE_SERVICES_JSON sur GitHub, puis refabriquer et réinstaller l’application.
        </ThemedText>
      )}

      {state?.kind === 'blocked' && (
        <ThemedText type="small">
          Les notifications sont bloquées pour IA Master. Autorise-les dans les réglages d’Android (Applications, IA
          Master, Notifications), puis reviens ici.
        </ThemedText>
      )}

      {state?.kind === 'off' && (
        <View style={styles.row}>
          <Button
            label="Activer sur ce téléphone"
            loading={busy === 'enable'}
            onPress={() =>
              run('enable', async () => {
                await enablePush();
                await prefs.reload();
                return 'Notifications activées sur ce téléphone.';
              })
            }
          />
        </View>
      )}

      {state?.kind === 'android-on' && (
        <>
          <View style={styles.row}>
            <View style={styles.dot} />
            <ThemedText type="smallBold">Activées sur ce téléphone</ThemedText>
          </View>

          {values &&
            NOTIFICATION_TYPES.map((type) => (
              <View key={type} style={styles.switchRow}>
                <Pressable accessible={false} focusable={false} onPress={() => toggle(type, !values[type])} style={styles.grow}>
                  <ThemedText type="smallBold">{NOTIFICATION_INFO[type].label}</ThemedText>
                  <ThemedText type="small" themeColor="textSecondary">
                    {NOTIFICATION_INFO[type].hint}
                  </ThemedText>
                </Pressable>
                <Switch
                  aria-label={NOTIFICATION_INFO[type].label}
                  value={values[type]}
                  onValueChange={(enabled) => toggle(type, enabled)}
                  trackColor={{ true: Accent.primary }}
                />
              </View>
            ))}
          {prefs.error && <ThemedText style={styles.danger}>{prefs.error}</ThemedText>}

          <View style={styles.row}>
            <Button
              variant="secondary"
              label="Envoyer une notification test"
              loading={busy === 'test'}
              onPress={() =>
                run('test', async () => {
                  await sendAndroidTestNotification(state.token);
                  return 'Notification envoyée : elle arrive dans quelques secondes.';
                })
              }
            />
            <Touchable
              role="button"
              aria-label="Désactiver les notifications sur ce téléphone"
              aria-busy={busy === 'disable' || undefined}
              style={Tap}
              disabled={busy !== null}
              onPress={() => run('disable', async () => void (await disablePush()))}>
              <ThemedText type="small" style={styles.danger}>
                Désactiver sur ce téléphone
              </ThemedText>
            </Touchable>
            {busy === 'disable' && <ActivityIndicator color={Accent.danger} />}
          </View>
        </>
      )}

      {info && <ThemedText type="small">{info}</ThemedText>}
      {(error ?? device.error) && <ThemedText style={styles.danger}>{error ?? device.error}</ThemedText>}
    </ThemedView>
  );
}

function WebNotifications() {
  const device = useAsync(deviceState, 'push-device');
  const prefs = useAsync(listPrefs, 'notification-prefs');
  // Interrupteurs touchés pendant cette visite : ils s'affichent tout de suite, sans attendre la base.
  const [changed, setChanged] = useState<Partial<NotificationPrefs>>({});
  const [busy, setBusy] = useState<'enable' | 'disable' | 'test' | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const state = device.data;
  const values: NotificationPrefs | null = prefs.data && { ...prefs.data, ...changed };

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

  async function toggle(type: NotificationType, enabled: boolean) {
    setError(null);
    setChanged((c) => ({ ...c, [type]: enabled }));
    try {
      await setPref(type, enabled);
      await prefs.reload();
    } catch (e) {
      setChanged((c) => ({ ...c, [type]: !enabled }));
      setError(errorMessage(e));
    }
  }

  return (
    <ThemedView type="backgroundElement" style={styles.card}>
      <ThemedText type="smallBold">Notifications</ThemedText>
      <ThemedText type="small" themeColor="textSecondary">
        IA Master te prévient sur cet appareil, même quand l’app est fermée : c’est gratuit et sans compte en plus.
        Choisis ce qui compte pour toi.
      </ThemedText>

      {!state && !device.error && (
        <ThemedText type="small" themeColor="textSecondary">
          Vérification de cet appareil…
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
          Les notifications sont bloquées pour ce site. Autorise-les dans les réglages de ton navigateur (le cadenas à
          côté de l’adresse), puis recharge la page.
        </ThemedText>
      )}

      {state?.kind === 'off' && (
        <View style={styles.row}>
          <Button
            label="Activer sur cet appareil"
            loading={busy === 'enable'}
            onPress={() =>
              run('enable', async () => {
                await enablePush();
                await prefs.reload();
                return 'Notifications activées sur cet appareil.';
              })
            }
          />
        </View>
      )}

      {state?.kind === 'on' && (
        <>
          <View style={styles.row}>
            <View style={styles.dot} />
            <ThemedText type="smallBold">Activées sur cet appareil</ThemedText>
          </View>

          {values &&
            NOTIFICATION_TYPES.map((type) => (
              <View key={type} style={styles.switchRow}>
                {/* L'interrupteur est petit : toucher son texte le bascule aussi. */}
                <Pressable accessible={false} focusable={false} onPress={() => toggle(type, !values[type])} style={styles.grow}>
                  <ThemedText type="smallBold">{NOTIFICATION_INFO[type].label}</ThemedText>
                  <ThemedText type="small" themeColor="textSecondary">
                    {NOTIFICATION_INFO[type].hint}
                  </ThemedText>
                </Pressable>
                <Switch
                  aria-label={NOTIFICATION_INFO[type].label}
                  value={values[type]}
                  onValueChange={(enabled) => toggle(type, enabled)}
                  trackColor={{ true: Accent.primary }}
                />
              </View>
            ))}
          {prefs.error && <ThemedText style={styles.danger}>{prefs.error}</ThemedText>}

          <View style={styles.row}>
            <Button
              variant="secondary"
              label="Envoyer une notification test"
              loading={busy === 'test'}
              onPress={() =>
                run('test', async () => {
                  await sendTestNotification(state.endpoint);
                  return 'Notification envoyée : elle arrive dans quelques secondes.';
                })
              }
            />
            <Touchable
              role="button"
              aria-label="Désactiver les notifications sur cet appareil"
              aria-busy={busy === 'disable' || undefined}
              style={Tap}
              disabled={busy !== null}
              onPress={() => run('disable', async () => void (await disablePush()))}>
              <ThemedText type="small" style={styles.danger}>
                Désactiver sur cet appareil
              </ThemedText>
            </Touchable>
            {busy === 'disable' && <ActivityIndicator color={Accent.danger} />}
          </View>
        </>
      )}

      {info && <ThemedText type="small">{info}</ThemedText>}
      {(error ?? device.error) && <ThemedText style={styles.danger}>{error ?? device.error}</ThemedText>}
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  card: { padding: Spacing.three, borderRadius: Radius.large, gap: Spacing.two },
  steps: { gap: Spacing.one },
  row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: Spacing.three },
  switchRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.three, minHeight: 44 },
  grow: { flex: 1 },
  dot: { width: 10, height: 10, borderRadius: 5, backgroundColor: Accent.success },
  danger: { color: Accent.danger },
});
