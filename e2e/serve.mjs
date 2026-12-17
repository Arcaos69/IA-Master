// Sert l'export web (apps/app/dist) avec les mêmes réécritures que vercel.json, pour les tests.
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join } from 'node:path';

const root = new URL('../apps/app/dist/', import.meta.url).pathname;
const { rewrites } = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'));
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml','.ico': 'image/x-icon', '.ttf': 'font/ttf' };

function resolve(pathname) {
  for (const r of rewrites) {
    if (/^https?:/.test(r.destination)) continue; // relais vers le serveur Supabase : inutile ici.
    const re = new RegExp(`^${r.source.replace(/:[a-zA-Z]+/g, '[^/]+')}$`);
    if (re.test(pathname)) return r.destination;
  }
  return pathname;
}

createServer((req, res) => {
  const pathname = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  const target = resolve(pathname);
  const candidates = [target, `${target}.html`, join(target, 'index.html')];
  for (const c of candidates) {
    const file = join(root, c);
    if (existsSync(file) && statSync(file).isFile()) {
      res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' });
      return createReadStream(file).pipe(res);
    }
  }
  res.writeHead(404).end('introuvable');
}).listen(Number(process.env.PORT ?? 4173), () => console.log('Site servi sur le port', process.env.PORT ?? 4173));
