// Vérifie que chaque réécriture de vercel.json pointe vers une page exportée.
// Avec "cleanUrls", Vercel range projets/[id].html sous le chemin projets/[id] :
// une destination qui finit par .html ne trouve rien et donne un 404 au rechargement.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const racine = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const config = JSON.parse(readFileSync(join(racine, 'vercel.json'), 'utf8'));
const dist = join(racine, config.outputDirectory ?? 'apps/app/dist');
const erreurs = [];

for (const { source, destination } of config.rewrites ?? []) {
  if (/^https?:/.test(destination)) continue;
  if (config.cleanUrls && destination.endsWith('.html')) {
    erreurs.push(`${source} → ${destination} : retirer « .html » (cleanUrls actif)`);
    continue;
  }
  const fichier = join(dist, destination.endsWith('.html') ? destination : `${destination}.html`);
  if (!existsSync(fichier)) erreurs.push(`${source} → ${destination} : page absente de l'export`);
}

if (erreurs.length) {
  console.error('Réécritures Vercel invalides :\n- ' + erreurs.join('\n- '));
  process.exit(1);
}
console.log(`Réécritures Vercel : ${config.rewrites?.length ?? 0} vérifiées.`);
