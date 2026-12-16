// Génère un script d'installation de test et en extrait les fichiers (vérification CI sur Ubuntu et Oracle Linux).
import { buildCloudInit } from '../packages/core/src/server-setup.ts';
import { parse } from 'jsr:@std/yaml@1';

const out = Deno.args[0] ?? '/tmp/serveur';
const prodUrl = Deno.env.get('SUPABASE_PROD_URL');
if (!prodUrl) throw new Error('SUPABASE_PROD_URL manquant (secret IA_MASTER_SUPABASE_URL).');
const y = buildCloudInit({
  // Adresse du Supabase de production (serveur Oracle), d'où le script télécharge le moteur.
  supabaseUrl: prodUrl,
  pairingCode: '0'.repeat(48),
  keyringPassword: 'TrousseauDeTest2345678',
  publishableKey: 'sb_publishable_test_ci_sans_effet',
  claudeAccounts: 1,
  gemini: true,
  name: 'Test CI',
});
const doc = parse(y) as { write_files: { path: string; content: string }[] };
Deno.mkdirSync(out, { recursive: true });
for (const f of doc.write_files) Deno.writeTextFileSync(`${out}/${f.path.split('/').pop()}`, f.content);
console.log(`Fichiers extraits dans ${out}`);
