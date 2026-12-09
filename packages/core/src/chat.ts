// Règles partagées des discussions : moteur en ligne, IA disponibles, choix par défaut.
import type { Chat, Engine, EngineProfile } from './database.ts';
import type { AccessRoute } from './models.ts';

/** Le moteur signale sa présence toutes les 30 s : au-delà de 90 s sans nouvelles, il est hors ligne. */
export const ENGINE_ONLINE_MS = 90_000;

export function isEngineOnline(engine: Pick<Engine, 'last_seen_at'>, now = Date.now()): boolean {
  const seen = Date.parse(engine.last_seen_at);
  return Number.isFinite(seen) && now - seen < ENGINE_ONLINE_MS;
}

/**
 * Adresse d'une discussion dans l'app : le Master s'ouvre sur la page de son projet, une session de travail ou un
 * ancien pilotage sur la page de leur chantier.
 */
export function chatPath(chat: Pick<Chat, 'id' | 'kind' | 'task_id'> & { project_id?: string | null }): `/${string}` {
  if (chat.kind === 'master' && chat.project_id) return `/projets/${chat.project_id}`;
  if ((chat.kind === 'pilot' || chat.kind === 'worker') && chat.task_id) return `/projets/tache/${chat.task_id}`;
  return `/atelier/discussions/${chat.id}`;
}

/** Une IA joignable : un profil prêt sur un moteur (ex. « Claude, compte 2 » sur « PC-Antoine »). */
export type ChatTarget = {
  engineId: string;
  engineName: string;
  online: boolean;
  profile: EngineProfile;
};

/**
 * Profils prêts, moteurs en ligne d'abord (le serveur avant les PC, puis le plus récent en premier).
 * Un même compte présent sur plusieurs moteurs (ancien serveur, PC) n'apparaît qu'une fois : sur le meilleur moteur.
 */
export function listTargets(engines: Engine[], now = Date.now()): ChatTarget[] {
  const sorted = [...engines].sort((a, b) => Date.parse(b.last_seen_at) - Date.parse(a.last_seen_at));
  const targets: (ChatTarget & { server: boolean })[] = [];
  for (const engine of sorted) {
    const online = isEngineOnline(engine, now);
    for (const profile of engine.profiles ?? []) {
      if (!profile.ready) continue;
      targets.push({ engineId: engine.id, engineName: engine.name, online, profile, server: engine.kind === 'server' });
    }
  }
  const seen = new Set<string>();
  // En ligne d'abord, puis le serveur (toujours allumé : il fait aussi tourner les chantiers du Master), puis le plus récent.
  return targets
    .sort((a, b) => Number(b.online) - Number(a.online) || Number(b.server) - Number(a.server))
    .filter((t) => (seen.has(t.profile.id) ? false : (seen.add(t.profile.id), true)))
    .map(({ server: _server, ...target }) => target);
}

/** Nom court d'un compte, sans adresse e-mail : « Claude 1 », « Gemini ». */
export function shortProfileLabel(label: string): string {
  const base = label.split(' · ')[0].trim();
  const claude = /^Claude \(compte (\d+)\)$/.exec(base);
  if (claude) return `Claude ${claude[1]}`;
  if (/^Gemini\b/.test(base)) return 'Gemini';
  return base;
}

/** Détail du compte (adresse e-mail) s'il y en a un. */
export function profileDetail(label: string): string | null {
  const i = label.indexOf(' · ');
  return i >= 0 ? label.slice(i + 3).trim() : null;
}

/** Nom court d'un modèle : « Opus » plutôt que « Claude Opus ». */
export function shortModelLabel(label: string): string {
  return label.replace(/^Claude\s+/, '').replace(/^Modèle par défaut$/, 'Par défaut');
}

export type TargetChoice = { target: ChatTarget; model: string };

/**
 * Choix proposé à l'ouverture d'une discussion : le dernier utilisé s'il est encore là,
 * sinon la route conseillée (outil + modèle), sinon la première IA en ligne.
 */
export function defaultChoice(
  targets: ChatTarget[],
  previous?: { engineId?: string | null; profileId?: string | null; model?: string | null },
  recommended?: AccessRoute,
): TargetChoice | null {
  if (targets.length === 0) return null;
  const modelFor = (t: ChatTarget, wanted?: string | null) =>
    wanted !== undefined && wanted !== null && t.profile.models.some((m) => m.id === wanted)
      ? wanted
      : (t.profile.models[0]?.id ?? '');

  if (previous?.profileId) {
    const t =
      targets.find((x) => x.engineId === previous.engineId && x.profile.id === previous.profileId) ??
      targets.find((x) => x.profile.id === previous.profileId && x.online);
    if (t) return { target: t, model: modelFor(t, previous.model) };
  }
  if (recommended?.channel === 'local_engine' && recommended.engineTool) {
    const t = targets.find((x) => x.online && x.profile.tool === recommended.engineTool);
    if (t) return { target: t, model: modelFor(t, recommended.engineModel ?? '') };
  }
  const t = targets.find((x) => x.online) ?? targets[0];
  return { target: t, model: modelFor(t) };
}

/** Titre d'une discussion tiré du premier message. */
export function chatTitleFrom(text: string, max = 60): string {
  const line = text.replace(/\s+/g, ' ').trim();
  if (!line) return 'Nouvelle discussion';
  return line.length <= max ? line : `${line.slice(0, max - 1).trimEnd()}…`;
}
