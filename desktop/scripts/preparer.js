// Prépare ce que l'installateur embarque, à partir du reste du dépôt :
//   ressources/web          l'export web (apps/app/dist, fait par « npm run build:web » à la racine)
//   ressources/routes.json  les réécritures et redirections de vercel.json
//   build/icon.png          l'icône 512×512 « any » désignée par le manifeste web
const { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');

const { routingConfig } = require('../src/routes');

const desktop = join(__dirname, '..');
const repo = join(desktop, '..');
const json = (file) => JSON.parse(readFileSync(file, 'utf8'));

const vercel = json(join(repo, 'vercel.json'));
const dist = join(repo, vercel.outputDirectory);
if (!existsSync(join(dist, 'index.html'))) {
  throw new Error(`Export web absent (${dist}) : lance d'abord « npm run build:web » à la racine.`);
}

const resources = join(desktop, 'ressources');
rmSync(resources, { recursive: true, force: true });
cpSync(dist, join(resources, 'web'), { recursive: true });
writeFileSync(join(resources, 'routes.json'), JSON.stringify(routingConfig(vercel), null, 2));

const web = join(repo, 'apps', 'app', 'public');
const icon = json(join(web, 'manifest.json')).icons.find(
  (i) => i.sizes === '512x512' && (i.purpose ?? 'any').split(' ').includes('any'),
);
if (!icon) throw new Error('Aucune icône 512x512 « any » dans le manifeste web.');
mkdirSync(join(desktop, 'build'), { recursive: true });
cpSync(join(web, icon.src), join(desktop, 'build', 'icon.png'));

console.log(`Prêt : export web, règles de vercel.json, icône ${icon.src}.`);
