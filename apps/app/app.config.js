// Complète app.json. Seul ajout : le numéro de version Android, fixé par le workflow « Application Android »
// (ANDROID_VERSION_CODE = numéro de construction GitHub). Il augmente à chaque version : Android refuse
// d'installer une version dont le numéro n'est pas plus grand que celui déjà installé.
// Sans cette variable (web, essais en local), rien ne change.

/** @param {{ config: import('expo/config').ExpoConfig }} args */
module.exports = ({ config }) => {
  const code = Number.parseInt(process.env.ANDROID_VERSION_CODE ?? '', 10);
  if (!Number.isSafeInteger(code) || code < 1) return config;
  return {
    ...config,
    version: `1.0.${code}`,
    android: { ...config.android, versionCode: code },
    // L'app compare ce numéro à celui de la release « android » pour proposer une mise à jour.
    extra: { ...config.extra, androidVersionCode: code },
  };
};
