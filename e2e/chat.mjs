// Parcours réel dans le navigateur : connexion, moteur en ligne, discussion, réponse en direct.
// Variables : BASE_URL, SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_KEY, ENGINE_CMD (commande qui lance le moteur).
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';

import { verifierLargeur } from './debordement.mjs';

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

// Faux micro (onde réelle) et fausse reconnaissance vocale : le navigateur de test n'a pas celle de Google.
/** Attend que le champ contienne exactement `attendu` (le message d'erreur donne la dernière valeur vue). */
async function valeurAttendue(champ, attendu, delai = 10_000) {
  const fin = Date.now() + delai;
  let vu = '';
  while (Date.now() < fin) {
    vu = await champ.inputValue();
    if (vu === attendu) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`Champ : « ${vu} » au lieu de « ${attendu} »`);
}

const browser = await chromium.launch({
  args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
});
const fakeSpeech = () => {
  class FakeRecognition {
    constructor() {
      this.onresult = this.onerror = this.onend = this.onspeechstart = this.onspeechend = null;
    }
    start() {
      const r = (text, isFinal) => Object.assign([{ transcript: text }], { isFinal });
      this.timers = [
        setTimeout(() => this.onspeechstart?.(), 100),
        setTimeout(() => this.onresult?.({ results: [r('bonjour tout', false)] }), 300),
      ];
      this.done = () => this.onresult?.({ results: [r('bonjour tout le monde', true)] });
    }
    stop() {
      this.timers.forEach(clearTimeout);
      setTimeout(() => {
        this.done();
        this.onend?.();
      }, 50);
    }
    abort() {
      this.timers.forEach(clearTimeout);
      setTimeout(() => this.onend?.(), 10);
    }
  }
  // Chromium récent expose aussi la version sans préfixe : on remplace les deux.
  for (const name of ['SpeechRecognition', 'webkitSpeechRecognition']) {
    Object.defineProperty(window, name, { value: FakeRecognition, configurable: true, writable: true });
  }
};
/** Données volontairement longues (noms sans espace, tableau, code) : ce qui élargit une page sur téléphone. */
async function donneesLarges() {
  const moi = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { auth: { persistSession: false } });
  const connexion = await moi.auth.signInWithPassword({ email, password });
  if (connexion.error) throw connexion.error;
  const ajouter = async (table, ligne) => {
    const { data, error } = await moi.from(table).insert(ligne).select('id').single();
    if (error) throw new Error(`${table} : ${error.message}`);
    return data.id;
  };
  const long = 'refonte-complete-de-l-affichage-sur-les-petits-telephones';
  const projet = await ajouter('projects', {
    name: `Projet ${long}`,
    goal: `Vérifier que rien ne déborde : ${long}/${long}`,
    repo_url: `https://github.com/exemple/${long}`,
  });
  const chantier = await ajouter('tasks', {
    project_id: projet,
    title: `Chantier ${long}`,
    prompt: `Corrige ${long}/${long}.`,
  });
  const discussion = await ajouter('chats', { title: `Discussion ${long}` });
  await ajouter('chat_messages', {
    chat_id: discussion,
    role: 'user',
    content: `Regarde https://exemple.fr/${long}/${long}?page=${long}`,
  });
  await ajouter('chat_messages', {
    chat_id: discussion,
    role: 'assistant',
    content: [
      `## Résultat ${long}`,
      '',
      '| Écran | Largeur | Problème trouvé | Correction |',
      '| --- | --- | --- | --- |',
      `| Atelier | 360 | ${long} | ${long} |`,
      '',
      '```bash',
      `npm run build:web -- --dossier=${long}/${long}/${long}`,
      '```',
      '',
      `- chemin \`${long}/${long}\``,
      '',
      'Fin du message large.',
    ].join('\n'),
  });
  return { projet, chantier, discussion };
}

/**
 * Téléphone en 360 px : chaque page doit tenir dans l'écran. Une capture par page. Toutes les pages sont visitées,
 * puis le test échoue avec la liste complète des problèmes.
 */
async function parcoursTelephone() {
  const ids = await donneesLarges();
  const contexte = await browser.newContext({
    viewport: { width: 360, height: 780 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
  });
  const page = await contexte.newPage();
  page.on('pageerror', (e) => console.log('Erreur de page (téléphone) :', e.message));
  await page.addInitScript(fakeSpeech);

  const texte = (t) => page.getByText(t).filter({ visible: true }).first();
  const problemes = [];
  const noter = (nom, e) => problemes.push(e.message.startsWith('Page «') ? e.message : `Page « ${nom} » : ${e.message}`);
  /** `ouvrir` amène sur la page (adresse ou appui). Un échec est noté et le parcours continue. */
  const verifier = async (nom, repere, ouvrir) => {
    try {
      await ouvrir?.();
      await repere.waitFor({ timeout: 30_000 });
      await page.waitForTimeout(800);
      await verifierLargeur(page, nom);
    } catch (e) {
      noter(nom, e);
    }
    await page.screenshot({ path: `${out}mobile-${nom}.png` }).catch((e) => noter(nom, e));
  };
  const visiter = (nom, chemin, repere) => verifier(nom, repere, () => page.goto(`${BASE_URL}${chemin}`));

  await page.goto(BASE_URL);
  await verifier('connexion', page.getByRole('button', { name: 'Se connecter' }));
  await page.getByLabel('E-mail').fill(email);
  await page.getByLabel('Mot de passe').fill(password);
  await page.getByRole('button', { name: 'Se connecter' }).click();
  await verifier('atelier', texte('Toutes les discussions'));

  await visiter('projets', '/projets', texte('Nouveau projet'));
  await visiter('projet', `/projets/${ids.projet}`, texte('Infos du projet'));
  await verifier('projet-infos', texte('Réglages du Master'), () =>
    page.getByRole('button', { name: 'Déplier les infos du projet' }).click(),
  );
  await visiter('chantier', `/projets/tache/${ids.chantier}`, texte('Prompt donné à Claude Code'));
  await visiter('chantier-outils', `/projets/tache/${ids.chantier}/outils`, texte('IA conseillée'));
  await visiter('discussions', '/atelier/discussions', texte('Nouvelle discussion'));
  await visiter('discussion', `/atelier/discussions/${ids.discussion}`, texte('Fin du message large.'));
  await verifier('choix-ia', page.getByRole('radio', { name: 'Gemini' }), () => page.getByRole('button', { name: /^IA : / }).click());
  await visiter('agents', '/agents', texte('Où en est chaque chantier'));
  await visiter('quotas', '/quotas', texte('Chiffres lus dans Claude Code'));
  await visiter('reglages', '/reglages', texte('Mon serveur IA (toujours allumé, gratuit)'));
  await visiter('autorisation', '/oauth/consent', texte('Lien d’autorisation incomplet'));
  await contexte.close();
  if (problemes.length) throw new Error(`Téléphone : ${problemes.length} page(s) en échec.\n${problemes.join('\n')}`);
}

/** Écran d'ouverture : dans le HTML dès le départ, puis effacé, et l'écran de connexion répond aux clics. */
async function verifierOuverture() {
  const html = await (await fetch(BASE_URL)).text();
  if (!html.includes('id="ia-ouverture"')) throw new Error('Écran d’ouverture absent du HTML servi');

  // JavaScript bloqué : on ne voit que la page telle qu'elle arrive, dans les deux thèmes (toujours sombre).
  for (const colorScheme of ['light', 'dark']) {
    const page = await browser.newPage({
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 2,
      colorScheme,
      reducedMotion: 'reduce', // point immobile : captures identiques d'un passage à l'autre
    });
    await page.route('**/*.js', (route) => route.abort());
    await page.goto(BASE_URL);
    await page.locator('#ia-ouverture').waitFor();
    await page.screenshot({ path: `${out}ouverture-${colorScheme}.png` });
    await page.close();
  }

  const page = await browser.newPage();
  const erreurs = [];
  page.on('pageerror', (e) => erreurs.push(e.message));
  page.on('console', (m) => m.type() === 'error' && erreurs.push(m.text()));
  await page.goto(BASE_URL);
  // Moins que les 12 s du filet de sécurité : c'est bien l'app qui l'a effacé.
  await page.locator('#ia-ouverture').waitFor({ state: 'hidden', timeout: 8_000 });
  await page.getByRole('button', { name: /Créer un compte/ }).click({ timeout: 8_000 });
  await page.getByRole('button', { name: 'J’ai déjà un compte' }).waitFor();
  await page.close();
  if (erreurs.length) throw new Error(`Ouverture : erreurs dans la console.\n${erreurs.join('\n')}`);
}

let failed = false;
try {
  await verifierOuverture();
  const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
  page.on('pageerror', (e) => console.log('Erreur de page :', e.message));
  await page.addInitScript(fakeSpeech);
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

  // Dictée : le texte dicté s'ajoute au brouillon sans l'envoyer ; Annuler rend le brouillon d'avant.
  await saisie.fill('Note :');
  await page.getByRole('button', { name: 'Dicter un message' }).click();
  await page.getByRole('button', { name: 'Arrêter la dictée' }).waitFor();
  await valeurAttendue(saisie, 'Note : Bonjour tout');
  await page.waitForTimeout(600);
  await page.screenshot({ path: `${out}3-dictee.png` });
  await page.getByRole('button', { name: 'Arrêter la dictée' }).click();
  await valeurAttendue(saisie, 'Note : Bonjour tout le monde');
  await page.getByRole('button', { name: 'Dicter un message' }).waitFor();
  await page.getByRole('button', { name: 'Dicter un message' }).click();
  await page.getByRole('button', { name: 'Annuler la dictée' }).click();
  await page.waitForTimeout(300);
  const apresAnnulation = await saisie.inputValue();
  if (apresAnnulation !== 'Note : Bonjour tout le monde') throw new Error(`Annuler la dictée : « ${apresAnnulation} »`);
  await saisie.fill('');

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
  await phone.addInitScript(fakeSpeech);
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
  await phone.getByRole('button', { name: 'Dicter un message' }).click();
  await phone.getByRole('button', { name: 'Arrêter la dictée' }).waitFor();
  await phone.waitForTimeout(600);
  await phone.screenshot({ path: `${out}7-telephone-dictee.png` });
  await phone.getByRole('button', { name: 'Arrêter la dictée' }).click();

  await parcoursTelephone();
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
