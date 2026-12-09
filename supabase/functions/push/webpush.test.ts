// La bibliothèque produit-elle une vraie requête Web Push ? On intercepte fetch (aucun réseau) et on vérifie ce que
// recevrait le service de notification d'un navigateur : en-têtes, jeton VAPID signé, corps chiffré qu'on déchiffre
// avec les clés de l'appareil, comme le ferait le navigateur (RFC 8188, 8291 et 8292).
// Lancer : cd supabase/functions/push && deno test --allow-env --allow-read .
import { assert, assertEquals, assertNotEquals, assertThrows } from 'jsr:@std/assert@1';

import type { PushTarget } from './push.ts';
import { applicationServerKey, webPush } from './webpush.ts';

type Bytes = Uint8Array<ArrayBuffer>;

const subtle = crypto.subtle;
const encoder = new TextEncoder();

function b64u(bytes: Bytes | ArrayBuffer): string {
  let s = '';
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function unb64u(text: string): Bytes {
  const base64 = text.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(text.length / 4) * 4, '=');
  return Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
}

function concat(...parts: Bytes[]): Bytes {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) (out.set(p, at), (at += p.length));
  return out;
}

/** Appareil abonné : ses clés (que le navigateur garde) et ce qu'il enregistre côté serveur. */
async function device(endpoint = 'https://push.example.test/send/abc123') {
  const pair = await subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const publicRaw = new Uint8Array(await subtle.exportKey('raw', pair.publicKey));
  const auth = crypto.getRandomValues(new Uint8Array(16));
  const target: PushTarget = { id: 'sub-1', endpoint, p256dh: b64u(publicRaw), auth_secret: b64u(auth) };
  return { pair, publicRaw, auth, target };
}

async function hkdf(salt: Bytes, ikm: Bytes, info: Bytes, bytes: number): Promise<Bytes> {
  const key = await subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, bytes * 8));
}

/** Déchiffrement côté navigateur (RFC 8291, section 3.4, avec l'en-tête de RFC 8188 : sel, taille, clé de l'émetteur). */
async function decrypt(body: Bytes, d: Awaited<ReturnType<typeof device>>): Promise<string> {
  const salt = body.slice(0, 16);
  const recordSize = new DataView(body.buffer, body.byteOffset + 16, 4).getUint32(0);
  const idLength = body[20];
  const senderPublic = body.slice(21, 21 + idLength);
  const record = body.slice(21 + idLength);
  assertEquals(idLength, 65, 'la clé de l’émetteur est un point P-256 non compressé');
  assert(recordSize >= record.length, 'un seul enregistrement');

  const sender = await subtle.importKey('raw', senderPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = new Uint8Array(await subtle.deriveBits({ name: 'ECDH', public: sender }, d.pair.privateKey, 256));
  const ikm = await hkdf(d.auth, shared, concat(encoder.encode('WebPush: info\0'), d.publicRaw, senderPublic), 32);
  const cek = await hkdf(salt, ikm, encoder.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, encoder.encode('Content-Encoding: nonce\0'), 12);
  const key = await subtle.importKey('raw', cek, 'AES-GCM', false, ['decrypt']);
  const padded = new Uint8Array(await subtle.decrypt({ name: 'AES-GCM', iv: nonce }, key, record));
  // Fin de message : le texte, puis 0x02 (dernier enregistrement), puis éventuellement des zéros.
  let end = padded.length;
  while (end > 0 && padded[end - 1] === 0) end--;
  assertEquals(padded[end - 1], 2, 'délimiteur du dernier enregistrement');
  return new TextDecoder().decode(padded.slice(0, end - 1));
}

type Captured = { url: string; method: string; headers: Headers; body: Bytes };

/** Remplace fetch le temps du test : consigne la requête et répond avec le statut voulu. */
async function withFakePushService<T>(
  respond: (n: number) => Response | Error,
  run: (captured: Captured[]) => Promise<T>,
): Promise<T> {
  const real = globalThis.fetch;
  const captured: Captured[] = [];
  globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
    captured.push({
      url: String(input),
      method: init?.method ?? 'GET',
      headers: new Headers(init?.headers),
      body: new Uint8Array(init?.body as ArrayBuffer),
    });
    const r = respond(captured.length);
    return r instanceof Error ? Promise.reject(r) : Promise.resolve(r);
  }) as typeof fetch;
  try {
    return await run(captured);
  } finally {
    globalThis.fetch = real;
  }
}

Deno.test('clés VAPID : générées une fois, exportables, clé publique au format du navigateur', async () => {
  const keys = await webPush.generateKeys();
  assert(keys.privateKey.d, 'clé privée présente (rangée dans push_config, jamais envoyée)');
  assertEquals(keys.publicKey.d, undefined, 'la clé publique ne contient pas la clé privée');
  assertEquals(keys.publicKey.crv, 'P-256');

  const key = unb64u(webPush.publicKey(keys));
  assertEquals(key.length, 65);
  assertEquals(key[0], 4);
  // Même clé que celle que WebCrypto exporte du JWK public.
  const imported = await subtle.importKey('jwk', keys.publicKey, { name: 'ECDSA', namedCurve: 'P-256' }, true, ['verify']);
  assertEquals(b64u(key), b64u(await subtle.exportKey('raw', imported)));
  assertEquals(applicationServerKey(keys), webPush.publicKey(keys));

  assertNotEquals(webPush.publicKey(await webPush.generateKeys()), webPush.publicKey(keys), 'chaque projet a sa paire');
});

Deno.test('requête push valide : en-têtes, jeton VAPID signé, corps chiffré lisible par l’appareil', async () => {
  const keys = await webPush.generateKeys();
  const d = await device();
  const message = JSON.stringify({
    type: 'reply',
    title: 'Idées de nom',
    body: 'Voici trois idées : « Atelier », « Carnet », « Établi » — avec accents et émojis 🙂.',
    url: '/atelier/discussions/c1',
    tag: 'reply-c1',
  });
  const contact = 'https://abcdefgh.supabase.co';

  const [req] = await withFakePushService(
    () => new Response(null, { status: 201 }),
    async (captured) => {
      assertEquals(await webPush.sender(keys, contact)(d.target, message), 'sent');
      return captured;
    },
  );

  assertEquals(req.url, d.target.endpoint);
  assertEquals(req.method, 'POST');
  assertEquals(req.headers.get('content-encoding'), 'aes128gcm');
  assertEquals(req.headers.get('content-type'), 'application/octet-stream');
  assertEquals(req.headers.get('ttl'), '86400');
  assertEquals(req.headers.get('urgency'), 'high');
  assert(req.body.length <= 4096, 'le service de notification refuse plus de 4096 octets');

  // Identification VAPID : « vapid t=<jeton>, k=<clé publique> ».
  const auth = /^vapid t=([\w-]+)\.([\w-]+)\.([\w-]+), k=([\w-]+)$/.exec(req.headers.get('authorization') ?? '');
  assert(auth, `en-tête Authorization inattendu : ${req.headers.get('authorization')}`);
  const [, h, p, s, k] = auth;
  assertEquals(k, webPush.publicKey(keys), 'k = clé publique que l’app a donnée au navigateur');
  assertEquals(JSON.parse(new TextDecoder().decode(unb64u(h))), { typ: 'JWT', alg: 'ES256' });
  const claims = JSON.parse(new TextDecoder().decode(unb64u(p)));
  assertEquals(claims.aud, 'https://push.example.test', 'audience = origine du service de notification');
  assertEquals(claims.sub, contact);
  const now = Math.floor(Date.now() / 1000);
  assert(claims.exp > now && claims.exp <= now + 24 * 3600, 'expire dans moins de 24 h (RFC 8292)');
  const verifyKey = await subtle.importKey('jwk', keys.publicKey, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  assert(
    await subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, verifyKey, unb64u(s), encoder.encode(`${h}.${p}`)),
    'signature ES256 valide',
  );

  // Corps : déchiffré avec les clés de l'appareil, il redonne le message d'origine.
  assertEquals(await decrypt(req.body, d), message);
  assert(!new TextDecoder().decode(req.body).includes('Idées de nom'), 'le contenu n’est pas lisible en clair');
});

Deno.test('chaque message a sa propre clé de chiffrement et son propre sel', async () => {
  const keys = await webPush.generateKeys();
  const d = await device();
  const sent = await withFakePushService(
    () => new Response(null, { status: 201 }),
    async (captured) => {
      const send = webPush.sender(keys, 'https://x.supabase.co');
      await send(d.target, 'un');
      await send(d.target, 'deux');
      return captured;
    },
  );
  assertEquals(sent.length, 2);
  assertNotEquals(b64u(sent[0].body.slice(0, 16)), b64u(sent[1].body.slice(0, 16)), 'sel différent');
  assertNotEquals(b64u(sent[0].body.slice(21, 86)), b64u(sent[1].body.slice(21, 86)), 'clé éphémère différente');
  assertEquals(await decrypt(sent[0].body, d), 'un');
  assertEquals(await decrypt(sent[1].body, d), 'deux');
});

Deno.test('réponses du service de notification : 404 et 410 = abonnement expiré, le reste = échec', async () => {
  const keys = await webPush.generateKeys();
  const d = await device();
  const statuses: [number, string][] = [[201, 'sent'], [202, 'sent'], [404, 'gone'], [410, 'gone'], [400, 'failed'], [403, 'failed'], [413, 'failed'], [429, 'failed'], [500, 'failed']];
  for (const [status, expected] of statuses) {
    const result = await withFakePushService(
      () => new Response(status < 300 ? null : 'erreur', { status }),
      () => webPush.sender(keys, 'https://x.supabase.co')(d.target, 'x'),
    );
    assertEquals(result, expected, `statut ${status}`);
  }
  // Panne réseau : échec sans exception.
  const down = await withFakePushService(
    () => new TypeError('réseau coupé'),
    () => webPush.sender(keys, 'https://x.supabase.co')(d.target, 'x'),
  );
  assertEquals(down, 'failed');
  // Abonnement mal formé (clé d'appareil invalide) : échec, jamais d'exception qui arrête les autres envois.
  const broken = await withFakePushService(
    () => new Response(null, { status: 201 }),
    () => webPush.sender(keys, 'https://x.supabase.co')({ ...d.target, p256dh: 'pas-une-cle' }, 'x'),
  );
  assertEquals(broken, 'failed');
});

Deno.test('clé VAPID invalide : refusée avant tout envoi', async () => {
  assertThrows(() => applicationServerKey({ publicKey: {}, privateKey: {} }), Error, 'invalide');
});
