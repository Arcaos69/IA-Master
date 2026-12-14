import type { ChatMessage } from '@ia-master/core';
import { assert, assertEquals, assertStringIncludes } from 'jsr:@std/assert@1';

import { HISTORY_LIMIT, supabaseStore } from '../src/engine.ts';
import { buildPrompt } from '../src/job.ts';
import type { Db } from '../src/supabase.ts';

function msg(n: number, role: 'user' | 'assistant', content: string): ChatMessage {
  return {
    id: `m${n}`,
    owner_id: 'u',
    chat_id: 'c',
    role,
    content,
    status: 'done',
    engine_id: null,
    profile_id: null,
    model: null,
    error: null,
    usage: null,
    attachments: [],
    notice: null,
    kind: 'text',
    chantier_id: null,
    actions: [],
    created_at: new Date(1_700_000_000_000 + n * 1000).toISOString(),
    updated_at: '',
  };
}

/** Faux client Supabase : filtre, tri et limite sur des tableaux, comme les vraies requêtes de loadHistory. */
function fakeDb(messages: ChatMessage[], chatKind: string): Db {
  function query(table: string) {
    let rows: Record<string, unknown>[] = table === 'chats' ? [{ id: 'c', kind: chatKind }] : [...messages];
    let sortBy: string | null = null;
    let ascending = true;
    const q = {
      select: () => q,
      eq: (col: string, value: unknown) => ((rows = rows.filter((r) => r[col] === value)), q),
      in: (col: string, values: unknown[]) => ((rows = rows.filter((r) => values.includes(r[col]))), q),
      order: (col: string, opts?: { ascending?: boolean }) => ((sortBy = col), (ascending = opts?.ascending ?? true), q),
      limit: (n: number) => ((rows = sorted().slice(0, n)), q),
      single: () => Promise.resolve({ data: rows[0] ?? null, error: null }),
      then: (resolve: (v: unknown) => unknown) => resolve({ data: sorted(), error: null }),
    };
    function sorted() {
      if (!sortBy) return rows;
      const by = sortBy;
      return [...rows].sort((a, b) => (String(a[by]) < String(b[by]) ? -1 : 1) * (ascending ? 1 : -1));
    }
    return q;
  }
  return { from: (table: string) => query(table) } as unknown as Db;
}

/** 1 mission, puis `pairs` échanges ; le tout dépasse largement HISTORY_LIMIT. */
function longChat(pairs: number): ChatMessage[] {
  const list = [msg(0, 'user', 'MISSION initiale')];
  for (let i = 1; i <= pairs; i++) {
    list.push(msg(i * 2 - 1, 'assistant', `réponse ${i}`));
    list.push(msg(i * 2, 'user', `message ${i}`));
  }
  return list;
}

Deno.test('historique : une discussion de plus de 400 messages garde les plus récents, dans l’ordre', async () => {
  const messages = longChat(300); // 601 messages
  const store = supabaseStore(fakeDb(messages, 'master'), 'e');
  const history = await store.loadHistory('c');
  assertEquals(history.length, HISTORY_LIMIT);
  assertEquals(history[history.length - 1].id, messages[messages.length - 1].id, 'le dernier message est le plus récent');
  assert(history.every((m, i) => i === 0 || history[i - 1].created_at < m.created_at), 'ordre croissant');
  // Le dernier message user du prompt est le récent, pas un vieux rapport.
  assertStringIncludes(buildPrompt(history, true), 'message 300');
  assertEquals(buildPrompt(history, true), 'message 300');
});

Deno.test('historique : la mission d’un chantier reste visible quand l’historique est tronqué', async () => {
  const messages = longChat(300);
  const store = supabaseStore(fakeDb(messages, 'worker'), 'e');
  const history = await store.loadHistory('c');
  assertEquals(history[0].content, 'MISSION initiale');
  assertEquals(history.length, HISTORY_LIMIT + 1);
  assertEquals(history[history.length - 1].content, 'message 300');
  assertStringIncludes(buildPrompt(history, false, undefined, true), 'MISSION initiale');
});

Deno.test('historique : une discussion courte est renvoyée en entier, sans requête de plus', async () => {
  const messages = longChat(5);
  const history = await supabaseStore(fakeDb(messages, 'worker'), 'e').loadHistory('c');
  assertEquals(history.map((m) => m.id), messages.map((m) => m.id));
});
