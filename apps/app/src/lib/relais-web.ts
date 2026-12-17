// Relais pour les réseaux (au travail, par exemple) qui bloquent l'adresse du serveur Supabase (<ip>.sslip.io)
// mais laissent passer d'autres sites. Sur le site en ligne seulement (*.vercel.app), si l'appel direct échoue faute
// de réseau, l'app essaie dans l'ordre :
//   1. le Worker Cloudflare (workers.dev), qui relaie tout, temps réel (websocket) compris ;
//   2. https://<site>/supabase/..., que Vercel renvoie vers le serveur (voir vercel.json), sans temps réel.
// Le relais qui marche est retenu pour ce navigateur. Le temps réel ne passe par le Worker qu'au chargement
// suivant de la page (l'adresse du client Supabase est choisie au démarrage).

const RELAIS_CLOUDFLARE = 'https://ia-master.ilearn-money376.workers.dev';
const CLE = 'ia-master-relais-supabase';
const ETAPES = ['direct', 'cloudflare', 'vercel'] as const;
type Etape = (typeof ETAPES)[number];

function relaisDisponible(): boolean {
  return typeof location !== 'undefined' && location.hostname.endsWith('.vercel.app');
}

function lireEtape(): Etape {
  try {
    const v = relaisDisponible() ? localStorage.getItem(CLE) : null;
    return v === 'cloudflare' || v === 'vercel' ? v : 'direct';
  } catch {
    return 'direct'; // localStorage absent (rendu statique).
  }
}

let etape: Etape = lireEtape();
let base = '';

function adresse(e: Etape, direct: string): string {
  if (e === 'cloudflare') return RELAIS_CLOUDFLARE;
  if (e === 'vercel') return `${location.origin}/supabase`;
  return direct;
}

/** Adresse à donner au client Supabase : le Worker si ce navigateur en a eu besoin, sinon le serveur. */
export function adresseSupabase(direct: string): string {
  return etape === 'direct' ? direct : RELAIS_CLOUDFLARE;
}

/** Vrai quand les appels passent par un relais sans temps réel (l'app relit alors plus souvent). */
export function relaisActif(): boolean {
  return etape === 'vercel' || (etape === 'cloudflare' && base !== RELAIS_CLOUDFLARE);
}

/** fetch qui passe au relais suivant quand l'adresse en cours est injoignable depuis ce réseau. */
export function fetchAvecRelais(urlClient: string, direct: string): typeof fetch {
  base = urlClient.replace(/\/+$/, '');
  const serveur = direct.replace(/\/+$/, '');
  return async (input, init) => {
    const href = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (!relaisDisponible() || !href.startsWith(base)) return fetch(input, init);
    const chemin = href.slice(base.length);
    for (;;) {
      const url = `${adresse(etape, serveur)}${chemin}`;
      try {
        return typeof input === 'string' || input instanceof URL
          ? await fetch(url, init)
          : await fetch(new Request(url, input), init);
      } catch (e) {
        // TypeError = réseau (adresse bloquée, DNS…) ; une annulation volontaire reste une erreur.
        const suivante = ETAPES[ETAPES.indexOf(etape) + 1];
        if (!(e instanceof TypeError) || init?.signal?.aborted || !suivante) throw e;
        etape = suivante;
        try {
          localStorage.setItem(CLE, etape);
        } catch {
          // pas grave : on recommencera la recherche au prochain chargement.
        }
      }
    }
  };
}
