// Notifications Android : envoi direct à Firebase Cloud Messaging (API HTTP v1), sans service Expo.
// Le compte de service Firebase (JSON complet) est lu dans le secret FCM_SERVICE_ACCOUNT. Un jeton d'accès OAuth
// est obtenu en signant un JWT RS256 avec crypto.subtle (aucune dépendance), puis gardé jusqu'à son expiration.
// Sans ce secret, le mobile est simplement ignoré. Le secret n'est jamais écrit dans les journaux.
import type { PushMessage } from '@ia-master/core';

import type { FcmSend, SendResult } from './push.ts';

const SCOPE = 'https://www.googleapis.com/auth/firebase.messaging';
const DEFAULT_TOKEN_URI = 'https://oauth2.googleapis.com/token';
const SEND_TIMEOUT_MS = 10_000;
/** On renouvelle le jeton d'accès un peu avant son expiration. */
const REFRESH_MARGIN_MS = 60_000;
/** Canal Android créé par l'app (apps/app/src/lib/push.ts) : même nom des deux côtés. */
export const ANDROID_CHANNEL_ID = 'iamaster';

export type ServiceAccount = { projectId: string; clientEmail: string; privateKey: string; tokenUri: string };

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function textToBase64Url(text: string): string {
  return toBase64Url(new TextEncoder().encode(text));
}

/** Lit le JSON du compte de service ; renvoie null (sans rien révéler de son contenu) s'il est absent ou incomplet. */
export function parseServiceAccount(raw: string | undefined | null): ServiceAccount | null {
  if (!raw || raw.trim() === '') return null;
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return null;
  }
  const o = (json ?? {}) as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === 'string' && v.trim() !== '' ? v : null);
  const projectId = str(o.project_id);
  const clientEmail = str(o.client_email);
  const privateKey = str(o.private_key);
  if (!projectId || !clientEmail || !privateKey || !privateKey.includes('BEGIN PRIVATE KEY')) return null;
  return { projectId, clientEmail, privateKey, tokenUri: str(o.token_uri) ?? DEFAULT_TOKEN_URI };
}

function pemToDer(pem: string): Uint8Array {
  const body = pem.replace(/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\s+/g, '');
  return Uint8Array.from(atob(body), (c) => c.charCodeAt(0));
}

/** JWT RS256 demandant un jeton d'accès Firebase Cloud Messaging (valable une heure). */
export async function signJwt(account: ServiceAccount, nowMs: number): Promise<string> {
  const iat = Math.floor(nowMs / 1000);
  const header = textToBase64Url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claims = textToBase64Url(
    JSON.stringify({ iss: account.clientEmail, scope: SCOPE, aud: account.tokenUri, iat, exp: iat + 3600 }),
  );
  const key = await crypto.subtle.importKey(
    'pkcs8',
    pemToDer(account.privateKey),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    key,
    new TextEncoder().encode(`${header}.${claims}`),
  );
  return `${header}.${claims}.${toBase64Url(new Uint8Array(signature))}`;
}

/** Le message FCM v1 : le système affiche la notification ; l'adresse à ouvrir au toucher voyage dans « data ». */
export function buildFcmMessage(token: string, message: PushMessage): { message: Record<string, unknown> } {
  return {
    message: {
      token,
      notification: { title: message.title, body: message.body },
      data: { type: message.type, url: message.url, tag: message.tag },
      android: {
        priority: 'HIGH',
        // Un même tag remplace la notification déjà affichée (comme « tag » du web push).
        notification: { channel_id: ANDROID_CHANNEL_ID, tag: message.tag },
      },
    },
  };
}

/**
 * Sens de la réponse de FCM : « gone » seulement quand le jeton n'existe plus (UNREGISTERED, NOT_FOUND) ;
 * un message mal formé (INVALID_ARGUMENT) ou un refus d'accès ne doit jamais effacer un appareil.
 */
export function classifyFcmResponse(status: number, bodyText: string): SendResult {
  if (status >= 200 && status < 300) return 'sent';
  let code = '';
  let errorStatus = '';
  try {
    const error = (JSON.parse(bodyText) as { error?: { status?: unknown; details?: unknown } }).error;
    errorStatus = typeof error?.status === 'string' ? error.status : '';
    if (Array.isArray(error?.details)) {
      for (const d of error.details as Array<{ errorCode?: unknown }>) {
        if (typeof d?.errorCode === 'string') code = d.errorCode;
      }
    }
  } catch {
    // Réponse qui n'est pas du JSON : on se fie au code HTTP seul.
  }
  if (code === 'UNREGISTERED' || errorStatus === 'NOT_FOUND') return 'gone';
  return 'failed';
}

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;
type CachedToken = { value: string; expiresAt: number };

/**
 * Prépare l'envoi vers FCM. Renvoie undefined si le compte de service est absent ou illisible (le mobile est alors
 * ignoré). Le jeton d'accès est gardé en mémoire jusqu'à son expiration ; un refus (401) le fait renouveler.
 */
export function createFcmSender(
  rawServiceAccount: string | undefined | null,
  options: { fetch?: Fetch; now?: () => number } = {},
): FcmSend | undefined {
  const account = parseServiceAccount(rawServiceAccount);
  if (!account) {
    if (rawServiceAccount && rawServiceAccount.trim() !== '') {
      console.error('push : FCM_SERVICE_ACCOUNT est illisible (JSON de compte de service attendu) : mobile ignoré.');
    }
    return undefined;
  }
  const doFetch: Fetch = options.fetch ?? ((input, init) => fetch(input, init));
  const now = options.now ?? Date.now;
  let cached: CachedToken | null = null;
  let pending: Promise<string> | null = null;

  async function timed(url: string, init: RequestInit): Promise<Response> {
    return await doFetch(url, { ...init, signal: AbortSignal.timeout(SEND_TIMEOUT_MS) });
  }

  async function fetchAccessToken(): Promise<string> {
    const jwt = await signJwt(account!, now());
    const body = new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: jwt });
    const response = await timed(account!.tokenUri, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new Error(`jeton d'accès refusé (${response.status})`);
    }
    const json = (await response.json()) as { access_token?: unknown; expires_in?: unknown };
    if (typeof json.access_token !== 'string') throw new Error("jeton d'accès absent de la réponse");
    const seconds = typeof json.expires_in === 'number' && json.expires_in > 0 ? json.expires_in : 3600;
    cached = { value: json.access_token, expiresAt: now() + seconds * 1000 };
    return cached.value;
  }

  function accessToken(): Promise<string> {
    if (cached && now() < cached.expiresAt - REFRESH_MARGIN_MS) return Promise.resolve(cached.value);
    // Plusieurs envois en même temps n'attendent qu'un seul jeton.
    pending ??= fetchAccessToken().finally(() => {
      pending = null;
    });
    return pending;
  }

  const url = `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(account.projectId)}/messages:send`;

  async function post(token: string, message: PushMessage, retry: boolean): Promise<SendResult> {
    const response = await timed(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${await accessToken()}` },
      body: JSON.stringify(buildFcmMessage(token, message)),
    });
    const text = await response.text().catch(() => '');
    if (response.status === 401 && retry) {
      cached = null;
      return post(token, message, false);
    }
    const result = classifyFcmResponse(response.status, text);
    if (result === 'failed') console.error(`push : FCM a refusé un message (${response.status})`);
    return result;
  }

  return async (token, message) => {
    try {
      return await post(token, message, true);
    } catch (e) {
      console.error('push : envoi FCM impossible', e instanceof Error ? e.message : e);
      return 'failed';
    }
  };
}
