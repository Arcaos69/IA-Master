// Écoute de la conversation vocale (texte reconnu en direct) : quand envoyer la phrase, comment assembler les segments
// du service de reconnaissance, et quand fermer l'écran. Fonctions pures : le micro et les minuteries restent dans l'appli.

/** Silence, compté depuis le dernier mot reconnu, avant d'envoyer la phrase. */
export const VOICE_SILENCE_MS = 2000;
/** La phrase finit par un mot de liaison : on laisse le temps de trouver la suite. */
export const VOICE_SILENCE_LINK_MS = 3500;
/** Valeur de volume du téléphone (-2 à 10) à partir de laquelle on considère que quelqu'un parle. */
export const VOICE_LOUD_RMS = 4;
/** Un son fort retient l'envoi pendant ce temps. */
export const VOICE_LOUD_HOLD_MS = 700;
/** « speechstart » sans « speechend » : on n'y croit que ce temps après le dernier mot. */
export const VOICE_SPEAKING_TRUST_MS = 4000;
/** Sans nouveau mot depuis ce temps, on envoie quoi qu'il arrive (bruit de fond). */
export const VOICE_MAX_HOLD_MS = 8000;
/** Durée maximale d'une phrase, même si des mots continuent d'arriver (télévision allumée…). */
export const VOICE_MAX_TURN_MS = 120_000;

const LINK_WORDS = new Set(
  (
    'et mais ou donc car que qui quoi dont où pour de du des d le la les un une à au aux en dans sur sous avec sans chez ' +
    'vers par entre si comme quand lorsque puisque parce puis alors aussi euh heu hum ben bah enfin mon ma mes ton ta tes ' +
    'son sa ses ce cet cette ces je tu'
  ).split(' '),
);

/** Délai de silence à respecter pour ce texte. */
export function voiceSilenceDelay(text: string): number {
  const tail = text.trim().toLocaleLowerCase('fr-FR').replace(/[\s.,;:!?…-]+$/, '');
  const last = tail.split(/\s+/).pop() ?? '';
  const linked = /['’]$/.test(last) || LINK_WORDS.has(last);
  return linked ? VOICE_SILENCE_LINK_MS : VOICE_SILENCE_MS;
}

export interface VoiceActivity {
  /** Le téléphone a signalé un début de parole, pas encore la fin. */
  speaking: boolean;
  /** Dernier instant (ms) où le volume du micro était celui d'une voix ; 0 : jamais. */
  lastLoudAt: number;
}

export interface SendCheck extends VoiceActivity {
  now: number;
  text: string;
  /** Instant du dernier changement du texte reconnu. */
  textAt: number;
  /** Instant des premiers mots de la phrase. */
  firstAt: number;
}

/** Faut-il envoyer la phrase maintenant ? */
export function shouldSendUtterance(c: SendCheck): boolean {
  if (!c.text.trim()) return false;
  const quiet = c.now - c.textAt;
  if (quiet >= VOICE_MAX_HOLD_MS || c.now - c.firstAt >= VOICE_MAX_TURN_MS) return true;
  if (quiet < voiceSilenceDelay(c.text)) return false;
  if (c.lastLoudAt > 0 && c.now - c.lastLoudAt < VOICE_LOUD_HOLD_MS) return false;
  return !(c.speaking && quiet < VOICE_SPEAKING_TRUST_MS);
}

/** Ce que la reconnaissance a donné depuis le début de la dictée. */
export interface Transcript {
  /** Segments confirmés. */
  committed: string;
  /** Segment en cours, pas encore confirmé. */
  interim: string;
  /** Dernier segment confirmé. */
  lastFinal: string;
  /** Du texte provisoire est arrivé depuis ce dernier segment. */
  heardSinceFinal: boolean;
}

export const EMPTY_TRANSCRIPT: Transcript = { committed: '', interim: '', lastFinal: '', heardSinceFinal: false };

const join = (a: string, b: string) => [a, b].join(' ').trim();

/** Confirme le segment en cours (fin de la session du service). */
export function closeSegment(t: Transcript): Transcript {
  if (!t.interim) return t;
  return { committed: join(t.committed, t.interim), interim: '', lastFinal: t.interim, heardSinceFinal: false };
}

/**
 * Ajoute un résultat du service. Certains services renvoient deux fois le même segment final : on ne l'ignore que si
 * rien n'a été entendu entre les deux, pour garder une vraie répétition (« très très »).
 */
export function addResult(t: Transcript, said: string, isFinal: boolean): Transcript {
  const text = said.trim();
  if (!isFinal) return text ? { ...t, interim: text, heardSinceFinal: true } : t;
  // Segment final vide : les mots provisoires ne sont pas perdus.
  if (!text) return closeSegment(t);
  if (text === t.lastFinal && !t.heardSinceFinal) return { ...t, interim: '' };
  return { committed: join(t.committed, text), interim: '', lastFinal: text, heardSinceFinal: false };
}

export function transcriptText(t: Transcript): string {
  return join(t.committed, t.interim);
}

/**
 * La conversation vocale se ferme quand l'appli quitte l'écran. Exception : la demande d'autorisation du micro met
 * l'activité Android en pause sans qu'on ait quitté l'appli.
 */
export function shouldCloseVoice(appState: string, micPromptOpen: boolean): boolean {
  return appState !== 'active' && !micPromptOpen;
}
