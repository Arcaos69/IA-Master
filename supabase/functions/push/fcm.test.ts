// Notifications Android : message FCM, lecture des réponses, JWT du compte de service, cache du jeton d'accès.
// Lancer : cd supabase/functions/push && deno test --allow-env --allow-read .
import { assert, assertEquals } from 'jsr:@std/assert@1';

import { testMessage } from '@ia-master/core';

import {
  ANDROID_CHANNEL_ID,
  buildFcmMessage,
  classifyFcmResponse,
  createFcmSender,
  parseServiceAccount,
  signJwt,
} from './fcm.ts';

const NOW = Date.parse('2026-12-13T10:00:00Z');

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}

function fromBase64Url(text: string): Uint8Array<ArrayBuffer> {
  const base64 = text.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(text.length / 4) * 4, '=');
  return Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
}

/** Un faux compte de service avec une vraie clé RSA générée pour le test (jamais une vraie clé Firebase). */
async function makeAccount() {
  const pair = await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true,
    ['sign', 'verify'],
  );
  const der = new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey));
  const lines = toBase64(der).match(/.{1,64}/g)!.join('\n');
  // Marqueurs construits par morceaux : aucun bloc de clé complet n'existe dans le dépôt.
  const privateKey = `${'-----BEGIN ' + 'PRIVATE KEY-----'}\n${lines}\n${'-----END ' + 'PRIVATE KEY-----'}\n`;
  const json = JSON.stringify({
    type: 'service_account',
    project_id: 'demo-projet',
    client_email: 'push@demo-projet.iam.gserviceaccount.com',
    private_key: privateKey,
    token_uri: 'https://oauth2.googleapis.com/token',
  });
  return { json, publicKey: pair.publicKey };
}

Deno.test('compte de service : lu s’il est complet, ignoré sinon', async () => {
  const { json } = await makeAccount();
  const account = parseServiceAccount(json);
  assertEquals(account?.projectId, 'demo-projet');
  assertEquals(account?.clientEmail, 'push@demo-projet.iam.gserviceaccount.com');
  assertEquals(account?.tokenUri, 'https://oauth2.googleapis.com/token');
  assertEquals(parseServiceAccount(undefined), null);
  assertEquals(parseServiceAccount(''), null);
  assertEquals(parseServiceAccount('pas du json'), null);
  assertEquals(parseServiceAccount('{"project_id":"x"}'), null);
  assertEquals(parseServiceAccount(JSON.stringify({ project_id: 'x', client_email: 'a@b', private_key: 'abc' })), null);
});

Deno.test('JWT RS256 : en-tête, contenu et signature vérifiable', async () => {
  const { json, publicKey } = await makeAccount();
  const jwt = await signJwt(parseServiceAccount(json)!, NOW);
  const [header, claims, signature] = jwt.split('.');
  const decode = (part: string) => JSON.parse(new TextDecoder().decode(fromBase64Url(part)));
  assertEquals(decode(header), { alg: 'RS256', typ: 'JWT' });
  const payload = decode(claims);
  assertEquals(payload.iss, 'push@demo-projet.iam.gserviceaccount.com');
  assertEquals(payload.scope, 'https://www.googleapis.com/auth/firebase.messaging');
  assertEquals(payload.aud, 'https://oauth2.googleapis.com/token');
  assertEquals(payload.iat, NOW / 1000);
  assertEquals(payload.exp, NOW / 1000 + 3600);
  const ok = await crypto.subtle.verify(
    'RSASSA-PKCS1-v1_5',
    publicKey,
    fromBase64Url(signature),
    new TextEncoder().encode(`${header}.${claims}`),
  );
  assert(ok, 'la signature doit se vérifier avec la clé publique');
  // Une autre date donne une autre signature, jamais un JWT réutilisé.
  assert((await signJwt(parseServiceAccount(json)!, NOW + 1000)) !== jwt);
});

Deno.test('message FCM : jeton, texte, adresse à ouvrir dans data, canal Android', () => {
  const message = { type: 'reply', title: 'Réponse prête', body: 'Trois idées', url: '/chat/c1', tag: 'reply:c1' } as const;
  const built = buildFcmMessage('jeton-1', message);
  assertEquals(built, {
    message: {
      token: 'jeton-1',
      notification: { title: 'Réponse prête', body: 'Trois idées' },
      data: { type: 'reply', url: '/chat/c1', tag: 'reply:c1' },
      android: { priority: 'HIGH', notification: { channel_id: ANDROID_CHANNEL_ID, tag: 'reply:c1' } },
    },
  });
  // FCM n'accepte que des chaînes dans « data ».
  for (const value of Object.values(built.message.data as Record<string, unknown>)) assertEquals(typeof value, 'string');
  assertEquals((buildFcmMessage('t', testMessage()).message.data as Record<string, string>).url, '/reglages');
});

Deno.test('réponses de FCM : envoyé, jeton disparu, autres échecs', () => {
  assertEquals(classifyFcmResponse(200, '{"name":"projects/p/messages/1"}'), 'sent');
  const unregistered = JSON.stringify({
    error: {
      code: 404,
      status: 'NOT_FOUND',
      details: [{ '@type': 'type.googleapis.com/google.firebase.fcm.v1.FcmError', errorCode: 'UNREGISTERED' }],
    },
  });
  assertEquals(classifyFcmResponse(404, unregistered), 'gone');
  assertEquals(classifyFcmResponse(404, '{"error":{"code":404,"status":"NOT_FOUND"}}'), 'gone');
  // Message mal formé, refus d'accès, quota, panne : on garde l'appareil.
  assertEquals(classifyFcmResponse(400, '{"error":{"code":400,"status":"INVALID_ARGUMENT"}}'), 'failed');
  assertEquals(classifyFcmResponse(403, '{"error":{"code":403,"status":"PERMISSION_DENIED"}}'), 'failed');
  assertEquals(classifyFcmResponse(401, '{"error":{"status":"UNAUTHENTICATED"}}'), 'failed');
  assertEquals(classifyFcmResponse(429, '{"error":{"status":"RESOURCE_EXHAUSTED"}}'), 'failed');
  assertEquals(classifyFcmResponse(503, 'Service indisponible'), 'failed');
  assertEquals(classifyFcmResponse(404, 'pas du json'), 'failed');
});

Deno.test('sans FCM_SERVICE_ACCOUNT : aucun envoi, aucune erreur', () => {
  assertEquals(createFcmSender(undefined), undefined);
  assertEquals(createFcmSender(''), undefined);
});

type Call = { url: string; init: RequestInit };

/** Faux réseau : une page de jetons OAuth, une page d'envoi, avec des réponses programmables. */
function fakeNetwork(sendResponses: Array<{ status: number; body: string }> = []) {
  const calls: Call[] = [];
  let oauth = 0;
  const fetch = (url: string, init: RequestInit = {}): Promise<Response> => {
    calls.push({ url, init });
    if (url === 'https://oauth2.googleapis.com/token') {
      oauth++;
      return Promise.resolve(Response.json({ access_token: `acces-${oauth}`, expires_in: 3600 }));
    }
    const next = sendResponses.shift() ?? { status: 200, body: '{"name":"ok"}' };
    return Promise.resolve(new Response(next.body, { status: next.status }));
  };
  return { calls, fetch, oauthCount: () => oauth };
}

Deno.test('envoi : jeton OAuth obtenu une fois puis gardé, renouvelé à l’expiration', async () => {
  const { json } = await makeAccount();
  const net = fakeNetwork();
  let now = NOW;
  const send = createFcmSender(json, { fetch: net.fetch, now: () => now })!;
  assert(send);

  assertEquals(await send('jeton-1', testMessage()), 'sent');
  assertEquals(await send('jeton-2', testMessage()), 'sent');
  assertEquals(net.oauthCount(), 1, 'un seul jeton d’accès pour deux envois');

  const sends = net.calls.filter((c) => c.url.includes('messages:send'));
  assertEquals(sends.length, 2);
  assertEquals(sends[0].url, 'https://fcm.googleapis.com/v1/projects/demo-projet/messages:send');
  assertEquals((sends[0].init.headers as Record<string, string>).Authorization, 'Bearer acces-1');
  assertEquals(JSON.parse(sends[1].init.body as string).message.token, 'jeton-2');

  // Demande du jeton : JWT signé par le compte de service.
  const oauthCall = net.calls.find((c) => c.url.includes('oauth2'))!;
  const form = new URLSearchParams(oauthCall.init.body as string);
  assertEquals(form.get('grant_type'), 'urn:ietf:params:oauth:grant-type:jwt-bearer');
  assertEquals(form.get('assertion')!.split('.').length, 3);

  // Presque expiré (marge d'une minute) : nouveau jeton.
  now = NOW + 3600_000 - 30_000;
  assertEquals(await send('jeton-1', testMessage()), 'sent');
  assertEquals(net.oauthCount(), 2);
  const last = net.calls.filter((c) => c.url.includes('messages:send')).at(-1)!;
  assertEquals((last.init.headers as Record<string, string>).Authorization, 'Bearer acces-2');
});

Deno.test('envoi : plusieurs envois en même temps ne demandent qu’un seul jeton', async () => {
  const { json } = await makeAccount();
  const net = fakeNetwork();
  const send = createFcmSender(json, { fetch: net.fetch, now: () => NOW })!;
  const results = await Promise.all([send('a', testMessage()), send('b', testMessage()), send('c', testMessage())]);
  assertEquals(results, ['sent', 'sent', 'sent']);
  assertEquals(net.oauthCount(), 1);
});

Deno.test('envoi : jeton disparu = gone ; 401 = nouveau jeton puis nouvel essai ; panne = failed', async () => {
  const { json } = await makeAccount();
  const unregistered = JSON.stringify({
    error: { status: 'NOT_FOUND', details: [{ errorCode: 'UNREGISTERED' }] },
  });
  const net = fakeNetwork([
    { status: 404, body: unregistered },
    { status: 401, body: '{"error":{"status":"UNAUTHENTICATED"}}' },
    { status: 200, body: '{"name":"ok"}' },
    { status: 500, body: 'panne' },
  ]);
  const send = createFcmSender(json, { fetch: net.fetch, now: () => NOW })!;
  assertEquals(await send('mort', testMessage()), 'gone');
  assertEquals(await send('vivant', testMessage()), 'sent');
  assertEquals(net.oauthCount(), 2, 'le 401 a fait renouveler le jeton d’accès');
  assertEquals(await send('autre', testMessage()), 'failed');
});

Deno.test('envoi : réseau ou OAuth en panne = failed, jamais d’exception', async () => {
  const { json } = await makeAccount();
  const down = createFcmSender(json, { fetch: () => Promise.reject(new Error('réseau coupé')), now: () => NOW })!;
  assertEquals(await down('t', testMessage()), 'failed');
  const refused = createFcmSender(json, {
    fetch: () => Promise.resolve(new Response('{"error":"invalid_grant"}', { status: 400 })),
    now: () => NOW,
  })!;
  assertEquals(await refused('t', testMessage()), 'failed');
});
