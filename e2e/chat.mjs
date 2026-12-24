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
  await visiter('historique', '/projets/historique', texte('Les chantiers terminés arrivent ici'));
  await visiter('chantier', `/projets/tache/${ids.chantier}`, texte('Prompt donné à Claude Code'));
  await visiter('chantier-outils', `/projets/tache/${ids.chantier}/outils`, texte('IA conseillée'));
  await visiter('discussions', '/atelier/discussions', texte('Nouvelle discussion'));
  await visiter('discussion', `/atelier/discussions/${ids.discussion}`, texte('Fin du message large.'));
  await verifier('choix-ia', page.getByRole('radio', { name: 'Gemini' }), () => page.getByRole('button', { name: /^IA : / }).click());
  await visiter('agents', '/agents', texte(/En cours \d+ · File \d+ · Ouverts \d+(?![\d/])/));
  await visiter('quotas', '/quotas', texte('Chiffres lus dans Claude Code'));
  await visiter('reglages', '/reglages', texte('Se déconnecter'));
  for (const [rubrique, repere] of [
    ['serveur', 'Mon serveur IA (toujours allumé, gratuit)'],
    ['modeles', 'Mes IA pour le Master et les chantiers'],
    ['notifications', /te prévient|pas encore disponibles/],
    ['apparence', 'Apparence des agents'],
    ['voix', 'Conversation vocale'],
    ['github', 'GitHub'],
    ['avance', 'Connecteur pour Claude.ai et Claude Code'],
  ]) {
    await visiter(`reglages-${rubrique}`, `/reglages/${rubrique}`, texte(repere));
  }
  await visiter('autorisation', '/oauth/consent', texte('Lien d’autorisation incomplet'));
  await contexte.close();
  if (problemes.length) throw new Error(`Téléphone : ${problemes.length} page(s) en échec.\n${problemes.join('\n')}`);
}

/** Un projet dont le Master attend une réponse, avec une question et des choix longs. */
async function donneesQuestion() {
  const moi = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { auth: { persistSession: false } });
  const connexion = await moi.auth.signInWithPassword({ email, password });
  if (connexion.error) throw connexion.error;
  const ajouter = async (table, ligne) => {
    const { data, error } = await moi.from(table).insert(ligne).select('id').single();
    if (error) throw new Error(`${table} : ${error.message}`);
    return data.id;
  };
  const long = 'refonte-complete-de-l-affichage-sur-les-petits-telephones';
  const question = `Faut-il publier ${long} maintenant ou attendre la semaine prochaine ?`;
  const conseille = `Publier maintenant ${long}`;
  const texte = [
    question,
    `Pourquoi : le chantier ${long} est arrêté tant que tu n’as pas choisi, rien d’autre n’avance.`,
    `- ${conseille} (conseillé)`,
    `- Attendre ${long}/${long}`,
    '- Ne rien publier du tout pour le moment et en reparler',
    '- Je ne sais pas, explique-moi',
  ].join('\n');
  const projet = await ajouter('projects', { name: 'Projet à question' });
  const discussion = await ajouter('chats', { project_id: projet, kind: 'master', title: 'Master · Projet à question' });
  await ajouter('chat_messages', {
    chat_id: discussion,
    role: 'assistant',
    status: 'done',
    content: ['Il me faut ta décision.', '', '```question', JSON.stringify({ texte }), '```'].join('\n'),
    actions: [{ kind: 'question', status: 'done', message: texte }],
  });
  return { projet, question, conseille };
}

/** Question en attente, en 360 px : alertes partout, réponse d'un appui, puis plus d'alerte. */
async function parcoursQuestion() {
  const { question, conseille } = await donneesQuestion();
  const contexte = await browser.newContext({ viewport: { width: 360, height: 780 }, isMobile: true, hasTouch: true });
  const page = await contexte.newPage();
  page.on('pageerror', (e) => console.log('Erreur de page (question) :', e.message));
  await page.goto(BASE_URL);
  await page.getByLabel('E-mail').fill(email);
  await page.getByLabel('Mot de passe').fill(password);
  await page.getByRole('button', { name: 'Se connecter' }).click();

  const visible = (t, options) => page.getByText(t, options).filter({ visible: true }).first();
  const pastille = page.getByLabel('Projets, 1 question attend ta réponse');
  /** Une étape qui échoue dit ce qui manquait, ce que la page montrait, et garde une capture. */
  const etape = async (attendu, action) => {
    try {
      await action();
    } catch (e) {
      const capture = `${out}question-echec.png`;
      await page.screenshot({ path: capture }).catch(() => {});
      const lu = await page
        .evaluate(() => ({
          titre: document.title,
          adresse: location.pathname,
          reperes: [...document.querySelectorAll('[role="group"][aria-label], [aria-label^="Projets,"]')]
            .filter((el) => el.checkVisibility())
            .map((el) => el.getAttribute('aria-label')),
          saisie: [...document.querySelectorAll('textarea')].filter((el) => el.checkVisibility()).map((el) => el.value),
          texte: document.body.innerText.slice(0, 1500),
        }))
        .catch((erreur) => `page illisible : ${erreur.message}`);
      throw new Error(
        `Question, condition non remplie : ${attendu}.\nLu : ${JSON.stringify(lu, null, 2)}\nCapture : ${capture}\n${e.message}`,
      );
    }
  };

  await etape('la carte « Le Master attend ta réponse » dans l’Atelier', () =>
    visible('Le Master attend ta réponse').waitFor({ timeout: 30_000 }),
  );
  await etape('la pastille « 1 » sur l’onglet Projets', () => pastille.waitFor());
  await etape('le titre de l’onglet commence par « (1) »', () => page.waitForFunction(() => document.title.startsWith('(1) ')));
  await page.waitForTimeout(800);
  await etape('l’Atelier tient en 360 px', () => verifierLargeur(page, 'atelier-question'));
  await page.screenshot({ path: `${out}question-atelier.png` });

  await etape('la mention « Attend ta réponse » dans la liste des projets', async () => {
    await pastille.click();
    await visible('Attend ta réponse', { exact: true }).waitFor();
  });
  await etape('la liste des projets tient en 360 px', () => verifierLargeur(page, 'projets-question'));

  const panneau = page.getByRole('group', { name: 'Question du Master en attente' });
  await etape('le bouton « Répondre » de l’Atelier ouvre le projet avec la question épinglée', async () => {
    // L'accueil resté ouvert en arrière-plan a aussi son titre « Atelier » : on touche l'onglet, seul visible.
    await visible('Atelier', { exact: true }).click();
    await page.getByRole('button', { name: 'Répondre', exact: true }).click();
    await panneau.waitFor({ timeout: 30_000 });
  });
  const saisie = page.getByLabel('Ton message', { exact: true }).filter({ visible: true });
  await etape('un brouillon dans la zone de saisie', () => saisie.fill('brouillon gardé'));
  await page.waitForTimeout(800);
  await etape('la conversation avec la question tient en 360 px', () => verifierLargeur(page, 'projet-question'));
  await page.screenshot({ path: `${out}question-panneau.png` });

  // Le choix existe deux fois : dans le panneau épinglé et dans la carte de la conversation (« Question pour toi »).
  const nomChoix = `${conseille} (conseillé)`;
  await etape('la carte de la conversation montre aussi le choix conseillé', () =>
    page
      .getByRole('group', { name: /^Question pour toi/ })
      .getByRole('button', { name: nomChoix, exact: true })
      .filter({ visible: true })
      .first()
      .waitFor({ timeout: 30_000 }),
  );
  await etape('le bouton du choix conseillé du panneau est actif', () =>
    panneau.getByRole('button', { name: nomChoix, exact: true }).click({ timeout: 30_000 }),
  );
  // Le message « Réponse à ta question… » part bien (la vue open_questions le voit : pastille et « Répondu » ci-dessous),
  // mais il n'est plus une bulle : le choix est coché sur la carte de la question.
  const carte = page.getByRole('group', { name: /^Question pour toi/ });
  await etape('la carte marque le choix « Ta réponse : … »', () =>
    carte.getByRole('button', { name: `Ta réponse : ${conseille}`, exact: true }).filter({ visible: true }).first().waitFor({ timeout: 15_000 }),
  );
  await etape('les autres choix de la carte ne sont plus cliquables', async () => {
    // Le rendu pose aria-disabled="true" (et disabled) sur tous les choix une fois la réponse donnée : on lit les deux.
    // La carte change d'état juste après l'appui (envoi, relecture) : on relit jusqu'à ce que TOUT soit juste, au plus 15 s,
    // et l'échec montre la dernière lecture. Rien n'est assoupli : la condition finale est la même qu'avant.
    const lire = () =>
      carte.getByRole('button').evaluateAll((els) =>
        els
          .filter((el) => el.checkVisibility())
          .map((el) => ({
            nom: el.getAttribute('aria-label') || el.textContent || '',
            desactive: el.getAttribute('aria-disabled') === 'true' || el.hasAttribute('disabled') || el.disabled === true,
          })),
      );
    const probleme = (boutons) => {
      const mien = boutons.filter((b) => b.nom === `Ta réponse : ${conseille}`);
      if (mien.length !== 1) return `Attendu un seul bouton « Ta réponse : ${conseille} ».`;
      const autres = boutons.filter((b) => b !== mien[0]);
      if (autres.length < 2) return 'Attendu au moins 2 autres choix.';
      if (autres.some((b) => !b.desactive)) return 'Des choix sont encore cliquables.';
      return null;
    };
    const fin = Date.now() + 15_000;
    let boutons = await lire();
    while (probleme(boutons) && Date.now() < fin) {
      await page.waitForTimeout(100);
      boutons = await lire();
    }
    const erreur = probleme(boutons);
    if (erreur) throw new Error(`${erreur} Boutons de la carte : ${JSON.stringify(boutons, null, 2)}`);
  });
  await etape('la réponse est partie : la carte n’affiche plus « Envoi… »', () =>
    carte.getByText('Envoi…').filter({ visible: true }).first().waitFor({ state: 'hidden', timeout: 15_000 }),
  );
  await etape('le message « Réponse à ta question… » n’est pas une bulle', async () => {
    // Une fois la réponse relue (plus d'« Envoi… »), le vrai message est là : s'il devait faire une bulle, elle y serait.
    const n = await page.getByText(`Réponse à ta question « ${question} »`).count();
    if (n !== 0) throw new Error(`${n} élément(s) affichent encore le message de réponse`);
  });
  await etape('le panneau épinglé disparaît', () => panneau.waitFor({ state: 'hidden' }));
  await etape('la pastille de l’onglet disparaît', () => pastille.waitFor({ state: 'hidden' }));
  await etape('le titre de l’onglet perd son « (1) »', () => page.waitForFunction(() => !document.title.startsWith('(')));
  await etape('la carte de l’historique dit « Répondu »', () => visible('Répondu', { exact: true }).waitFor());
  await etape('le brouillon est gardé', () => valeurAttendue(saisie, 'brouillon gardé'));
  await page.screenshot({ path: `${out}question-repondue.png` });

  await etape('après rechargement, plus de carte dans l’Atelier', async () => {
    // On attend la relecture des questions : sinon la carte serait absente simplement parce que rien n'est arrivé.
    const relecture = page.waitForResponse((r) => r.url().includes('/rest/v1/open_questions') && r.ok());
    await page.goto(BASE_URL);
    await relecture;
    await visible('Toutes les discussions').waitFor({ timeout: 30_000 });
    await page.waitForTimeout(1500);
    if (await page.getByText('Le Master attend ta réponse').count()) throw new Error('La carte de la question est encore là');
  });
  await contexte.close();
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
  // En dernier : les parcours précédents supposent qu'aucune question n'attend.
  await parcoursQuestion();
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
