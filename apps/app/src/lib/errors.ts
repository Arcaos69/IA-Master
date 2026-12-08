/**
 * Transforme n'importe quelle erreur (Error, erreur Supabase qui est un simple objet,
 * texte…) en message lisible en français.
 */
export function errorMessage(e: unknown): string {
  if (typeof e === 'string') return e;
  const err = (e ?? {}) as { message?: unknown; code?: unknown; details?: unknown; hint?: unknown };
  const message = typeof err.message === 'string' ? err.message : '';
  const code = typeof err.code === 'string' ? err.code : '';

  if (code === '42501' || /permission denied/i.test(message)) {
    return "Accès refusé par la base de données. Les droits des tables ne sont pas encore installés : relance le déploiement Supabase.";
  }
  if (code === 'PGRST205' || code === '42P01' || /could not find the table|does not exist/i.test(message)) {
    return "Les tables n'existent pas encore dans Supabase : le déploiement de la base n'a pas été fait.";
  }
  if (/failed to fetch|network/i.test(message)) {
    return 'Impossible de joindre le serveur. Vérifie ta connexion puis réessaie.';
  }
  if (message) return code ? `${message} (code ${code})` : message;
  try {
    return JSON.stringify(e);
  } catch {
    return 'Erreur inconnue.';
  }
}
