// « Réveil » : quand le jeton OAuth d'un compte Claude est expiré, le moteur demande à Claude Code de le renouveler
// lui-même (le moteur ne touche jamais à .credentials.json). Aucune commande vérifiable de Claude Code ne le fait sans
// appeler un modèle : on lance donc la plus petite demande possible (Haiku, un seul tour, aucun outil, aucun serveur
// MCP, prompt système d'une ligne, aucune session gardée). Rien n'est écrit dans les discussions : seules les limites
// lues dans la réponse sont enregistrées, comme pour le « hello ».
import type { EngineProfile } from '@ia-master/core';

import { workspaceDir } from './config.ts';
import { resolveCommand, runTool } from './process.ts';
import { type QuotaWrite, quotaFromLimit } from './quotas.ts';
import { claudeEnv } from './runners.ts';
import { CLAUDE_ENV_TO_REMOVE, explainClaudeError, parseClaudeLine } from './tools/claude.ts';

const WAKE_TIMEOUT_MS = 90_000;

export const CLAUDE_WAKE_ARGS = [
  '-p',
  '--output-format', 'stream-json',
  '--verbose',
  '--model', 'haiku',
  '--max-turns', '1',
  // Chaîne vide : aucun outil.
  '--tools', '',
  '--strict-mcp-config',
  '--no-session-persistence',
  '--system-prompt', 'Réponds seulement : ok',
];

export type ClaudeWakeDeps = {
  save: (q: QuotaWrite) => Promise<void>;
  log: (msg: string) => void;
  cwd?: string;
  timeoutMs?: number;
};

/** Renvoie le réveil d'un compte : rien si Claude Code a répondu, sinon le message d'erreur. */
export function createClaudeWake(deps: ClaudeWakeDeps) {
  return async (profile: EngineProfile, signal: AbortSignal): Promise<string | undefined> => {
    const tool = resolveCommand('claude');
    if (!tool) return 'Claude Code n’est pas installé.';
    const cwd = deps.cwd ?? workspaceDir('reveil');
    Deno.mkdirSync(cwd, { recursive: true });
    let error: string | undefined;
    const saves: Promise<void>[] = [];
    const r = await runTool({
      tool,
      args: CLAUDE_WAKE_ARGS,
      env: claudeEnv(profile.id),
      removeEnv: CLAUDE_ENV_TO_REMOVE,
      cwd,
      stdin: 'ok',
      signal,
      timeoutMs: deps.timeoutMs ?? WAKE_TIMEOUT_MS,
      onLine: (line) => {
        for (const e of parseClaudeLine(line)) {
          if (e.kind === 'limit') {
            const q = quotaFromLimit(profile, e);
            if (q) saves.push(deps.save(q).catch((err) => deps.log(`Quota non enregistré : ${err instanceof Error ? err.message : err}`)));
          } else if (e.kind === 'final' && e.error) error = e.error;
        }
      },
    });
    await Promise.all(saves);
    if (r.timedOut) return 'pas de réponse dans le délai';
    if (r.code !== 0 && !r.aborted) error ??= explainClaudeError(r.stderr.trim().slice(-300));
    return error;
  };
}
