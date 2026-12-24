// Réglages : les rubriques, leur résumé sur l'accueil et la liste « À régler ». Logique pure.
// Règle : une information pas encore lue (ou en erreur) donne null, jamais un état inventé.
import { type AiProfile, resolveAi, savedChoice } from './ai-roles.ts';
import { isEngineOnline, shortModelLabel } from './chat.ts';
import type { AiRole } from './ai-roles.ts';
import type { AiChoice, Engine } from './database.ts';
import type { EngineTool } from './domain.ts';

export const SETTINGS_SECTIONS = [
  { id: 'serveur', name: 'Serveur et comptes' },
  { id: 'modeles', name: 'Modèles d’IA' },
  { id: 'notifications', name: 'Notifications' },
  { id: 'apparence', name: 'Apparence' },
  { id: 'voix', name: 'Voix' },
  { id: 'github', name: 'GitHub' },
  { id: 'avance', name: 'Avancé' },
] as const;

export type SettingsSectionId = (typeof SETTINGS_SECTIONS)[number]['id'];

export function isSettingsSection(value: unknown): value is SettingsSectionId {
  return SETTINGS_SECTIONS.some((s) => s.id === value);
}

export type ServerState =
  | { kind: 'unknown' }
  | { kind: 'none'; pcOnline: boolean }
  | { kind: 'offline' }
  | {
      kind: 'online';
      /** Serveurs en ligne : ceux que « Mettre à jour » concerne. */
      servers: Engine[];
      claude: number;
      disconnected: { key: string; label: string }[];
    };

/**
 * État du serveur. `engines` vaut null tant qu'ils n'ont pas été relus. Un serveur hors ligne à côté d'un serveur en
 * ligne est un ancien serveur remplacé : il ne compte pas.
 */
export function serverState(engines: readonly Engine[] | null, now: number): ServerState {
  if (!engines) return { kind: 'unknown' };
  const servers = engines.filter((e) => e.kind === 'server');
  if (servers.length === 0) return { kind: 'none', pcOnline: engines.some((e) => isEngineOnline(e, now)) };
  const online = servers.filter((e) => isEngineOnline(e, now));
  if (online.length === 0) return { kind: 'offline' };
  const profiles = online.flatMap((e) => e.profiles.map((p) => ({ engine: e.id, profile: p })));
  return {
    kind: 'online',
    servers: online,
    claude: profiles.filter(({ profile }) => profile.tool === 'claude' && profile.ready).length,
    // Comptes Claude et IA à clé : Gemini reste facultatif, son absence n'est pas un problème.
    disconnected: profiles
      .filter(({ profile }) => profile.tool !== 'antigravity' && !profile.ready)
      .map(({ engine, profile }) => ({ key: `${engine}:${profile.id}`, label: profile.label })),
  };
}

export function serverSummary(state: ServerState): string | null {
  switch (state.kind) {
    case 'unknown':
      return null;
    case 'none':
      return state.pcOnline ? 'Pas de serveur · PC en ligne' : 'Aucun serveur installé';
    case 'offline':
      return 'Hors ligne';
    case 'online': {
      const n = state.claude;
      const accounts =
        n === 0 ? 'aucun compte Claude connecté' : n === 1 ? '1 compte Claude connecté' : `${n} comptes Claude connectés`;
      return `En ligne · ${accounts}`;
    }
  }
}

const TOOL_NAMES: Record<EngineTool, string> = { claude: 'Claude', antigravity: 'Gemini', groq: 'Groq', openrouter: 'OpenRouter' };

function roleName(role: AiRole, profiles: readonly AiProfile[], row: AiChoice | null): string {
  const ai = resolveAi(role, profiles, savedChoice(row, role));
  if (!ai.ok) return 'aucune IA prête';
  const found = ai.profile.models.find((m) => m.id === ai.model);
  // Sans liste de modèles (Claude) : « opus » devient « Opus ».
  const model = found
    ? shortModelLabel(found.label).replace(/^Par défaut$/, '')
    : ai.model.replace(/^./, (c) => c.toUpperCase());
  const tool = TOOL_NAMES[ai.profile.tool];
  if (!model) return tool;
  return model.startsWith(tool) ? model : `${tool} ${model}`;
}

/** `profiles` : les IA des moteurs en ligne ; `row` : le choix enregistré (null = aucun). `undefined` = pas encore lu. */
export function modelsSummary(profiles: readonly AiProfile[] | undefined, row: AiChoice | null | undefined): string | null {
  if (!profiles || row === undefined) return null;
  return `Master : ${roleName('master', profiles, row)} · Chantiers : ${roleName('worker', profiles, row)}`;
}

export type GithubState = { connected: boolean; expired?: boolean; login?: string } | null;

export function githubSummary(status: GithubState): string | null {
  if (!status) return null;
  if (!status.connected) return 'Non connecté';
  if (status.expired) return 'Connexion expirée';
  return status.login ? `Connecté · ${status.login}` : 'Connecté';
}

/** Résumé des notifications de cet appareil, d'après le genre d'état lu (null = pas encore lu). */
export function notificationsSummary(kind: string | null): string | null {
  switch (kind) {
    case null:
      return null;
    case 'on':
    case 'android-on':
      return 'Activées sur cet appareil';
    case 'off':
      return 'Désactivées sur cet appareil';
    case 'blocked':
      return 'Bloquées sur cet appareil';
    case 'ios-install':
      return 'Ajoute d’abord l’app à l’écran d’accueil';
    default:
      return 'Indisponibles sur cet appareil';
  }
}

export type SettingsTodo = { key: string; section: SettingsSectionId; label: string };

/** « À régler » : seulement les problèmes avérés. */
export function settingsTodos(server: ServerState, github: GithubState): SettingsTodo[] {
  const todos: SettingsTodo[] = [];
  if (server.kind === 'offline') todos.push({ key: 'server', section: 'serveur', label: 'Le serveur est hors ligne' });
  if (server.kind === 'online') {
    for (const account of server.disconnected) {
      todos.push({ key: account.key, section: 'serveur', label: `${account.label} : compte non connecté` });
    }
  }
  if (github?.connected && github.expired) {
    todos.push({ key: 'github', section: 'github', label: 'La connexion GitHub a expiré' });
  }
  return todos;
}
