// Ce que la fenêtre a le droit de faire : rester dans l'app, ouvrir des liens sûrs dehors, le presse-papiers.
const APP_SCHEME = 'app';
const APP_HOST = 'ia-master';
const APP_URL = `${APP_SCHEME}://${APP_HOST}/`;

// « notifications » : les notifications Windows de l'app (API web Notification), pour la seule origine de l'app.
const PERMISSIONS = new Set(['clipboard-read', 'clipboard-sanitized-write', 'notifications']);

function parse(url) {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

function isAppUrl(url) {
  const u = parse(url);
  return u?.protocol === `${APP_SCHEME}:` && u.host === APP_HOST;
}

/** Seuls https et mailto partent vers le navigateur ou la messagerie du PC. */
function isExternalUrl(url) {
  const u = parse(url);
  return u?.protocol === 'https:' || u?.protocol === 'mailto:';
}

const isPermissionAllowed = (permission, url) => PERMISSIONS.has(permission) && isAppUrl(url);

module.exports = { APP_SCHEME, APP_HOST, APP_URL, isAppUrl, isExternalUrl, isPermissionAllowed };
