import { assertEquals } from 'jsr:@std/assert@1';

import { generateClaude } from './claude.ts';

Deno.test('API Claude : réflexion moyenne, sans temperature, top_p, top_k ni budget_tokens', async () => {
  const realFetch = globalThis.fetch;
  let body: Record<string, unknown> = {};
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    body = await new Request(input, init).json();
    return Response.json({ content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } });
  }) as typeof fetch;
  try {
    await generateClaude('claude-opus-5-6', 'cle-de-test', 'Bonjour');
  } finally {
    globalThis.fetch = realFetch;
  }
  assertEquals(body.output_config, { effort: 'medium' });
  assertEquals(body.thinking, { type: 'adaptive' });
  assertEquals(['temperature', 'top_p', 'top_k'].filter((k) => k in body), []);
});
