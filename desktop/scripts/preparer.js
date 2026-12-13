// Prépare ce que l'installateur embarque, à partir du reste du dépôt :
//   ressources/web          l'export web (apps/app/dist, fait par « npm run build:web » à la racine)
//   ressources/web/dictee   le worker de dictée locale, transformers.js et le wasm d'onnxruntime-web
//   ressources/routes.json les réécritures et redirections de vercel.json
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

// Dictée locale (Whisper) : le worker, transformers.js (build navigateur autonome) et le wasm d'onnxruntime-web,
// servis sur app://ia-master/dictee/. Rien de cela n'entre dans l'export web (site et Android).
const dictee = join(resources, 'web', 'dictee');
const transformers = join(desktop, 'node_modules', '@huggingface', 'transformers', 'dist');
const onnxWeb = join(desktop, 'node_modules', 'onnxruntime-web', 'dist');
const dicteeFiles = [
  [join(desktop, 'src', 'dictee-worker.js'), 'dictee-worker.js'],
  [join(desktop, 'src', 'dictee-modele.mjs'), 'dictee-modele.mjs'],
  [join(transformers, 'transformers.min.js'), 'transformers.min.js'],
  [join(onnxWeb, 'ort-wasm-simd-threaded.asyncify.mjs'), 'ort-wasm-simd-threaded.asyncify.mjs'],
  [join(onnxWeb, 'ort-wasm-simd-threaded.asyncify.wasm'), 'ort-wasm-simd-threaded.asyncify.wasm'],
];
mkdirSync(dictee, { recursive: true });
for (const [from, name] of dicteeFiles) {
  if (!existsSync(from)) throw new Error(`Fichier de dictée absent (${from}) : lance « npm ci » dans desktop/.`);
  cpSync(from, join(dictee, name));
}

const web = join(repo, 'apps', 'app', 'public');
const icon = json(join(web, 'manifest.json')).icons.find(
  (i) => i.sizes === '512x512' && (i.purpose ?? 'any').split(' ').includes('any'),
);
if (!icon) throw new Error('Aucune icône 512x512 « any » dans le manifeste web.');
mkdirSync(join(desktop, 'build'), { recursive: true });
cpSync(join(web, icon.src), join(desktop, 'build', 'icon.png'));

console.log(`Prêt : export web, dictée locale, règles de vercel.json, icône ${icon.src}.`);
