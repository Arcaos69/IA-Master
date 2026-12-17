// Quel fichier de l'export web répond à une adresse : mêmes règles que Vercel (redirections, cleanUrls,
// fichiers existants, puis réécritures). La configuration vient de vercel.json, copiée au build.
const nodePath = require('node:path');

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
  '.mp3': 'audio/mpeg',
};

const mimeType = (file) => TYPES[nodePath.extname(file).toLowerCase()] ?? 'application/octet-stream';

/** Extrait de vercel.json ce que l'app sait appliquer, et refuse le reste plutôt que de l'ignorer. */
function routingConfig(vercel) {
  const config = {
    cleanUrls: vercel.cleanUrls === true,
    redirects: vercel.redirects ?? [],
    // Le relais /supabase/* vers le serveur (réseaux qui bloquent son adresse) ne sert qu'au site sur vercel.app :
    // l'application PC appelle le serveur directement.
    rewrites: (vercel.rewrites ?? []).filter((rule) => !rule.source.startsWith('/supabase/')),
  };
  for (const rule of [...config.redirects, ...config.rewrites]) {
    // Seuls les segments entiers « :nom » sont gérés.
    const simple = rule.source.split('/').every((s) => /^:[A-Za-z]+$/.test(s) || !/[:*()+?{}]/.test(s));
    if (!simple || rule.has || rule.missing || /^[a-z]+:/i.test(rule.destination)) {
      throw new Error(`Règle de vercel.json non gérée par l'application PC : ${rule.source}`);
    }
  }
  return config;
}

/** Paramètres de la règle si l'adresse correspond, sinon null. */
function match(source, pathname) {
  const names = [];
  const pattern = source
    .split('/')
    .map((segment) => {
      if (segment.startsWith(':')) {
        names.push(segment.slice(1));
        return '([^/]+)';
      }
      return segment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    })
    .join('/');
  const found = new RegExp(`^${pattern}/?$`).exec(pathname);
  return found && Object.fromEntries(names.map((name, i) => [name, found[i + 1]]));
}

const fill = (destination, params) => destination.replace(/:([A-Za-z]+)/g, (all, name) => params[name] ?? all);

/** Chemin sur le disque, ou null si l'adresse tente de sortir du dossier de l'export. */
function safePath(root, pathname, path = nodePath) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  // « : » : lecteur ou flux Windows. « \ » : séparateur Windows.
  if (/[\0\\:]/.test(decoded) || decoded.split('/').includes('..')) return null;
  const file = path.resolve(root, `./${decoded}`);
  const relative = path.relative(root, file);
  if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) return null;
  return file;
}

/**
 * @returns {{ status: 307 | 308, location: string } | { status: 200 | 404, file: string | null } | { status: 400 }}
 */
function resolveRequest(config, root, pathname, isFile, path = nodePath) {
  if (!safePath(root, pathname, path)) return { status: 400 };

  for (const rule of config.redirects) {
    const params = match(rule.source, pathname);
    if (params) return { status: rule.permanent ? 308 : 307, location: fill(rule.destination, params) };
  }
  if (config.cleanUrls && pathname.endsWith('.html')) {
    return { status: 308, location: pathname.replace(/(\/index)?\.html$/, '') || '/' };
  }

  const find = (target) => {
    const base = safePath(root, target, path);
    if (!base) return null;
    return [base, `${base}.html`, path.join(base, 'index.html')].find(isFile) ?? null;
  };

  let file = find(pathname);
  for (const rule of config.rewrites) {
    if (file) break;
    const params = match(rule.source, pathname);
    if (params) file = find(fill(rule.destination, params));
  }
  if (file) return { status: 200, file };
  return { status: 404, file: find('/+not-found') ?? find('/404') };
}

module.exports = { mimeType, routingConfig, safePath, resolveRequest };
