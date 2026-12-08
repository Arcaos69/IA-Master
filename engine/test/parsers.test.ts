import { assertEquals } from 'jsr:@std/assert@1';

import { parseAntigravityLine, parseAntigravityModels } from '../src/tools/antigravity.ts';
import { explainClaudeError, parseClaudeLine } from '../src/tools/claude.ts';

Deno.test('Claude : session, texte, résultat', () => {
  assertEquals(parseClaudeLine('{"type":"system","subtype":"init","session_id":"s1"}'), [{ kind: 'session', id: 's1' }]);
  assertEquals(
    parseClaudeLine('{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"a"}}}'),
    [{ kind: 'delta', text: 'a' }],
  );
  // Texte d'un sous-agent : ignoré.
  assertEquals(
    parseClaudeLine('{"type":"stream_event","parent_tool_use_id":"t","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"a"}}}'),
    [],
  );
  const [session, final] = parseClaudeLine(
    '{"type":"result","subtype":"success","is_error":false,"result":"ok","session_id":"s1","total_cost_usd":0.5,"usage":{"input_tokens":1,"cache_read_input_tokens":2,"output_tokens":3}}',
  );
  assertEquals(session, { kind: 'session', id: 's1' });
  assertEquals(final, { kind: 'final', text: 'ok', error: undefined, usage: { input_tokens: 3, output_tokens: 3, cost_usd: 0.5, duration_ms: undefined } });
});

Deno.test('Claude : erreurs expliquées', () => {
  const [, final] = parseClaudeLine('{"type":"result","subtype":"success","is_error":true,"result":"Not logged in · Please run /login","session_id":"s"}');
  assertEquals(final.kind === 'final' && final.error?.startsWith('Ce compte Claude n’est plus connecté'), true);
  assertEquals(explainClaudeError('No conversation found with session ID: x'), 'SESSION_INTROUVABLE');
  assertEquals(explainClaudeError("Claude AI usage limit reached|1765000000").startsWith('Limite d’utilisation'), true);
  assertEquals(parseClaudeLine('pas du json'), []);
  assertEquals(parseClaudeLine('{"type":"assistant"}'), []);
});

Deno.test('Antigravity : étapes et résultat', () => {
  assertEquals(parseAntigravityLine('{"event":"step_update","step_update":{"conversation_id":"c","text_delta":"x"}}'), [
    { kind: 'session', id: 'c' },
    { kind: 'delta', text: 'x' },
  ]);
  const ev = parseAntigravityLine('{"event":"result","result":{"conversation_id":"c","status":"SUCCESS","response":"fini","duration_seconds":2}}');
  assertEquals(ev[1], { kind: 'final', text: 'fini', error: undefined, usage: { input_tokens: undefined, output_tokens: undefined, duration_ms: 2000 } });
  const err = parseAntigravityLine('{"event":"result","result":{"status":"ERROR","error":"authentication required"}}');
  assertEquals(err[0].kind === 'final' && err[0].error?.startsWith('Antigravity n’est pas connecté'), true);
});

Deno.test('Antigravity : liste des modèles', () => {
  assertEquals(parseAntigravityModels('Available models:\n  gemini-4-hydrogen   (default)\n  - gemini-3.8-flash\n\nUse --model'), [
    { id: 'gemini-4-hydrogen', label: 'gemini-4-hydrogen (default)' },
    { id: 'gemini-3.8-flash', label: 'gemini-3.8-flash' },
  ]);
});
