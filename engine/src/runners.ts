// Branche une demande de réponse sur l'outil officiel du profil (Claude Code ou Antigravity) ou sur une API gratuite.
import { type ApiTool, CHAT_COMPACT_WINDOW, isApiTool, WORKER_COMPACT_WINDOW } from '@ia-master/core';

import { readKey } from './api-keys.ts';
import { claudeConfigDir, join } from './config.ts';
import { ensureDevTools } from './dev-tools.ts';
import { GIT_EMAIL, GIT_USER } from './git.ts';
import type { ToolRequest, ToolRunner } from './job.ts';
import { type Browser, browser as serverBrowser } from './navigateur.ts';
import { IS_WINDOWS, passthroughEnv, resolveCommand, runTool } from './process.ts';
import { antigravityArgs, antigravityReadOnlyArgs, antigravityWorkerArgs, parseAntigravityLine } from './tools/antigravity.ts';
import { CLAUDE_ENV_TO_REMOVE, claudeArgs, explainClaudeError, parseClaudeLine } from './tools/claude.ts';
import { runOpenAi } from './tools/openai.ts';

const TIMEOUT_MS = 20 * 60 * 1000;
/** Un chantier peut travailler longtemps (tests, plusieurs fichiers). */
const WORKER_TIMEOUT_MS = 90 * 60 * 1000;

const BASE_INSTRUCTIONS =
  'Tu discutes avec Antoine dans IA Master, son espace qui centralise ses projets et ses IA. ' +
  'Réponds en français, sauf s’il écrit dans une autre langue ou te le demande.';

function systemPrompt(context: string | null): string {
  return context ? `${BASE_INSTRUCTIONS}\n\n${context}` : BASE_INSTRUCTIONS;
}

function lastLines(text: string, n = 6): string {
  return text.trim().split(/\r?\n/).slice(-n).join('\n');
}

const EFFORTS = new Set(['low', 'medium', 'high', 'xhigh', 'max']);

/** Environnement de Claude Code : le profil du compte et, si demandé, le niveau de réflexion. */
export function claudeEnv(profileId: string, effort?: string | null): Record<string, string> {
  // Jamais d'advisor : il relit toute la conversation avec Opus à chaque appel (crédits d'Antoine, choix du 09/12/2026).
  const env: Record<string, string> = { CLAUDE_CONFIG_DIR: claudeConfigDir(profileId), CLAUDE_CODE_DISABLE_ADVISOR_TOOL: '1' };
  if (effort && EFFORTS.has(effort)) env.CLAUDE_CODE_EFFORT_LEVEL = effort;
  return env;
}

/**
 * Discussion (Master compris) : elle ne committe jamais. Sans les consignes git (commit, PR) ni l'instantané git du
 * prompt système de Claude Code, chaque tour relit moins de jetons.
 */
export function chatEnv(base: Record<string, string>): Record<string, string> {
  return { ...base, CLAUDE_CODE_DISABLE_GIT_INSTRUCTIONS: '1', CLAUDE_CODE_AUTO_COMPACT_WINDOW: String(CHAT_COMPACT_WINDOW) };
}

/**
 * Environnement d'un chantier : les outils installés par le moteur passent en tête du PATH, sans avis de mise à jour, et
 * git a l'identité du moteur (sans elle, `git merge` échoue sur un serveur sans configuration git).
 */
export function workerEnv(base: Record<string, string>, toolDirs: string[]): Record<string, string> {
  const env: Record<string, string> = {
    ...base,
    CLAUDE_CODE_AUTO_COMPACT_WINDOW: String(WORKER_COMPACT_WINDOW),
    NPM_CONFIG_UPDATE_NOTIFIER: 'false',
    DENO_NO_UPDATE_CHECK: '1',
    GIT_AUTHOR_NAME: GIT_USER,
    GIT_AUTHOR_EMAIL: GIT_EMAIL,
    GIT_COMMITTER_NAME: GIT_USER,
    GIT_COMMITTER_EMAIL: GIT_EMAIL,
  };
  if (toolDirs.length) env.PATH = [...toolDirs, base.PATH].filter(Boolean).join(IS_WINDOWS ? ';' : ':');
  return env;
}

/** Attend les outils sans empêcher d'arrêter le chantier (le premier téléchargement peut durer plusieurs minutes). */
async function waitForTools(devTools: DevTools, signal: AbortSignal): Promise<string[]> {
  if (signal.aborted) return [];
  let onAbort = () => {};
  const aborted = new Promise<string[]>((resolve) => {
    onAbort = () => resolve([]);
    signal.addEventListener('abort', onAbort);
  });
  try {
    return await Promise.race([devTools(), aborted]);
  } catch {
    return [];
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}

type DevTools = () => Promise<string[]>;

async function runClaude(req: ToolRequest, devTools: DevTools, browser: Browser): Promise<{ error?: string }> {
  const tool = resolveCommand('claude');
  if (!tool) return { error: 'Claude Code n’est pas installé sur la machine du moteur.' };
  Deno.mkdirSync(req.cwd, { recursive: true });
  const worker = req.mode === 'worker';
  const toolDirs = worker ? await waitForTools(devTools, req.signal) : [];
  // Arrêté pendant l'attente : on ne lance rien.
  if (worker && req.signal.aborted) return {};
  // Navigateur (serveur Linux, Master et chantiers) : seulement s'il est déjà prêt ; sinon il s'installe en arrière-plan.
  const browserMcpConfig = req.browser ? browser.mcpConfigFile() : null;
  // Le contexte est écrit à côté du dossier de travail d'un chantier (jamais dans le clone : il serait committé).
  const promptDir = worker ? join(req.cwd, '..') : req.cwd;
  const promptFile = join(promptDir, `.ia-master-contexte-${crypto.randomUUID()}.md`);
  Deno.writeTextFileSync(promptFile, worker ? req.systemContext ?? '' : systemPrompt(req.systemContext));
  try {
    const r = await runTool({
      tool,
      args: claudeArgs({ model: req.model, resume: req.resume, systemPromptFile: promptFile, mode: req.mode, browserMcpConfig }),
      // Un chantier ne reçoit RIEN de l'environnement du moteur (clés, trousseau, jetons éventuels du serveur).
      env: worker ? workerEnv(passthroughEnv(claudeEnv(req.profile.id, req.effort)), toolDirs) : chatEnv(claudeEnv(req.profile.id, req.effort)),
      cleanEnv: worker,
      removeEnv: CLAUDE_ENV_TO_REMOVE,
      cwd: req.cwd,
      stdin: req.prompt,
      signal: req.signal,
      timeoutMs: worker ? WORKER_TIMEOUT_MS : TIMEOUT_MS,
      onLine: (line) => parseClaudeLine(line).forEach(req.onEvent),
    });
    if (r.timedOut) return { error: worker ? 'Claude n’a pas fini en 90 minutes : travail interrompu.' : 'Claude n’a pas fini en 20 minutes : réponse interrompue.' };
    if (r.code !== 0 && !r.aborted) return { error: explainClaudeError(lastLines(r.stderr || r.stdout)) };
    return {};
  } finally {
    try {
      Deno.removeSync(promptFile);
    } catch {
      // déjà supprimé
    }
  }
}

/** Au-delà, ou avec un script .cmd, le message passe par un fichier plutôt que par la ligne de commande. */
const MAX_INLINE_PROMPT = 6000;

async function runAntigravity(req: ToolRequest, devTools: DevTools): Promise<{ error?: string }> {
  const tool = resolveCommand('agy');
  if (!tool) return { error: 'Antigravity CLI n’est pas installé sur la machine du moteur.' };
  const worker = req.mode === 'worker';
  // Un chantier ne se lance qu'avec les options d'écriture choisies par le serveur : jamais d'options devinées.
  const workerArgs = worker ? antigravityWorkerArgs() : undefined;
  if (worker && !workerArgs?.length) {
    return { error: 'Gemini n’est pas activé pour les chantiers sur ce serveur (variable IA_MASTER_AGY_WORKER_ARGS). Choisis Claude pour ce chantier.' };
  }
  Deno.mkdirSync(req.cwd, { recursive: true });
  const toolDirs = worker ? await waitForTools(devTools, req.signal) : [];
  if (worker && req.signal.aborted) return {};
  // Chantier : le contexte du chantier seul (pas le préambule de discussion).
  const context = worker ? req.systemContext : req.systemContext ? systemPrompt(req.systemContext) : null;
  let prompt = context ? `${context}\n\n---\n\n${req.prompt}` : req.prompt;
  let messageFile: string | null = null;
  if (tool.viaCmd || prompt.length > MAX_INLINE_PROMPT) {
    messageFile = join(req.cwd, 'message-ia-master.md');
    Deno.writeTextFileSync(messageFile, prompt);
    prompt = worker
      ? 'Lis le fichier message-ia-master.md du dossier courant : il contient ta mission (et le contexte). ' +
        'Fais le travail demandé, sans commenter le fichier. N’ajoute pas ce fichier au commit.'
      : 'Lis le fichier message-ia-master.md du dossier courant : il contient le message d’Antoine ' +
        '(et le contexte). Réponds-y directement, sans commenter le fichier.';
  }
  try {
    const r = await runTool({
      tool,
      args: antigravityArgs({ prompt, model: req.model, conversation: req.resume, readOnlyArgs: antigravityReadOnlyArgs(), workerArgs }),
      // Comme Claude : un chantier ne reçoit RIEN de l'environnement du moteur (clés, jetons éventuels du serveur).
      env: worker ? workerEnv(passthroughEnv(), toolDirs) : undefined,
      cleanEnv: worker,
      cwd: req.cwd,
      signal: req.signal,
      timeoutMs: worker ? WORKER_TIMEOUT_MS : TIMEOUT_MS,
      onLine: (line) => parseAntigravityLine(line).forEach(req.onEvent),
    });
    if (r.timedOut) return { error: worker ? 'Gemini n’a pas fini en 90 minutes : travail interrompu.' : 'Gemini n’a pas fini en 20 minutes : réponse interrompue.' };
    if (r.code !== 0 && !r.aborted) {
      const detail = lastLines(r.stderr || r.stdout);
      return { error: detail ? `Antigravity a échoué : ${detail}` : `Antigravity a échoué (code ${r.code}).` };
    }
    return {};
  } finally {
    if (messageFile) {
      try {
        Deno.removeSync(messageFile);
      } catch {
        // déjà supprimé
      }
    }
  }
}

function runApi(req: ToolRequest, tool: ApiTool, fetchImpl: typeof fetch): Promise<{ error?: string }> {
  const key = readKey(tool);
  if (!key) return Promise.resolve({ error: 'La clé de cette IA n’est plus enregistrée. Ajoute-la à nouveau dans Réglages.' });
  return runOpenAi({
    tool,
    key,
    model: req.model,
    models: req.profile.models,
    system: systemPrompt(req.systemContext),
    history: req.history ?? [],
    prompt: req.prompt,
    signal: req.signal,
    onEvent: req.onEvent,
    fetchImpl,
  });
}

/** Lancements Claude en cours par compte (discussions, chantiers, « hello »). */
const claudeRuns = new Map<string, number>();

/** Un travail Claude tourne-t-il sur ce compte ? */
export function claudeBusy(profileId: string): boolean {
  return (claudeRuns.get(profileId) ?? 0) > 0;
}

export function createToolRunner(
  devTools: DevTools = ensureDevTools,
  browser: Browser = serverBrowser,
  fetchImpl: typeof fetch = fetch,
): ToolRunner {
  return async (req) => {
    const tool = req.profile.tool;
    if (isApiTool(tool)) return await runApi(req, tool, fetchImpl);
    if (tool !== 'claude') return await runAntigravity(req, devTools);
    const id = req.profile.id;
    claudeRuns.set(id, (claudeRuns.get(id) ?? 0) + 1);
    try {
      return await runClaude(req, devTools, browser);
    } finally {
      claudeRuns.set(id, claudeRuns.get(id)! - 1);
    }
  };
}

export const runOfficialTool: ToolRunner = createToolRunner();

