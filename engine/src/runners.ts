// Branche une demande de réponse sur l'outil officiel du profil (Claude Code ou Antigravity).
import { claudeConfigDir, join } from './config.ts';
import type { ToolRequest, ToolRunner } from './job.ts';
import { passthroughEnv, resolveCommand, runTool } from './process.ts';
import { antigravityArgs, parseAntigravityLine } from './tools/antigravity.ts';
import { CLAUDE_ENV_TO_REMOVE, claudeArgs, explainClaudeError, parseClaudeLine } from './tools/claude.ts';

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

async function runClaude(req: ToolRequest): Promise<{ error?: string }> {
  const tool = resolveCommand('claude');
  if (!tool) return { error: 'Claude Code n’est pas installé sur ton PC.' };
  Deno.mkdirSync(req.cwd, { recursive: true });
  const worker = req.mode === 'worker';
  // Le contexte est écrit à côté du dossier de travail d'un chantier (jamais dans le clone : il serait committé).
  const promptDir = worker ? join(req.cwd, '..') : req.cwd;
  const promptFile = join(promptDir, `.ia-master-contexte-${crypto.randomUUID()}.md`);
  Deno.writeTextFileSync(promptFile, worker ? req.systemContext ?? '' : systemPrompt(req.systemContext));
  try {
    const r = await runTool({
      tool,
      args: claudeArgs({ model: req.model, resume: req.resume, systemPromptFile: promptFile, mode: req.mode }),
      // Un chantier ne reçoit RIEN de l'environnement du moteur (clés, trousseau, jetons éventuels du serveur).
      env: worker ? passthroughEnv(claudeEnv(req.profile.id, req.effort)) : claudeEnv(req.profile.id, req.effort),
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

async function runAntigravity(req: ToolRequest): Promise<{ error?: string }> {
  const tool = resolveCommand('agy');
  if (!tool) return { error: 'Antigravity CLI n’est pas installé sur ton PC.' };
  Deno.mkdirSync(req.cwd, { recursive: true });
  let prompt = req.systemContext ? `${systemPrompt(req.systemContext)}\n\n---\n\n${req.prompt}` : req.prompt;
  let messageFile: string | null = null;
  if (tool.viaCmd || prompt.length > MAX_INLINE_PROMPT) {
    messageFile = join(req.cwd, 'message-ia-master.md');
    Deno.writeTextFileSync(messageFile, prompt);
    prompt =
      'Lis le fichier message-ia-master.md du dossier courant : il contient le message d’Antoine ' +
      '(et le contexte). Réponds-y directement, sans commenter le fichier.';
  }
  try {
    const r = await runTool({
      tool,
      args: antigravityArgs({ prompt, model: req.model, conversation: req.resume }),
      cwd: req.cwd,
      signal: req.signal,
      timeoutMs: TIMEOUT_MS,
      onLine: (line) => parseAntigravityLine(line).forEach(req.onEvent),
    });
    if (r.timedOut) return { error: 'Gemini n’a pas fini en 20 minutes : réponse interrompue.' };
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

export const runOfficialTool: ToolRunner = (req) =>
  req.profile.tool === 'claude' ? runClaude(req) : runAntigravity(req);

