// Ce que la page connaît de l'application PC : sa version, et une seule action : remettre la fenêtre au premier plan
// (au clic sur une notification). Aucun accès à Electron ni à Node n'est exposé.
const { contextBridge, ipcRenderer } = require('electron');

const PREFIX = '--ia-master-version=';
const version = process.argv.find((a) => a.startsWith(PREFIX))?.slice(PREFIX.length) ?? '';

contextBridge.exposeInMainWorld('iaMasterBureau', {
  version,
  focusWindow: () => ipcRenderer.invoke('ia-master:focus-window'),
});
