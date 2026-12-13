// Refuse les jetons émis à un client OAuth tiers : seule la fonction « mcp » les accepte.
// Les jetons du serveur OAuth de Supabase portent une claim `client_id` que les sessions normales n'ont pas.

/** Vrai si les claims du jeton contiennent un `client_id` non vide. Sûr avec n'importe quelle valeur. */
export function isThirdPartyOAuthToken(claims: unknown): boolean {
  if (typeof claims !== 'object' || claims === null) return false;
  const clientId = (claims as Record<string, unknown>).client_id;
  return typeof clientId === 'string' && clientId.trim() !== '';
}

/** Réponse 403 à renvoyer pour un jeton OAuth tiers, ou null si l'appel peut continuer. */
export function refuseThirdPartyOAuth(ctx: { claims?: unknown; userClaims?: unknown }): Response | null {
  if (!isThirdPartyOAuthToken(ctx.claims) && !isThirdPartyOAuthToken(ctx.userClaims)) return null;
  return Response.json({ error: 'Cet accès n’est pas autorisé pour cette application' }, { status: 403 });
}
