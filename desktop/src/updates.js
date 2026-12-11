// Mises à jour automatiques : téléchargement en silence, puis une seule question.
// Une erreur (pas de connexion, publication en cours…) est notée et c'est tout.
const { dialog } = require('electron');
const { autoUpdater } = require('electron-updater');

const EVERY = 4 * 60 * 60 * 1000;

function startUpdates(getWindow) {
  autoUpdater.autoDownload = true;
  // « Plus tard » : la nouvelle version s'installe à la fermeture de l'app.
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.disableDifferentialDownload = true;
  autoUpdater.on('error', (error) => console.warn('Mise à jour impossible :', error?.message));

  let asked = null;
  autoUpdater.on('update-downloaded', async ({ version }) => {
    if (asked === version) return;
    asked = version;
    const options = {
      type: 'info',
      title: 'IA Master',
      message: 'Nouvelle version prête',
      detail: `Version ${version}. Redémarrer maintenant ? Sinon, elle s’installera à la fermeture.`,
      buttons: ['Redémarrer maintenant', 'Plus tard'],
      defaultId: 0,
      cancelId: 1,
      noLink: true,
    };
    const win = getWindow();
    const { response } = await (win ? dialog.showMessageBox(win, options) : dialog.showMessageBox(options));
    if (response === 0) autoUpdater.quitAndInstall(true, true);
  });

  const check = () =>
    autoUpdater
      .checkForUpdates()
      .then((result) => result?.downloadPromise)
      .catch(() => {});
  check();
  setInterval(check, EVERY);
}

module.exports = { startUpdates };
