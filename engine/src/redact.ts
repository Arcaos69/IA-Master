// Masquage des jetons GitHub dans tout texte qui peut finir dans un journal, un message d'erreur ou un contexte d'IA.
// Le moteur ne reçoit jamais le jeton GitHub d'Antoine (il reste dans Vault, côté fonction « github »), mais il manipule
// l'adresse temporaire d'une archive (…?token=…) : elle ne doit apparaître nulle part non plus.

const MASK = '***';

const RULES: [RegExp, string][] = [
  // Jetons GitHub : gho_ (OAuth), ghp_ (classique), ghu_/ghs_/ghr_ (applications), github_pat_ (à portée fine).
  [/\b(?:gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{20,})\b/g, MASK],
  // Jetons OAuth / clés Anthropic (sk-ant-oat01-…, sk-ant-ort01-…, sk-ant-api03-…).
  [/\bsk-ant-[A-Za-z0-9_-]{10,}/g, MASK],
  // Clés des IA gratuites : Groq (gsk_…) et OpenRouter (sk-or-…).
  [/\bgsk_[A-Za-z0-9]{16,}/g, MASK],
  [/\bsk-or-[A-Za-z0-9_-]{10,}/g, MASK],
  // Adresse temporaire de téléchargement : tout le lien, pas seulement son jeton.
  [/https?:\/\/codeload\.github\.com\/[^\s'"<>)\]]*/gi, 'https://codeload.github.com/…'],
  // Paramètres d'adresse qui portent un secret.
  [/([?&;](?:token|access_token|refresh_token|client_secret|code|signature|sig)=)[^&\s'"<>)\]]+/gi, `$1${MASK}`],
  // En-têtes d'autorisation, avec ou sans guillemets.
  [/(authorization["']?\s*[:=]\s*["']?(?:bearer|token|basic)?\s*)[^\s"',;]+/gi, `$1${MASK}`],
  // Identifiants dans une adresse : https://utilisateur:secret@hôte
  [/(https?:\/\/)[^\s/@:]+(?::[^\s/@]*)?@/gi, `$1${MASK}@`],
  // En-tête « Basic » de git : base64 de « x-access-token:<jeton> » (commence toujours par ces caractères).
  [/eC1hY2Nlc3MtdG9rZW46[A-Za-z0-9+/=]*/g, MASK],
  [/x-access-token:[^\s'"@]+/gi, `x-access-token:${MASK}`],
];

/** Texte sans jeton ni adresse temporaire. */
export function redact(text: string): string {
  let out = text;
  for (const [re, replacement] of RULES) out = out.replace(re, replacement);
  return out;
}

/** Masque seulement les secrets exacts qu'on vient de manipuler (le jeton, sa forme en base64), où qu'ils soient. */
export function maskSecrets(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const secret of secrets) {
    if (secret.length >= 6) out = out.split(secret).join(MASK);
  }
  return out;
}

/** Comme `redact`, et en plus : les secrets exacts connus sont masqués même sous une forme que les règles ne reconnaîtraient pas. */
export function redactSecrets(text: string, secrets: readonly string[]): string {
  return redact(maskSecrets(text, secrets));
}

/** Message lisible d'une erreur quelconque, masqué. */
export function safeError(e: unknown, max = 300): string {
  const raw = e instanceof Error ? e.message : String(e);
  return redact(raw).replace(/\s+/g, ' ').trim().slice(0, max);
}
