// Seule chose que la page connaît de l'application PC : sa version.
const { contextBridge } = require('electron');

const PREFIX = '--ia-master-version=';
const version = process.argv.find((a) => a.startsWith(PREFIX))?.slice(PREFIX.length) ?? '';

contextBridge.exposeInMainWorld('iaMasterBureau', { version });
