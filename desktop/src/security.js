// Ce que la fenêtre a le droit de faire : rester dans l'app, ouvrir des liens sûrs dehors, le presse-papiers.
const APP_SCHEME = 'app';
const APP_HOST = 'ia-master';
const APP_URL = `${APP_SCHEME}://${APP_HOST}/`;

const PERMISSIONS = new Set(['clipboard-read', 'clipboard-sanitized-write']);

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
