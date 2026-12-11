// Mode essai (« --essai » ou IA_MASTER_ESSAI=1), pour la CI : l'app installée vérifie qu'elle affiche
// l'écran de connexion, qu'un rechargement sur une page interne marche, puis sort (0 = réussi).
const { appendFileSync, mkdirSync, writeFileSync } = require('node:fs');
const { join, resolve } = require('node:path');

const { APP_URL } = require('./security');

const TIMEOUT = 90_000;
// Le bouton est là ET l'écran d'ouverture (app/+html.tsx) s'est effacé : l'app a vraiment démarré.
const SIGN_IN = `[...document.querySelectorAll('button,[role="button"]')].some((b) => b.textContent.trim() === 'Se connecter')
  && document.getElementById('ia-ouverture')?.classList.contains('ia-fini') !== false`;

const pause = (ms) => new Promise((done) => setTimeout(done, ms));

async function until(wc, code, what, ms = 30_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    // Pendant un chargement, le script peut échouer : on réessaie.
    if (await wc.executeJavaScript(code).catch(() => false)) return;
    await pause(250);
  }
  throw new Error(`Attente dépassée : ${what}`);
}

function check(condition, what) {
  if (!condition) throw new Error(what);
}

function runEssai({ app, win }) {
  const out = resolve(process.env.IA_MASTER_ESSAI_SORTIE ?? join(app.getPath('userData'), 'essai'));
  mkdirSync(out, { recursive: true });
  const log = (line) => {
    console.log(line);
    appendFileSync(join(out, 'essai.log'), `${line}\n`);
  };
  const finish = (code) => app.exit(code);
  setTimeout(() => {
    log('ÉCHEC : délai global dépassé');
    finish(1);
  }, TIMEOUT);

  const wc = win.webContents;
  wc.on('console-message', (event) => log(`[page ${event.level}] ${event.message}`));
  wc.on('render-process-gone', (_event, details) => {
    log(`ÉCHEC : la page a planté (${details.reason})`);
    finish(1);
  });

  const run = async () => {
    await until(wc, SIGN_IN, 'écran de connexion');
    log('✓ Écran de connexion affiché');

    const page = await wc.executeJavaScript(
      `({ version: window.iaMasterBureau?.version, node: typeof process !== 'undefined' && Boolean(process.versions?.node) })`,
    );
    check(page.version === app.getVersion(), `Version exposée à la page : ${page.version}`);
    check(page.node === false, 'La page a accès à Node');
    log(`✓ Version ${page.version}, pas d'accès à Node`);

    const memory = await wc.executeJavaScript(`localStorage.getItem('essai-memoire')`);
    if (process.env.IA_MASTER_ESSAI_ATTEND_MEMOIRE === '1') {
      check(memory === 'oui', 'localStorage perdu depuis le lancement précédent');
      log('✓ localStorage conservé depuis le lancement précédent');
    }
    await wc.executeJavaScript(`localStorage.setItem('essai-memoire', 'oui')`);

    await pause(1000); // fin du fondu de l'écran d'ouverture
    writeFileSync(join(out, 'essai-connexion.png'), (await wc.capturePage()).toPNG());
    log('✓ Capture enregistrée');

    await win.loadURL(`${APP_URL}projets/abc`);
    await until(wc, SIGN_IN, 'page /projets/abc');
    await new Promise((done) => {
      wc.once('did-finish-load', done);
      wc.reload();
    });
    await until(wc, `location.pathname === '/projets/abc' && ${SIGN_IN}`, 'rechargement de /projets/abc');
    const status = await wc.executeJavaScript(`fetch('/projets/abc').then((r) => r.status)`);
    check(status === 200, `/projets/abc répond ${status}`);
    log('✓ Rechargement sur /projets/abc');

    await win.loadURL(`${APP_URL}discussions/abc`).catch(() => {});
    await until(wc, `location.pathname === '/atelier/discussions/abc' && ${SIGN_IN}`, 'redirection de /discussions/abc');
    log('✓ Redirection de vercel.json appliquée');

    wc.session.flushStorageData();
    await pause(1500);
  };

  run().then(
    () => {
      log('RÉUSSI');
      finish(0);
    },
    (error) => {
      log(`ÉCHEC : ${error.message}`);
      finish(1);
    },
  );
}

module.exports = { runEssai };
