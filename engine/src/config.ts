// Réglages du moteur sur ce PC : %APPDATA%\IA Master\moteur.json (Windows), ~/.config/ia-master ailleurs.
import { IS_WINDOWS } from './process.ts';

export type ClaudeProfileConfig = { id: string; label: string; email?: string };

export type EngineConfig = {
  engineId?: string;
  engineName: string;
  claudeProfiles: ClaudeProfileConfig[];
  antigravity: boolean;
  setupDone: boolean;
  /** Session IA Master (jetons de connexion gérés par Supabase ; jamais le mot de passe). */
  auth: Record<string, string>;
  supabaseUrl?: string;
  publishableKey?: string;
};

export function dataDir(): string {
  const override = Deno.env.get('IA_MASTER_HOME');
  if (override) return override;
  if (IS_WINDOWS) return `${Deno.env.get('APPDATA') ?? `${Deno.env.get('USERPROFILE')}\\AppData\\Roaming`}\\IA Master`;
  return `${Deno.env.get('HOME')}/.config/ia-master`;
}

export function join(...parts: string[]): string {
  return parts.join(IS_WINDOWS ? '\\' : '/');
}

/** Dossier de configuration Claude Code propre à un profil (comptes séparés). */
export function claudeConfigDir(profileId: string): string {
  return join(dataDir(), 'comptes', profileId);
}

export function workspaceDir(name: string): string {
  return join(dataDir(), 'espaces', name.replace(/[^a-zA-Z0-9_-]/g, '_'));
}

/** Dossier d'un chantier : `code/` (le clone sur lequel Claude Code travaille) et les fichiers du moteur à côté. */
export function chantierDir(taskId: string): string {
  return join(dataDir(), 'chantiers', taskId.replace(/[^a-zA-Z0-9_-]/g, '_'));
}

const file = () => join(dataDir(), 'moteur.json');

export function defaultConfig(): EngineConfig {
  return {
    engineName: Deno.env.get('COMPUTERNAME') ?? Deno.hostname?.() ?? 'Mon PC',
    claudeProfiles: [],
    antigravity: true,
    setupDone: false,
    auth: {},
  };
}

export function loadConfig(): EngineConfig {
  try {
    return { ...defaultConfig(), ...JSON.parse(Deno.readTextFileSync(file())) };
  } catch {
    return defaultConfig();
  }
}

export function saveConfig(c: EngineConfig): void {
  Deno.mkdirSync(dataDir(), { recursive: true });
  const tmp = `${file()}.tmp`;
  Deno.writeTextFileSync(tmp, JSON.stringify(c, null, 2));
  Deno.renameSync(tmp, file());
}
