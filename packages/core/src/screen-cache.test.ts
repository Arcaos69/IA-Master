import assert from 'node:assert/strict';
import { test } from 'node:test';

import { chatSnapshot, chatSnapshotKey, mergeMessages, readChatSnapshot, STORED_CHAT_CHARS, STORED_MESSAGES } from './chat.ts';
import type { Chat, ChatMessage, ChatMessageStatus } from './database.ts';
import { createScreenCache, SCREEN_CACHE_STORAGE_KEY, type ScreenCacheOptions } from './screen-cache.ts';

test('garde les données d’un compte connecté', () => {
  const cache = createScreenCache();
  cache.setOwner('a');
  cache.set('projects', [1], cache.ticket());
  assert.deepEqual(cache.get('projects'), [1]);
  cache.setOwner('a');
  assert.deepEqual(cache.get('projects'), [1]);
});

test('efface tout à la déconnexion et au changement de compte', () => {
  const cache = createScreenCache();
  cache.setOwner('a');
  cache.set('projects', [1], cache.ticket());
  cache.setOwner(null);
  assert.equal(cache.get('projects'), null);
  cache.setOwner('b');
  assert.equal(cache.get('projects'), null);
});

test('une réponse arrivée après un changement de compte est ignorée', () => {
  const cache = createScreenCache();
  cache.setOwner('a');
  const late = cache.ticket();
  cache.setOwner('b');
  cache.set('projects', ['de a'], late);
  assert.equal(cache.get('projects'), null);
});

test('sans compte connecté, rien n’est gardé', () => {
  const cache = createScreenCache();
  cache.set('projects', [1], cache.ticket());
  assert.equal(cache.get('projects'), null);
});

function fakeStorage(limit = Infinity) {
  const items = new Map<string, string>();
  return {
    items,
    getItem: (key: string) => items.get(key) ?? null,
    setItem(key: string, value: string) {
      if (value.length > limit) throw new Error('QuotaExceededError');
      items.set(key, value);
    },
    removeItem: (key: string) => void items.delete(key),
  };
}

/** Un compte « a » qui a gardé ces données, puis l'app fermée. */
function saved(values: [string, unknown][], storage = fakeStorage(), options: ScreenCacheOptions = {}) {
  let time = 1_000;
  const cache = createScreenCache({ now: () => time++, ...options, storage });
  cache.setOwner('a');
  for (const [key, value] of values) cache.set(key, value, cache.ticket());
  cache.flush();
  return storage;
}

function reopen(storage: ReturnType<typeof fakeStorage>, account: string | null = 'a', options: ScreenCacheOptions = {}) {
  const cache = createScreenCache({ now: () => 2_000, ...options, storage });
  cache.setOwner(account);
  return cache;
}

test('relit les données après un redémarrage', () => {
  const storage = saved([
    ['projects', [1]],
    ['tasks:p', [2]],
  ]);
  const cache = reopen(storage);
  assert.deepEqual(cache.get('projects'), [1]);
  assert.deepEqual(cache.get('tasks:p'), [2]);
});

test('un autre utilisateur ne voit rien et l’ancien contenu est effacé', () => {
  const storage = saved([['projects', [1]]]);
  assert.equal(reopen(storage, 'b').get('projects'), null);
  assert.equal(storage.items.size, 0);
});

test('la déconnexion efface l’appareil, même dès le lancement', () => {
  const storage = saved([['projects', [1]]]);
  reopen(storage, null);
  assert.equal(storage.items.size, 0);

  const again = saved([['projects', [1]]]);
  const cache = reopen(again);
  cache.set('projects', [2], cache.ticket());
  cache.setOwner(null);
  cache.flush();
  assert.equal(again.items.size, 0);
});

test('un format ancien ou un contenu abîmé est ignoré', () => {
  for (const raw of [
    '{"format":1,"owner":"a","entries":[["projects",1,[1]]]}',
    '{"format":2,"owner":"a","entr',
    'null',
    '{"format":2,"owner":"a","entries":[null,[3],["projects","hier",[1]]]}',
  ]) {
    const storage = fakeStorage();
    storage.items.set(SCREEN_CACHE_STORAGE_KEY, raw);
    assert.equal(reopen(storage).get('projects'), null);
  }
});

test('un stockage plein ou inaccessible ne fait pas d’erreur', () => {
  // La plus récente est gardée quand tout ne tient pas.
  const small = saved(
    [
      ['projects', ['x'.repeat(50)]],
      ['review', [1]],
    ],
    fakeStorage(100),
  );
  assert.deepEqual(reopen(small).get('review'), [1]);
  assert.equal(reopen(small).get('projects'), null);
  assert.equal(saved([['projects', [1]]], fakeStorage(0)).items.size, 0);

  const broken = () => {
    throw new Error('interdit');
  };
  const cache = createScreenCache({ storage: { getItem: broken, setItem: broken, removeItem: broken } });
  cache.setOwner('a');
  cache.set('projects', [1], cache.ticket());
  cache.flush();
  cache.setOwner(null);
});

test('le plafond de taille chasse les plus anciennes données', () => {
  const text = 'x'.repeat(60);
  const values: [string, unknown][] = [
    ['project:1', text],
    ['project:2', text],
    ['project:3', text],
  ];
  const cache = reopen(saved(values, fakeStorage(), { maxChars: 180 }));
  assert.equal(cache.get('project:1'), null);
  assert.equal(cache.get('project:2'), text);
  assert.equal(cache.get('project:3'), text);
});

test('une clé non autorisée reste en mémoire seulement', () => {
  const storage = saved([
    ['engines', [1]],
    ['jeton', 'valeur-interdite'],
    ['projects', [1]],
  ]);
  const raw = storage.items.get(SCREEN_CACHE_STORAGE_KEY)!;
  assert.ok(!raw.includes('valeur-interdite') && !raw.includes('engines'));
});

test('le contexte et les sessions des discussions ne sont pas écrits', () => {
  const chat = { id: 'c', system_context: 'contexte', sessions: { claude: 'session-1' } };
  const storage = saved([
    ['master:p', chat],
    ['chats', [chat]],
    ['chantier:t', { task: {}, chat }],
  ]);
  const raw = storage.items.get(SCREEN_CACHE_STORAGE_KEY)!;
  assert.ok(!raw.includes('contexte') && !raw.includes('session-1'));
  assert.equal(reopen(storage).get<{ id: string }>('master:p')?.id, 'c');
});

test('une donnée volatile trop ancienne n’est pas remontrée', () => {
  const storage = saved([
    ['active-chantiers', [1]],
    ['projects', [1]],
  ]);
  const cache = reopen(storage, 'a', { now: () => 1_000 + 6 * 60_000 });
  assert.equal(cache.get('active-chantiers'), null);
  assert.deepEqual(cache.get('projects'), [1]);
});

test('une lecture lente arrivée après un changement de compte n’est pas écrite', () => {
  const storage = fakeStorage();
  const cache = createScreenCache({ storage });
  cache.setOwner('a');
  const late = cache.ticket();
  cache.setOwner('b');
  cache.set('projects', ['de a'], late);
  cache.flush();
  assert.equal(cache.get('projects'), null);
  assert.equal(storage.items.size, 0);
});

const chatOf = (id: string) =>
  ({ id, title: 'Titre', system_context: 'contexte-interdit', sessions: { claude: 'session-interdite' } }) as unknown as Chat;

function message(chatId: string, n: number, extra: Partial<ChatMessage> = {}): ChatMessage {
  const date = new Date(n * 1000).toISOString();
  const base = { id: `m${n}`, chat_id: chatId, role: 'assistant', kind: 'text', status: 'done', content: `réponse ${n}` };
  return { ...base, created_at: date, updated_at: date, ...extra } as ChatMessage;
}

function discussion(id: string, messages: ChatMessage[], older = 0): [string, unknown] {
  return [chatSnapshotKey(id), chatSnapshot(chatOf(id), messages, older)];
}

const reread = (storage: ReturnType<typeof fakeStorage>, id: string, account = 'a') =>
  readChatSnapshot(reopen(storage, account).get(chatSnapshotKey(id)), id);

test('une discussion est relue après un redémarrage, bornée aux derniers messages', () => {
  const messages = Array.from({ length: 30 }, (_, i) => message('c', i + 1));
  const storage = saved([discussion('c', messages, 5)]);
  const read = reread(storage, 'c')!;
  assert.equal(read.chat.title, 'Titre');
  assert.equal(read.messages.length, STORED_MESSAGES);
  assert.equal(read.messages.at(-1)!.content, 'réponse 30');
  assert.equal(read.older, 5 + 30 - STORED_MESSAGES);
  // La relecture du serveur remplace toujours la copie gardée, même de même date.
  assert.equal(mergeMessages(read.messages, messages, true).at(-1)!.updated_at, messages.at(-1)!.updated_at);
  assert.equal(reread(storage, 'c', 'b'), null);
  assert.equal(storage.items.size, 0);
});

test('d’une discussion, seuls les champs affichés sont écrits', () => {
  const extra = {
    owner_id: 'compte-interdit',
    usage: { cost_usd: 1 },
    jeton: 'jeton-interdit',
    attachments: [{ path: 'u/c/f.png', name: 'f.png', type: 'image/png', size: 3, url: 'url-signee', content: 'contenu-joint' }],
    actions: [{ kind: 'question', status: 'done', message: 'Question ?', token: 'action-interdite' }],
  } as unknown as Partial<ChatMessage>;
  const storage = saved([discussion('c', [message('c', 1, extra)])]);
  const raw = storage.items.get(SCREEN_CACHE_STORAGE_KEY)!;
  for (const word of ['contexte-interdit', 'session-interdite', 'compte-interdit', 'cost_usd', 'jeton', 'url-signee', 'contenu-joint', 'action-interdite'])
    assert.ok(!raw.includes(word), word);
  const [read] = reread(storage, 'c')!.messages;
  assert.equal(read.attachments[0].name, 'f.png');
  assert.equal(read.actions[0].message, 'Question ?');
});

test('une réponse en cours n’est pas gardée', () => {
  const statuses: ChatMessageStatus[] = ['pending', 'running', 'cancel_requested'];
  for (const status of statuses) {
    const storage = saved([discussion('c', [message('c', 1, { role: 'user' }), message('c', 2, { status })])]);
    assert.deepEqual(
      reread(storage, 'c')!.messages.map((m) => m.id),
      ['m1'],
    );
  }
  const alone = saved([discussion('c', [message('c', 1, { status: 'running' })])]);
  assert.equal(reread(alone, 'c'), null);
});

test('seules les discussions les plus récentes sont gardées, sans chasser les autres données', () => {
  const values: [string, unknown][] = [['projects', ['p']]];
  for (let i = 1; i <= 12; i++) values.push(discussion(`c${i}`, [message(`c${i}`, 1)]));
  const storage = saved(values);
  assert.equal(reread(storage, 'c4'), null);
  assert.ok(reread(storage, 'c5') && reread(storage, 'c12'));

  // Huit grosses discussions dépassent leur part : les plus anciennes partent, les projets restent.
  const content = 'x'.repeat(30_000);
  const heavy: [string, unknown][] = [['projects', ['p']]];
  for (let i = 1; i <= 8; i++) heavy.push(discussion(`c${i}`, [1, 2, 3].map((n) => message(`c${i}`, n, { content }))));
  const full = saved(heavy, fakeStorage(), { maxChars: 100 });
  assert.ok(full.items.get(SCREEN_CACHE_STORAGE_KEY)!.length < 500_000);
  assert.deepEqual(reopen(full).get('projects'), ['p']);
  assert.equal(reread(full, 'c1'), null);
  assert.ok(reread(full, 'c8'));
});

test('une discussion trop grosse perd ses messages les plus anciens', () => {
  const content = 'x'.repeat(STORED_CHAT_CHARS / 2);
  const storage = saved([discussion('c', [1, 2, 3].map((n) => message('c', n, { content })))]);
  const read = reread(storage, 'c')!;
  assert.deepEqual(
    read.messages.map((m) => m.id),
    ['m3'],
  );
  assert.equal(read.older, 2);
});

test('une réponse qui s’écrit ne réécrit pas l’appareil', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const storage = fakeStorage();
  const write = t.mock.method(storage, 'setItem');
  const cache = createScreenCache({ storage });
  cache.setOwner('a');
  const show = (id: string, content: string, status: ChatMessageStatus) => {
    const [key, value] = discussion(id, [message(id, 1, { role: 'user' }), message(id, 2, { content, status })]);
    cache.set(key, value, cache.ticket());
    t.mock.timers.tick(1_000);
  };
  show('c', 'Bon', 'running');
  show('c', 'Bonjour', 'running');
  assert.equal(write.mock.callCount(), 1);
  show('c', 'Bonjour.', 'done');
  assert.equal(write.mock.callCount(), 2);
  // Rouvrir une autre discussion puis celle-ci change leur ordre : c'est écrit.
  show('d', 'Salut', 'done');
  show('c', 'Bonjour.', 'done');
  assert.equal(write.mock.callCount(), 4);
});

test('les écritures sont groupées et différées', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const storage = fakeStorage();
  const write = t.mock.method(storage, 'setItem');
  const cache = createScreenCache({ storage });
  cache.setOwner('a');
  cache.set('projects', [1], cache.ticket());
  cache.set('review', [2], cache.ticket());
  assert.equal(write.mock.callCount(), 0);
  t.mock.timers.tick(1_000);
  assert.equal(write.mock.callCount(), 1);
});
