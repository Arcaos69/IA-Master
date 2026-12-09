// Web Push (RFC 8030) : chiffrement aes128gcm (RFC 8188 et 8291) et identification VAPID (RFC 8292),
// avec la bibliothèque Deno @negrel/webpush (WebCrypto, aucune dépendance Node).
import {
  ApplicationServer,
  exportVapidKeys,
  generateVapidKeys,
  importVapidKeys,
  PushMessageError,
  Urgency,
} from '@negrel/webpush';

import type { PushTarget, SendResult, Sender, VapidKeys, WebPush } from './push.ts';

/** Une alerte vieille d'un jour n'a plus d'intérêt : le service de notification la jette passé ce délai. */
const TTL_SECONDS = 24 * 3600;
const SEND_TIMEOUT_MS = 10_000;

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(text: string): Uint8Array {
  const base64 = text.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(text.length / 4) * 4, '=');
  return Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
}

/** Clé publique VAPID au format de pushManager.subscribe() : point P-256 non compressé (0x04, x, y), base64 « URL ». */
export function applicationServerKey(keys: VapidKeys): string {
  const { x, y } = keys.publicKey;
  if (!x || !y) throw new Error('Clé VAPID publique invalide.');
  const raw = new Uint8Array(65);
  raw[0] = 4;
  raw.set(fromBase64Url(x), 1);
  raw.set(fromBase64Url(y), 33);
  return toBase64Url(raw);
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('Le service de notification ne répond pas.')), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function makeSender(keys: VapidKeys, contact: string): Sender {
  const vapidKeys = importVapidKeys(keys);
  return async (target: PushTarget, payload: string): Promise<SendResult> => {
    try {
      // Une clé de chiffrement neuve par message (RFC 8291, section 3.1).
      const server = await ApplicationServer.new({ contactInformation: contact, vapidKeys: await vapidKeys });
      const subscriber = server.subscribe({
        endpoint: target.endpoint,
        keys: { p256dh: target.p256dh, auth: target.auth_secret },
      });
      const push = subscriber.pushTextMessage(payload, { ttl: TTL_SECONDS, urgency: Urgency.High });
      await withTimeout(push, SEND_TIMEOUT_MS);
      return 'sent';
    } catch (e) {
      if (e instanceof PushMessageError) {
        const status = e.response.status;
        await e.response.body?.cancel().catch(() => {});
        // 404 et 410 : l'appareil s'est désabonné ou l'abonnement a expiré.
        if (status === 404 || status === 410) return 'gone';
        console.error(`push : refusé par ${new URL(target.endpoint).host} (${status})`);
        return 'failed';
      }
      console.error('push : envoi impossible', e instanceof Error ? e.message : e);
      return 'failed';
    }
  };
}

/** La vraie implémentation (les tests de la logique utilisent un faux, voir push.test.ts). */
export const webPush: WebPush = {
  async generateKeys() {
    return (await exportVapidKeys(await generateVapidKeys({ extractable: true }))) as VapidKeys;
  },
  publicKey: applicationServerKey,
  sender: makeSender,
};
