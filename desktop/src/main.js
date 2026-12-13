// Application PC d'IA Master : l'export web embarqué, servi sur app://ia-master/ dans sa propre fenêtre.
const { app, BrowserWindow, ipcMain, Menu, protocol, screen, session, shell } = require('electron');
const { mkdtempSync, readFileSync, statSync, writeFileSync } = require('node:fs');
const { readFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');

const { runEssai } = require('./essai');
const { applicationMenu, contextMenu } = require('./menus');
const { mimeType, resolveRequest } = require('./routes');
const { APP_HOST, APP_SCHEME, APP_URL, isAppUrl, isExternalUrl, isPermissionAllowed } = require('./security');
const { startUpdates } = require('./updates');
const { windowBounds } = require('./window-state');

const essai = process.argv.includes('--essai') || process.env.IA_MASTER_ESSAI === '1';

// Identique à « appId » dans package.json : Windows relie ainsi la fenêtre à ses raccourcis.
app.setAppUserModelId('com.arcaos69.iamaster');
// Dossier à part : « %APPDATA%\IA Master » appartient déjà au moteur. localStorage (la session) vit ici
// et survit aux mises à jour comme à la réinstallation.
app.setPath(
  'userData',
  essai
    ? resolve(process.env.IA_MASTER_ESSAI_PROFIL ?? mkdtempSync(join(tmpdir(), 'ia-master-essai-')))
    : join(app.getPath('appData'), 'IA Master Bureau'),
);

// Adresse standard et sécurisée (localStorage, fetch). Sans « allowServiceWorkers » : pas de service worker.
protocol.registerSchemesAsPrivileged([
  { scheme: APP_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

let win = null;

function serveWeb() {
  const resources = app.isPackaged ? process.resourcesPath : join(__dirname, '..', 'ressources');
  const root = join(resources, 'web');
  const config = JSON.parse(readFileSync(join(resources, 'routes.json'), 'utf8'));
  const isFile = (file) => statSync(file, { throwIfNoEntry: false })?.isFile() === true;

  protocol.handle(APP_SCHEME, async (request) => {
    const url = new URL(request.url);
    if (url.host !== APP_HOST) return new Response('introuvable', { status: 404 });
    const result = resolveRequest(config, root, url.pathname, isFile);
    if (result.location) {
      return new Response(null, {
        status: result.status,
        headers: { location: new URL(result.location + url.search, APP_URL).href },
      });
    }
    if (!result.file) return new Response('introuvable', { status: result.status });
    return new Response(await readFile(result.file), {
      status: result.status,
      headers: {
        'content-type': mimeType(result.file),
        'cache-control': 'no-cache',
        'x-content-type-options': 'nosniff',
        'content-security-policy': "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'; worker-src 'self'; object-src 'none'; base-uri 'self'",
      },
    });
  });
}

function openOutside(url) {
  if (isExternalUrl(url)) shell.openExternal(url).catch(() => {});
}

// La fenêtre ne quitte jamais l'app et n'en ouvre pas d'autre : les liens partent dans le navigateur.
app.on('web-contents-created', (_event, contents) => {
  contents.setWindowOpenHandler(({ url }) => {
    openOutside(url);
    return { action: 'deny' };
  });
  const guard = (event) => {
    if (isAppUrl(event.url)) return;
    event.preventDefault();
    openOutside(event.url);
  };
  contents.on('will-navigate', guard);
  contents.on('will-redirect', guard);
  contents.on('will-attach-webview', (event) => event.preventDefault());
  contents.on('context-menu', (_e, params) => {
    const template = contextMenu(params);
    if (template.length) Menu.buildFromTemplate(template).popup();
  });
});

function createWindow() {
  const stateFile = join(app.getPath('userData'), 'fenetre.json');
  let saved = null;
  try {
    saved = JSON.parse(readFileSync(stateFile, 'utf8'));
  } catch {
    // Premier lancement ou fichier abîmé : taille par défaut.
  }
  const primary = screen.getPrimaryDisplay();
  const others = screen.getAllDisplays().filter((d) => d.id !== primary.id);
  const { maximized, ...bounds } = windowBounds(
    saved,
    [primary, ...others].map((d) => d.workArea),
  );

  win = new BrowserWindow({
    ...bounds,
    title: 'IA Master',
    backgroundColor: '#16140F',
    show: false,
    webPreferences: {
      preload: join(__dirname, 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      additionalArguments: [`--ia-master-version=${app.getVersion()}`],
    },
  });
  win.setMenuBarVisibility(false);
  win.on('page-title-updated', (event) => event.preventDefault());

  // Affichée seulement quand la première image est prête (pas d'éclair blanc), avec un filet de secours.
  let shown = false;
  const show = () => {
    if (shown || !win) return;
    shown = true;
    if (maximized) win.maximize();
    win.show();
  };
  win.once('ready-to-show', show);
  setTimeout(show, 8000);

  win.on('close', () => {
    try {
      writeFileSync(stateFile, JSON.stringify({ ...win.getNormalBounds(), maximized: win.isMaximized() }));
    } catch {
      // Tant pis : la prochaine fois, taille par défaut.
    }
  });
  win.on('closed', () => (win = null));
  win.loadURL(APP_URL).catch((error) => console.warn('Chargement :', error.message));
}

/** Remet la fenêtre au premier plan (réduite ou cachée derrière une autre). */
function focusWindow() {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

if (!app.requestSingleInstanceLock()) {
  // Déjà ouverte : l'autre instance passe devant. En essai, c'est un échec.
  app.exit(essai ? 2 : 0);
} else {
  app.on('second-instance', focusWindow);
  // Clic sur une notification : la page demande de remettre la fenêtre au premier plan (seulement la nôtre,
  // et seulement depuis une page de l'app).
  ipcMain.handle('ia-master:focus-window', (event) => {
    if (!win || event.sender !== win.webContents || !isAppUrl(event.senderFrame?.url ?? '')) return false;
    focusWindow();
    return true;
  });
  app.on('window-all-closed', () => app.quit());

  app.whenReady().then(() => {
    serveWeb();
    session.defaultSession.setPermissionRequestHandler((_wc, permission, callback, details) =>
      callback(isPermissionAllowed(permission, details.requestingUrl, details)),
    );
    // Vérification : Electron donne `mediaType` (« audio », « video » ou « unknown »), seul « audio » passe.
    session.defaultSession.setPermissionCheckHandler((_wc, permission, origin, details) =>
      isPermissionAllowed(permission, origin, details),
    );
    Menu.setApplicationMenu(Menu.buildFromTemplate(applicationMenu()));
    createWindow();
    if (essai) runEssai({ app, win });
    else if (app.isPackaged) startUpdates(() => win);
  });
}
