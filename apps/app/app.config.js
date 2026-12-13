// Complète app.json. Deux ajouts, tous deux fournis par le workflow « Application Android » :
// - ANDROID_VERSION_CODE (= numéro de construction GitHub) : le numéro de version Android. Il augmente à chaque
//   version : Android refuse d'installer une version dont le numéro n'est pas plus grand que celui déjà installé.
// - GOOGLE_SERVICES_FILE : chemin du google-services.json de Firebase (écrit hors du dépôt à partir du secret
//   GitHub GOOGLE_SERVICES_JSON). Sans lui, l'APK se construit quand même, mais sans notifications Android.
// Sans ces variables (web, essais en local), rien ne change.

const fs = require('node:fs');

/** @param {{ config: import('expo/config').ExpoConfig }} args */
module.exports = ({ config }) => {
  let result = config;

  const googleServicesFile = process.env.GOOGLE_SERVICES_FILE;
  if (googleServicesFile && fs.existsSync(googleServicesFile)) {
    result = {
      ...result,
      android: { ...result.android, googleServicesFile },
      // L'app s'en sert pour dire clairement quand Firebase manque dans l'APK.
      extra: { ...result.extra, pushConfigured: true },
    };
  }

  const code = Number.parseInt(process.env.ANDROID_VERSION_CODE ?? '', 10);
  if (!Number.isSafeInteger(code) || code < 1) return result;
  return {
    ...result,
    version: `1.0.${code}`,
    android: { ...result.android, versionCode: code },
    // L'app compare ce numéro à celui de la release « android » pour proposer une mise à jour.
    extra: { ...result.extra, androidVersionCode: code },
  };
};
