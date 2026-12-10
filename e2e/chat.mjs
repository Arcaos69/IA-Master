// Parcours réel dans le navigateur : connexion, moteur en ligne, discussion, réponse en direct.
// Variables : BASE_URL, SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_KEY, ENGINE_CMD (commande qui lance le moteur).
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const { createClient } = require('@supabase/supabase-js');

const { BASE_URL = 'http://localhost:4173', SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_KEY } = process.env;
const out = new URL('./captures/', import.meta.url).pathname;
mkdirSync(out, { recursive: true });

const email = `antoine.ui+${Date.now()}@example.com`;
const password = 'mot-de-passe-ui';
const admin = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY, { auth: { persistSession: false } });
const created = await admin.auth.admin.createUser({ email, password, email_confirm: true });
if (created.error) throw created.error;

// Le moteur (avec de faux outils) tourne pendant tout le parcours.
const engine = spawn('deno', ['run', '--allow-all', 'test/e2e-engine.ts'], {
  cwd: new URL('../engine/', import.meta.url).pathname,
  env: { ...process.env, IA_MASTER_E2E_EMAIL: email, IA_MASTER_E2E_PASSWORD: password },
  stdio: ['ignore', 'inherit', 'inherit'],
});

const browser = await chromium.launch();
let failed = false;
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
  page.on('pageerror', (e) => console.log('Erreur de page :', e.message));
  await page.goto(BASE_URL);
  await page.getByLabel('E-mail').fill(email);
  await page.getByLabel('Mot de passe').fill(password);
  await page.getByRole('button', { name: 'Se connecter' }).click();
  await page.getByText('Atelier', { exact: true }).first().waitFor();
  await page.screenshot({ path: `${out}0-atelier.png` });

  await page.getByText('Toutes les discussions', { exact: true }).click();
  // L'accueil, resté ouvert en arrière-plan, affiche aussi « en ligne » : on ne regarde que l'écran visible.
  await page.getByText('en ligne', { exact: true }).filter({ visible: true }).first().waitFor({ timeout: 30_000 });
  await page.screenshot({ path: `${out}1-discussions.png` });

  await page.getByRole('button', { name: 'Nouvelle discussion', exact: true }).click();
  // « exact » : le bouton « Copier ton message » contient aussi « ton message ».
  const saisie = page.getByLabel('Ton message', { exact: true });
  await saisie.waitFor();
  await page.getByRole('button', { name: /^IA : Claude 1/ }).waitFor();
  await saisie.fill('Bonjour');
  await saisie.press('Enter');
  await page.getByText('Bonjour !', { exact: true }).waitFor({ timeout: 30_000 });
  await page.screenshot({ path: `${out}2-reponse.png` });

  // Changement d'IA : Gemini.
  await page.getByRole('button', { name: /^IA : / }).click();
  await page.screenshot({ path: `${out}3-choix-ia.png` });
  await page.getByRole('radio', { name: 'Gemini' }).click();
  await saisie.fill('Et toi Gemini ?');
  await page.getByRole('button', { name: 'Envoyer' }).click();
  await page.getByText('Salut Antoine', { exact: true }).waitFor({ timeout: 30_000 });
  await page.screenshot({ path: `${out}3-gemini.png` });

  // Rechargement : l'historique est conservé.
  await page.reload();
  await page.getByText('Salut Antoine', { exact: true }).waitFor({ timeout: 15_000 });

  await page.getByText('Réglages', { exact: true }).first().click();
  await page.getByText('Mon PC (facultatif)').waitFor();
  await page.getByText('Mon serveur IA (toujours allumé, gratuit)').waitFor();
  await page.getByRole('button', { name: 'Créer mon script' }).click();
  await page.getByRole('button', { name: 'Copier le script' }).waitFor({ timeout: 15_000 });
  await page.screenshot({ path: `${out}4-reglages.png`, fullPage: true });

  const phone = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
  await phone.goto(BASE_URL);
  await phone.getByLabel('E-mail').fill(email);
  await phone.getByLabel('Mot de passe').fill(password);
  await phone.getByRole('button', { name: 'Se connecter' }).click();
  // L'accueil propose de reprendre la dernière discussion.
  await phone.getByText('Reprendre', { exact: true }).waitFor();
  await phone.screenshot({ path: `${out}5-telephone-atelier.png` });
  await phone.getByText('Bonjour', { exact: true }).first().click();
  await phone.getByText('Salut Antoine', { exact: true }).waitFor({ timeout: 15_000 });
  await phone.screenshot({ path: `${out}6-telephone.png` });
  console.log('Parcours navigateur réussi.');
} catch (e) {
  failed = true;
  console.error('Échec du parcours :', e);
  const pages = browser.contexts().flatMap((c) => c.pages());
  for (const [i, p] of pages.entries()) await p.screenshot({ path: `${out}echec-${i}.png` }).catch(() => {});
} finally {
  await browser.close();
  engine.kill('SIGINT');
}
process.exit(failed ? 1 : 0);
