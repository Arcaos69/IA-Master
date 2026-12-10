// Essai réel du navigateur des IA (CI, conteneur Ubuntu 22.04 ARM comme le serveur Oracle, compte sans droits) :
// installation complète puis, par le serveur MCP comme le ferait Claude Code : ouvrir une page, la lire, cliquer, capturer.
// Usage : deno run --allow-all scripts/essai-navigateur.ts [fichier mcp.json existant]
import { createBrowser } from '../src/navigateur.ts';

type Server = { command: string; args: string[]; env: Record<string, string> };

let file = Deno.args[0];
if (!file) {
  const started = Date.now();
  file = (await createBrowser({ log: (l) => console.log(l) }, true).ensure()) ?? '';
  if (!file) throw new Error('installation du navigateur impossible');
  console.log(`Installé en ${Math.round((Date.now() - started) / 1000)} s.`);
}
const server = (JSON.parse(Deno.readTextFileSync(file)) as { mcpServers: Record<string, Server> }).mcpServers.navigateur;

const child = new Deno.Command(server.command, {
  args: server.args,
  env: server.env,
  stdin: 'piped',
  stdout: 'piped',
  stderr: 'inherit',
  cwd: Deno.makeTempDirSync(),
}).spawn();
const writer = child.stdin.getWriter();
const waiting = new Map<number, (m: Record<string, unknown>) => void>();
(async () => {
  let buf = '';
  for await (const chunk of child.stdout.pipeThrough(new TextDecoderStream())) {
    buf += chunk;
    let i: number;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      try {
        const m = JSON.parse(line);
        waiting.get(m.id)?.(m);
      } catch {
        // ligne non JSON
      }
    }
  }
})();
let next = 0;
const send = (o: unknown) => writer.write(new TextEncoder().encode(JSON.stringify(o) + '\n'));
function call(method: string, params: unknown): Promise<Record<string, unknown>> {
  const id = ++next;
  const answer = new Promise<Record<string, unknown>>((resolve, reject) => {
    waiting.set(id, resolve);
    setTimeout(() => reject(new Error(`pas de réponse à ${method}`)), 120_000);
  });
  send({ jsonrpc: '2.0', id, method, params });
  return answer;
}
type Content = { type: string; text?: string; mimeType?: string };
async function tool(name: string, args: Record<string, unknown>): Promise<Content[]> {
  const r = await call('tools/call', { name, arguments: args });
  const result = r.result as { content: Content[]; isError?: boolean };
  const text = result.content.map((c) => c.text ?? `[${c.mimeType}]`).join('\n');
  if (result.isError || /### Error/.test(text)) throw new Error(`${name} : ${text.slice(0, 1500)}`);
  return result.content;
}

await call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'essai', version: '1' } });
await send({ jsonrpc: '2.0', method: 'notifications/initialized' });
const page = '<h1>Bonjour IA Master é ✓</h1><button onclick="this.textContent=\'Cliqué\'">Clique-moi</button>';
await tool('browser_navigate', { url: `data:text/html;charset=utf-8,${encodeURIComponent(page)}` });
const snap = (await tool('browser_snapshot', {})).map((c) => c.text ?? '').join('\n');
if (!snap.includes('Bonjour IA Master')) throw new Error(`page mal lue : ${snap}`);
const ref = /button "Clique-moi" \[ref=(\w+)\]/.exec(snap)?.[1];
if (!ref) throw new Error(`bouton introuvable : ${snap}`);
const after = (await tool('browser_click', { element: 'Clique-moi', target: ref })).map((c) => c.text ?? '').join('\n');
if (!after.includes('Cliqué')) {
  const again = (await tool('browser_snapshot', {})).map((c) => c.text ?? '').join('\n');
  if (!again.includes('Cliqué')) throw new Error(`clic sans effet : ${again}`);
}
const shot = await tool('browser_take_screenshot', {});
if (!shot.some((c) => c.type === 'image')) throw new Error('capture absente');
// Un vrai site, pour vérifier l'accès à Internet et le HTTPS.
const web = (await tool('browser_navigate', { url: 'https://example.com' })).map((c) => c.text ?? '').join('\n');
if (!/Example Domain/.test(web)) throw new Error(`example.com mal lu : ${web.slice(0, 800)}`);
console.log('Navigateur OK : page lue, clic, capture, site web.');
await writer.close().catch(() => {});
child.kill('SIGTERM');
await child.status;
Deno.exit(0);
