// Échange d'un code d'appairage contre une connexion pour le moteur (serveur dans le cloud).
// Le code (créé dans l'app, à usage unique) identifie Antoine ; on lui renvoie un jeton de
// connexion à usage unique (lien magique non envoyé par e-mail) que le moteur valide lui-même.

export type PairAdmin = {
  consume(code: string): Promise<string | null>;
  /** Suivi d'installation : true si le code est connu. */
  report(code: string, text: string): Promise<boolean>;
  emailOf(userId: string): Promise<string | null>;
  magicLinkHash(email: string): Promise<string | null>;
};

export type PairResult = { status: number; body: Record<string, unknown> };

export async function pairEngine(admin: PairAdmin, body: unknown): Promise<PairResult> {
  const code = typeof (body as { code?: unknown })?.code === 'string' ? (body as { code: string }).code.trim() : '';
  if (!/^[0-9a-f]{48}$/.test(code)) return { status: 400, body: { error: 'Code d’appairage invalide.' } };
  // Message de suivi de l'installation (avant appairage) : enregistré, sans connexion.
  const report = (body as { report?: unknown })?.report;
  if (typeof report === 'string') {
    const known = await admin.report(code, report.slice(0, 4000));
    return { status: known ? 200 : 404, body: { ok: known } };
  }
  const owner = await admin.consume(code);
  if (!owner) return { status: 403, body: { error: 'Code d’appairage inconnu, expiré ou déjà utilisé. Crée-en un nouveau dans IA Master.' } };
  const email = await admin.emailOf(owner);
  if (!email) return { status: 500, body: { error: 'Compte introuvable.' } };
  const tokenHash = await admin.magicLinkHash(email);
  if (!tokenHash) return { status: 500, body: { error: 'Connexion impossible pour le moment.' } };
  return { status: 200, body: { email, token_hash: tokenHash } };
}
