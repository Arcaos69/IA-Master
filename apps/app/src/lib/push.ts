// Notifications push : abonnement de l'appareil et réglages.
// - Navigateur (PWA) : web push.
// - App Android : jeton Firebase (FCM) de l'appareil, lu avec getDevicePushTokenAsync (jamais le service d'Expo).
import {
  applicationServerKeyBytes,
  type NotificationPrefs,
  type NotificationType,
  pushSupport,
  resolvePrefs,
} from '@ia-master/core';
import Constants from 'expo-constants';
import { Platform } from 'react-native';

import { desktopVersion } from '@/lib/bureau';
import { supabase } from '@/lib/supabase';

function client() {
  if (!supabase) throw new Error('Supabase n’est pas configuré');
  return supabase;
}

/** Nom du canal Android : le même que celui que la fonction « push » met dans chaque message. */
const ANDROID_CHANNEL_ID = 'iamaster';

/** Vrai si Firebase (google-services.json) a été mis dans cet APK par le workflow. */
function firebaseInApk(): boolean {
  return Constants.expoConfig?.extra?.pushConfigured === true;
}

/**
 * Adresse à ouvrir quand on touche une notification : un chemin de l'app (« /… »), jamais une adresse extérieure.
 * Même règle que public/sw.js : sinon l'accueil.
 */
export function safeAppPath(path: unknown): string {
  return typeof path === 'string' && path.startsWith('/') && !path.startsWith('//') ? path : '/';
}

/** Où en est cet appareil. */
export type DeviceState =
  /** App mobile native autre qu'Android : pas de notifications. */
  | { kind: 'native' }
  /** App Android sans Firebase dans l'APK : les notifications ne peuvent pas marcher. */
  | { kind: 'android-no-firebase' }
  /** App Android avec les notifications actives : le jeton de l'appareil est enregistré. */
  | { kind: 'android-on'; token: string }
  /** Application PC : le web push n'y fonctionne pas, pas encore de notifications. */
  | { kind: 'desktop' }
  /** Navigateur trop ancien ou sans notifications. */
  | { kind: 'unsupported' }
  /** iPhone ou iPad : il faut d'abord ajouter l'app à l'écran d'accueil. */
  | { kind: 'ios-install' }
  /** L'utilisateur a refusé les notifications pour ce site. */
  | { kind: 'blocked' }
  /** Possible, mais pas encore activé. */
  | { kind: 'off' }
  /** Activé : l'appareil est abonné. */
  | { kind: 'on'; endpoint: string };

const SERVICE_WORKER_URL = '/sw.js';

function support() {
  const nav = navigator as Navigator & { standalone?: boolean };
  return pushSupport({
    userAgent: nav.userAgent,
    platform: nav.platform,
    maxTouchPoints: nav.maxTouchPoints,
    standalone: window.matchMedia?.('(display-mode: standalone)').matches === true || nav.standalone === true,
    hasServiceWorker: 'serviceWorker' in navigator,
    hasPushManager: 'PushManager' in window,
    hasNotification: 'Notification' in window,
  });
}

async function currentSubscription(): Promise<PushSubscription | null> {
  const registration = await navigator.serviceWorker.getRegistration('/');
  return (await registration?.pushManager.getSubscription()) ?? null;
}

/** Enregistre l'abonnement du navigateur dans la base (l'appareil est alors rattaché au compte connecté). */
async function saveSubscription(subscription: PushSubscription): Promise<void> {
  const json = subscription.toJSON();
  const p256dh = json.keys?.p256dh;
  const auth = json.keys?.auth;
  if (!json.endpoint || !p256dh || !auth) throw new Error('Le navigateur a donné un abonnement incomplet. Réessaie.');
  const { error } = await client().rpc('register_push_subscription', {
    p_endpoint: json.endpoint,
    p_p256dh: p256dh,
    p_auth: auth,
    p_user_agent: navigator.userAgent.slice(0, 300),
  });
  if (error) throw error;
}

export async function deviceState(): Promise<DeviceState> {
  if (Platform.OS === 'android') return androidState();
  if (Platform.OS !== 'web' || typeof window === 'undefined') return { kind: 'native' };
  if (desktopVersion() !== null) return { kind: 'desktop' };
  const level = support();
  if (level === 'ios-install') return { kind: 'ios-install' };
  if (level === 'unsupported') return { kind: 'unsupported' };
  if (Notification.permission === 'denied') return { kind: 'blocked' };
  if (Notification.permission !== 'granted') return { kind: 'off' };

  const subscription = await currentSubscription();
  if (!subscription) return { kind: 'off' };
  // Abonnement absent de la base (autre compte connecté sur ce navigateur, base vidée) : on le rattache de nouveau.
  try {
    const { data } = await client()
      .from('push_subscriptions')
      .select('id')
      .eq('endpoint', subscription.endpoint)
      .limit(1);
    if (data && data.length === 0) await saveSubscription(subscription);
  } catch {
    // Ce contrôle n'est qu'un plus : l'état affiché reste celui du navigateur.
  }
  return { kind: 'on', endpoint: subscription.endpoint };
}

function sameBytes(a: ArrayBuffer | null, b: Uint8Array): boolean {
  if (!a || a.byteLength !== b.length) return false;
  const x = new Uint8Array(a);
  return x.every((v, i) => v === b[i]);
}

/** Message lisible tiré d'une erreur de fonction Edge (le détail est dans le corps de la réponse). */
async function functionError(error: unknown): Promise<Error> {
  const detail = await (error as { context?: Response }).context?.json?.().catch(() => null);
  return new Error(detail?.error ?? (error as Error).message);
}

async function publicKey(): Promise<string> {
  const { data, error } = await client().functions.invoke<{ publicKey?: string }>('push', { body: { action: 'key' } });
  if (error) throw await functionError(error);
  if (!data?.publicKey) throw new Error('Le serveur n’a pas donné sa clé de notification. Réessaie dans un instant.');
  return data.publicKey;
}

/**
 * Active les notifications sur cet appareil : permission, service worker, abonnement, enregistrement.
 * À appeler directement depuis un clic (le navigateur n'affiche la demande de permission qu'à cette condition).
 */
export async function enablePush(): Promise<void> {
  if (Platform.OS === 'android') return enableAndroid();
  const permission = await Notification.requestPermission();
  if (permission === 'denied') {
    throw new Error('Les notifications sont bloquées pour ce site. Autorise-les dans les réglages du navigateur.');
  }
  if (permission !== 'granted') {
    throw new Error('Tu n’as pas autorisé les notifications. Touche le bouton pour réessayer.');
  }

  const registration = await navigator.serviceWorker.register(SERVICE_WORKER_URL, { scope: '/' });
  await navigator.serviceWorker.ready;

  const key = applicationServerKeyBytes(await publicKey());
  let subscription = await registration.pushManager.getSubscription();
  // Abonnement fait avec une autre clé de serveur : il ne servirait plus à rien.
  if (subscription && !sameBytes(subscription.options.applicationServerKey, key)) {
    await subscription.unsubscribe();
    subscription = null;
  }
  subscription ??= await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  await saveSubscription(subscription);
}

/** Coupe les notifications sur cet appareil (les autres appareils et les réglages ne changent pas). */
export async function disablePush(): Promise<void> {
  if (Platform.OS === 'android') return disableAndroid();
  const subscription = await currentSubscription();
  if (!subscription) return;
  const { error } = await client().from('push_subscriptions').delete().eq('endpoint', subscription.endpoint);
  if (error) throw error;
  await subscription.unsubscribe();
}

/** Envoie une notification de test à cet appareil ; échoue avec un message clair si elle n'arrive pas. */
export async function sendTestNotification(endpoint: string): Promise<void> {
  const { data, error } = await client().functions.invoke<{ sent: number; removed: number }>('push', {
    body: { action: 'test', endpoint },
  });
  if (error) throw await functionError(error);
  if (!data || data.sent < 1) {
    throw new Error(
      data?.removed
        ? 'Cet appareil n’était plus abonné. Désactive puis réactive les notifications.'
        : 'Le navigateur n’a pas accepté la notification. Réessaie dans un instant.',
    );
  }
}

// --- App Android (Firebase Cloud Messaging) ---

/** Chargé seulement sur Android : le module n'a aucune raison d'être lu sur le web ou le PC. */
function notifications() {
  return import('expo-notifications');
}

/** Crée le canal « IA Master » (obligatoire sur Android 8+ pour que les notifications s'affichent). */
async function ensureChannel(): Promise<void> {
  const Notifications = await notifications();
  await Notifications.setNotificationChannelAsync(ANDROID_CHANNEL_ID, {
    name: 'IA Master',
    importance: Notifications.AndroidImportance.HIGH,
  });
}

/**
 * Prépare les notifications de l'app Android : affichage quand l'app est ouverte, canal, et ouverture de l'écran
 * concerné quand on touche une notification. Renvoie une fonction qui arrête l'écoute.
 */
export async function startNotificationOpening(open: (path: string) => void): Promise<() => void> {
  if (Platform.OS !== 'android') return () => {};
  const Notifications = await notifications();
  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowBanner: true,
      shouldShowList: true,
      shouldPlaySound: false,
      shouldSetBadge: false,
    }),
  });
  await ensureChannel().catch(() => {});

  const openFrom = (response: { notification: { request: { content: { data?: unknown } } } } | null) => {
    if (!response) return;
    const data = response.notification.request.content.data as { url?: unknown } | undefined;
    open(safeAppPath(data?.url));
    Notifications.clearLastNotificationResponse();
  };
  // L'app était fermée : c'est la notification touchée qui l'a lancée.
  openFrom(Notifications.getLastNotificationResponse());
  const subscription = Notifications.addNotificationResponseReceivedListener(openFrom);
  return () => subscription.remove();
}

async function currentToken(): Promise<string> {
  const Notifications = await notifications();
  const { data } = await Notifications.getDevicePushTokenAsync();
  if (typeof data !== 'string' || data.length < 20) throw new Error('Android n’a pas donné de jeton de notification. Réessaie.');
  return data;
}

async function androidState(): Promise<DeviceState> {
  if (!firebaseInApk()) return { kind: 'android-no-firebase' };
  const Notifications = await notifications();
  const permission = await Notifications.getPermissionsAsync();
  if (!permission.granted) return permission.canAskAgain ? { kind: 'off' } : { kind: 'blocked' };

  const token = await currentToken();
  const { data, error } = await client().from('fcm_tokens').select('id').eq('token', token).limit(1);
  if (error) throw error;
  return data && data.length > 0 ? { kind: 'android-on', token } : { kind: 'off' };
}

async function enableAndroid(): Promise<void> {
  if (!firebaseInApk()) {
    throw new Error('Cette version de l’application ne contient pas Firebase : les notifications ne peuvent pas marcher.');
  }
  const Notifications = await notifications();
  await ensureChannel();
  const permission = await Notifications.requestPermissionsAsync();
  if (!permission.granted) {
    throw new Error(
      permission.canAskAgain
        ? 'Tu n’as pas autorisé les notifications. Touche le bouton pour réessayer.'
        : 'Les notifications sont bloquées pour IA Master. Autorise-les dans les réglages d’Android (Applications, IA Master, Notifications).',
    );
  }
  const token = await currentToken();
  const { error } = await client().rpc('register_fcm_token', {
    p_token: token,
    p_device: `${Platform.OS} ${Platform.Version}`.slice(0, 100),
  });
  if (error) throw error;
}

async function disableAndroid(): Promise<void> {
  const { error } = await client().from('fcm_tokens').delete().eq('token', await currentToken());
  if (error) throw error;
}

/** Envoie une notification de test à ce téléphone seulement. */
export async function sendAndroidTestNotification(token: string): Promise<void> {
  const { data, error } = await client().functions.invoke<{ sent: number; removed: number }>('push', {
    body: { action: 'test', token },
  });
  if (error) throw await functionError(error);
  if (!data || data.sent < 1) {
    throw new Error(
      data?.removed
        ? 'Ce téléphone n’était plus enregistré. Désactive puis réactive les notifications.'
        : 'Firebase n’a pas accepté la notification. Réessaie dans un instant.',
    );
  }
}

export async function listPrefs(): Promise<NotificationPrefs> {
  const { data, error } = await client().from('notification_prefs').select('type, enabled');
  if (error) throw error;
  return resolvePrefs(data);
}

export async function setPref(type: NotificationType, enabled: boolean): Promise<void> {
  const { error } = await client()
    .from('notification_prefs')
    .upsert({ type, enabled }, { onConflict: 'owner_id,type' });
  if (error) throw error;
}
