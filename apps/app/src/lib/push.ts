// Notifications push dans le navigateur (PWA) : abonnement de l'appareil et réglages.
// Web uniquement : l'app mobile native n'a pas encore ses notifications.
import {
  applicationServerKeyBytes,
  type NotificationPrefs,
  type NotificationType,
  pushSupport,
  resolvePrefs,
} from '@ia-master/core';
import { Platform } from 'react-native';

import { desktopVersion } from '@/lib/bureau';
import { supabase } from '@/lib/supabase';

function client() {
  if (!supabase) throw new Error('Supabase n’est pas configuré');
  return supabase;
}

/** Où en est cet appareil. */
export type DeviceState =
  /** App mobile native : pas encore de notifications. */
  | { kind: 'native' }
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
