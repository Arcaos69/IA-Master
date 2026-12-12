// Mises à jour de l'application Android : le fichier version.json de la release « android » annonce
// la dernière version construite ; l'app installée la compare à la sienne.

/** Contenu de version.json, écrit par le workflow « Application Android ». */
export type AndroidRelease = {
  /** Numéro de construction (versionCode Android) : il augmente à chaque version. */
  versionCode: number;
  /** Version lisible, par exemple « 1.0.42 ». */
  version: string;
  /** Date de construction (ISO 8601). */
  date: string;
};

/** Lit le contenu de version.json ; renvoie null s'il est absent, illisible ou incohérent. */
export function parseAndroidRelease(data: unknown): AndroidRelease | null {
  if (typeof data !== 'object' || data === null) return null;
  const d = data as Record<string, unknown>;
  const code = typeof d.versionCode === 'string' && /^\d+$/.test(d.versionCode) ? Number(d.versionCode) : d.versionCode;
  if (typeof code !== 'number' || !Number.isSafeInteger(code) || code < 1) return null;
  return {
    versionCode: code,
    version: typeof d.version === 'string' ? d.version : String(code),
    date: typeof d.date === 'string' ? d.date : '',
  };
}

/**
 * Vrai si la version annoncée est plus récente que celle installée.
 * Sans numéro installé valide (app lancée hors APK, numéro inconnu), ne propose rien : mieux vaut se taire que
 * proposer une « mise à jour » à tort.
 */
export function isAndroidUpdateAvailable(installedCode: number | null | undefined, latest: AndroidRelease | null): boolean {
  if (latest === null) return false;
  if (typeof installedCode !== 'number' || !Number.isSafeInteger(installedCode) || installedCode < 1) return false;
  return latest.versionCode > installedCode;
}
