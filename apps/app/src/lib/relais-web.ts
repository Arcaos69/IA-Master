// Relais par Vercel : certains réseaux (au travail, par exemple) bloquent l'adresse du serveur Supabase
// (<ip>.sslip.io) mais laissent passer le site. Sur le site en ligne, si l'appel direct échoue faute de réseau,
// on repasse par https://<site>/supabase/..., que Vercel renvoie vers le serveur (voir vercel.json).
// Le temps réel (websocket) ne passe pas par ce relais : l'app retombe alors sur ses relectures régulières.

const CLE = 'ia-master-relais-supabase';

function relaisDisponible(): boolean {
  return typeof location !== 'undefined' && location.hostname.endsWith('.vercel.app');
}

let parRelais = false;
try {
  parRelais = relaisDisponible() && sessionStorage.getItem(CLE) === '1';
} catch {
  // sessionStorage absent (rendu statique) : appel direct.
}

/** Vrai quand ce navigateur passe par le relais (donc sans temps réel). */
export function relaisActif(): boolean {
  return parRelais;
}

/** fetch qui bascule sur le relais Vercel quand l'adresse du serveur est injoignable depuis ce réseau. */
export function fetchAvecRelais(base: string): typeof fetch {
  const racine = base.replace(/\/+$/, '');
  return async (input, init) => {
    const href = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (!relaisDisponible() || !href.startsWith(racine)) return fetch(input, init);
    if (!parRelais) {
      try {
        return await fetch(input, init);
      } catch (e) {
        // TypeError = réseau (adresse bloquée, DNS…) ; une annulation volontaire reste une erreur.
        if (!(e instanceof TypeError) || init?.signal?.aborted) throw e;
        parRelais = true;
        try {
          sessionStorage.setItem(CLE, '1');
        } catch {
          // pas grave : on retentera en direct au prochain chargement.
        }
      }
    }
    const relais = `${location.origin}/supabase${href.slice(racine.length)}`;
    return typeof input === 'string' || input instanceof URL ? fetch(relais, init) : fetch(new Request(relais, input), init);
  };
}
