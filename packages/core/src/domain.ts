// Valeurs des types énumérés de la base (supabase/migrations). À garder synchronisé avec le SQL.

export const PROJECT_STATUSES = ['active', 'paused', 'archived'] as const;
export type ProjectStatus = (typeof PROJECT_STATUSES)[number];

export const TASK_STATUSES = ['todo', 'in_progress', 'review', 'done'] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

export const TASK_KINDS = [
  'code',
  'writing',
  'document_analysis',
  'research',
  'brainstorming',
  'translation',
  'image',
  'other',
] as const;
export type TaskKind = (typeof TASK_KINDS)[number];

/**
 * A : abonnement via le connecteur MCP. B : clé API. C : copier/coller manuel.
 * D : abonnement via le moteur local (outils officiels lancés sur le PC d'Antoine).
 */
export const WORK_CHANNELS = ['subscription_mcp', 'api', 'manual', 'local_engine'] as const;
export type WorkChannel = (typeof WORK_CHANNELS)[number];

export const AI_PROVIDERS = ['anthropic', 'google', 'mistral', 'groq', 'openrouter', 'other'] as const;
export type AiProvider = (typeof AI_PROVIDERS)[number];

/** IA gratuites jointes par leur API (compatible OpenAI) avec une clé, sans outil officiel. */
export const API_TOOLS = ['groq', 'openrouter'] as const;
export type ApiTool = (typeof API_TOOLS)[number];

/** Ce que le moteur sait faire fonctionner : les outils officiels et les API gratuites. */
export const ENGINE_TOOLS = ['claude', 'antigravity', ...API_TOOLS] as const;
export type EngineTool = (typeof ENGINE_TOOLS)[number];

export function isApiTool(tool: string | null | undefined): tool is ApiTool {
  return (API_TOOLS as readonly string[]).includes(tool ?? '');
}

export const ACCOUNT_KINDS = ['subscription', 'api_key'] as const;
export type AccountKind = (typeof ACCOUNT_KINDS)[number];

/** Libellés affichés dans l'interface. */
export const LABELS = {
  projectStatus: { active: 'Actif', paused: 'En pause', archived: 'Archivé' },
  taskStatus: { todo: 'À faire', in_progress: 'En cours', review: 'À relire', done: 'Fini' },
  taskKind: {
    code: 'Code',
    writing: 'Rédaction',
    document_analysis: 'Analyse de document',
    research: 'Recherche',
    brainstorming: 'Brainstorming',
    translation: 'Traduction',
    image: 'Image',
    other: 'Autre',
  },
  workChannel: {
    subscription_mcp: 'Abonnement (connecteur)',
    api: 'Clé API',
    manual: 'Copier / coller',
    local_engine: 'Abonnement (moteur sur ton PC)',
  },
  provider: {
    anthropic: 'Anthropic (Claude)',
    google: 'Google (Gemini)',
    mistral: 'Mistral',
    groq: 'Groq',
    openrouter: 'OpenRouter',
    other: 'Autre',
  },
  accountKind: { subscription: 'Abonnement', api_key: 'Clé API' },
} as const satisfies {
  projectStatus: Record<ProjectStatus, string>;
  taskStatus: Record<TaskStatus, string>;
  taskKind: Record<TaskKind, string>;
  workChannel: Record<WorkChannel, string>;
  provider: Record<AiProvider, string>;
  accountKind: Record<AccountKind, string>;
};
