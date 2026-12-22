// Reprises programmées : quand un compte Claude est presque au bout, le moteur note « reprendre cette tâche sur tel compte
// à telle heure » (table reprises_programmees) puis la relance tout seul, avec le message « Continue la tâche en cours ».
//
// Tout est dans la base : un redémarrage du serveur retrouve les reprises à faire. Une reprise n'est relancée qu'une
// fois : elle est « prise » (etat = faite) par une mise à jour atomique AVANT la relance, et la base refuse deux reprises
// à faire pour la même discussion.
import { type EngineProfile, MASTER_MODEL, savedChoice, type ScheduledResume } from '@ia-master/core';

import type { ChantierStore } from './chantier-store.ts';
import type { NewResume } from './job.ts';
import { safeError } from './redact.ts';
import type { Db } from './supabase.ts';

export const RESUME_EVERY_MS = 60_000;
/** Message envoyé à l'IA quand la reprise se déclenche. */
export const RESUME_MESSAGE = 'Continue la tâche en cours';

export interface ResumeStore {
  /** Programme une reprise de ce moteur. Renvoie false si la discussion en a déjà une à faire (pas de doublon). */
  schedule(resume: NewResume): Promise<boolean>;
  /** Reprises à faire de ce moteur dont l'heure est venue, de la plus ancienne à la plus récente. */
  due(nowIso: string): Promise<ScheduledResume[]>;
  /** Prend la reprise (à faire → faite). Vrai seulement pour l'appel qui l'a réellement prise : jamais deux relances. */
  claim(id: string): Promise<boolean>;
  /** Rend la reprise « à faire » (la relance a échoué : on réessaiera à la prochaine vérification). */
  release(id: string): Promise<void>;
}

export function supabaseResumeStore(db: Db, engineId: string): ResumeStore {
  return {
    async schedule(resume) {
      const { error } = await db.from('reprises_programmees').insert({ ...resume, engine_id: engineId });
      if (!error) return true;
      // 23505 = l'index unique : une reprise à faire existe déjà pour cette discussion.
      if (error.code === '23505') return false;
      throw new Error(`Reprise non programmée : ${error.message}`);
    },
    async due(nowIso) {
      const { data, error } = await db
        .from('reprises_programmees')
        .select('*')
        .eq('engine_id', engineId)
        .eq('etat', 'a_faire')
        .lte('prevue_a', nowIso)
        .order('prevue_a')
        .limit(20);
      if (error) throw new Error(`Reprises illisibles : ${error.message}`);
      return data ?? [];
    },
    async claim(id) {
      const { data, error } = await db
        .from('reprises_programmees')
        .update({ etat: 'faite' })
        .eq('id', id)
        .eq('etat', 'a_faire')
        .select('id');
      if (error) throw new Error(`Reprise non prise : ${error.message}`);
      return (data?.length ?? 0) > 0;
    },
    async release(id) {
      await db.from('reprises_programmees').update({ etat: 'a_faire' }).eq('id', id).eq('etat', 'faite');
    },
  };
}

export type ResumeDeps = {
  store: ResumeStore;
  profiles: () => EngineProfile[];
  /** Relance la discussion de la reprise sur ce compte (message « Continue la tâche en cours » ou remise en file du chantier). */
  relaunch: (resume: ScheduledResume, profileId: string) => Promise<void>;
  log: (msg: string) => void;
  now?: () => number;
};

/** Une vérification : relance chaque reprise due. Renvoie le nombre de reprises relancées. Ne lève jamais d'erreur. */
export async function resumeTick(deps: ResumeDeps): Promise<number> {
  let launched = 0;
  try {
    const due = await deps.store.due(new Date(deps.now?.() ?? Date.now()).toISOString());
    for (const resume of due) {
      const claude = deps.profiles().filter((p) => p.tool === 'claude' && p.ready);
      // Le compte prévu, sinon un autre compte Claude prêt (jamais Gemini). Aucun : on réessaie à la prochaine minute.
      const account = claude.find((p) => p.id === resume.profile_id) ?? claude[0];
      if (!account) continue;
      if (!(await deps.store.claim(resume.id))) continue;
      try {
        await deps.relaunch(resume, account.id);
        launched++;
        deps.log(`↻ Reprise lancée sur ${account.label}.`);
      } catch (e) {
        await deps.store.release(resume.id).catch(() => {});
        deps.log(`✗ Reprise non relancée (nouvel essai dans une minute) : ${safeError(e, 200)}`);
      }
    }
  } catch (e) {
    deps.log(`Reprises programmées : ${safeError(e, 200)}`);
  }
  return launched;
}

/** Vérifie tout de suite (retrouve les reprises après un redémarrage) puis chaque minute. */
export function startResumes(deps: ResumeDeps): { stop: () => void } {
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      await resumeTick(deps);
    } finally {
      busy = false;
    }
  };
  void tick();
  const timer = setInterval(() => void tick(), RESUME_EVERY_MS);
  return { stop: () => clearInterval(timer) };
}

/**
 * Relance selon le type de discussion :
 *  - session de travail d'un chantier : le chantier (déjà dans la file) est libéré, la file le relance et lui dit de
 *    reprendre là où il s'est arrêté (dossier de travail et modifications non enregistrées gardés) ;
 *  - Master : message « Continue la tâche en cours » puis réponse demandée ;
 *  - discussion libre : message, puis réponse en attente prise par la boucle du moteur.
 */
export function createRelaunch(o: {
  db: Db;
  store: ChantierStore;
  manager: { kick: () => void };
  engineId: string;
}): ResumeDeps['relaunch'] {
  return async (resume, profileId) => {
    const { data: chat, error } = await o.db.from('chats').select('kind, model').eq('id', resume.chat_id).single();
    if (error || !chat) throw new Error(`Discussion illisible : ${error?.message ?? 'introuvable'}`);
    if (chat.kind === 'worker') {
      o.manager.kick();
      return;
    }
    // Déjà une réponse en cours ou en attente : Antoine a repris la main, rien à relancer.
    const { data: busy, error: busyError } = await o.db
      .from('chat_messages')
      .select('id')
      .eq('chat_id', resume.chat_id)
      .in('status', ['pending', 'running', 'cancel_requested'])
      .limit(1);
    if (busyError) throw new Error(`Messages illisibles : ${busyError.message}`);
    if ((busy?.length ?? 0) > 0) return;
    if (chat.kind === 'master') {
      // Un essai précédent a pu écrire le message sans obtenir la réponse : on ne l'ajoute que si l'IA a répondu depuis.
      const last = (await o.store.recentMessages(resume.chat_id, 20))
        .find((m) => m.role === 'assistant' || (m.role === 'user' && m.content === RESUME_MESSAGE));
      if (last?.role !== 'user') await o.store.addMessage(resume.chat_id, { role: 'user', content: RESUME_MESSAGE });
      // La reprise se fait toujours sur un compte Claude : le modèle du choix de l'utilisateur s'il est Claude, sinon Opus.
      const saved = savedChoice(await o.store.aiChoice?.().catch(() => null), 'master');
      const model = saved?.tool === 'claude' && saved.model ? saved.model : MASTER_MODEL;
      await o.store.requestMasterReply(resume.chat_id, o.engineId, profileId, model);
      return;
    }
    // Discussion libre ou de pilotage : exactement ce que fait l'app quand Antoine envoie un message (atomique).
    const { error: sendError } = await o.db.rpc('send_chat_message', {
      p_chat_id: resume.chat_id,
      p_content: RESUME_MESSAGE,
      p_engine_id: o.engineId,
      p_profile_id: profileId,
      p_model: chat.model,
    });
    if (sendError) throw new Error(`Message non envoyé : ${sendError.message}`);
  };
}
