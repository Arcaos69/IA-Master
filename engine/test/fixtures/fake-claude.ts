// Faux Claude Code compilé en .exe pour les tests Windows (même comportement que fake-claude.sh).
const args = Deno.args;
const log = Deno.env.get('FAKE_LOG')!;
const stdin = args[0] === 'auth' ? '' : new TextDecoder().decode(await new Response(Deno.stdin.readable).arrayBuffer());
let system = '';
for (const a of args) {
  try {
    if (Deno.statSync(a).isFile) system += Deno.readTextFileSync(a);
  } catch {
    // pas un fichier
  }
}
Deno.writeTextFileSync(
  log,
  `ARGS:${args.join(' ')}\nCONFIG:${Deno.env.get('CLAUDE_CONFIG_DIR')}\nAPIKEY:${Deno.env.get('ANTHROPIC_API_KEY') ?? 'absente'}\nPROMPT:${stdin}\nSYSTEM:${system}\n`,
  { append: true },
);
const out = (o: unknown) => console.log(JSON.stringify(o));
if (args[0] === 'auth') {
  out({ loggedIn: true, authMethod: 'claude.ai', email: 'antoine@example.com' });
  Deno.exit(0);
}
out({ type: 'system', subtype: 'init', session_id: 'sess-123' });
out({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Bonjour !' } }, parent_tool_use_id: null });
out({ type: 'result', subtype: 'success', is_error: false, result: 'Bonjour !', session_id: 'sess-123', usage: { input_tokens: 1, output_tokens: 1 } });
