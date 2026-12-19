// Détecte, sur ce PC, quels outils officiels sont installés et connectés à un compte.
import { API_TOOLS, type EngineProfile } from '@ia-master/core';

import { readKey } from './api-keys.ts';
import { claudeConfigDir, type EngineConfig } from './config.ts';
import { parseJsonLine } from './events.ts';
import { resolveCommand, runTool } from './process.ts';
import { CLAUDE_ENV_TO_REMOVE, CLAUDE_MODELS } from './tools/claude.ts';
import { antigravityWorkerReady, parseAntigravityModels } from './tools/antigravity.ts';
import { detectApiProfile } from './tools/openai.ts';

export const ANTIGRAVITY_PROFILE_ID = 'antigravity';

export async function detectClaude(p: { id: string; label: string; email?: string }): Promise<EngineProfile> {
  const base = { id: p.id, tool: 'claude' as const, label: p.label, models: CLAUDE_MODELS };
  const tool = resolveCommand('claude');
  if (!tool) return { ...base, ready: false, detail: 'Claude Code n’est pas installé sur ce PC.' };
  try {
    const r = await runTool({
      tool,
      args: ['auth', 'status', '--json'],
      env: { CLAUDE_CONFIG_DIR: claudeConfigDir(p.id) },
      removeEnv: CLAUDE_ENV_TO_REMOVE,
      timeoutMs: 30_000,
    });
    const status = parseJsonLine(r.stdout.replace(/\s*\n\s*/g, ' ')) ?? {};
    const method = String(status.authMethod ?? '');
    const email = typeof status.email === 'string' ? status.email : p.email;
    const label = email ? `${p.label} · ${email}` : p.label;
    if (status.loggedIn !== true) {
      return { ...base, label, ready: false, detail: 'Compte pas encore connecté : relance le moteur pour le connecter.' };
    }
    if (/api.?key|console/i.test(method)) {
      return { ...base, label, ready: false, detail: 'Connecté avec une clé API au lieu de ton abonnement Claude.' };
    }
    return { ...base, label, ready: true };
  } catch (e) {
    return { ...base, ready: false, detail: `Claude Code ne répond pas (${e instanceof Error ? e.message : e}).` };
  }
}

export async function detectAntigravity(): Promise<EngineProfile> {
  const base = {
    id: ANTIGRAVITY_PROFILE_ID,
    tool: 'antigravity' as const,
    label: 'Gemini (Google AI Plus, via Antigravity)',
    models: [{ id: '', label: 'Modèle par défaut' }],
  };
  const tool = resolveCommand('agy');
  if (!tool) return { ...base, ready: false, detail: 'Antigravity CLI n’est pas installé sur ce PC.' };
  try {
    const r = await runTool({ tool, args: ['models'], timeoutMs: 60_000 });
    if (r.code !== 0) {
      const out = `${r.stdout}\n${r.stderr}`.toLowerCase();
      const detail = /auth|sign|login|credential/.test(out)
        ? 'Compte Google pas encore connecté : relance le moteur pour le connecter.'
        : `Antigravity ne répond pas (code ${r.code}).`;
      return { ...base, ready: false, detail };
    }
    return { ...base, ready: true, models: [...base.models, ...parseAntigravityModels(r.stdout)], worker_ready: antigravityWorkerReady() };
  } catch (e) {
    return { ...base, ready: false, detail: `Antigravity ne répond pas (${e instanceof Error ? e.message : e}).` };
  }
}

export async function detectProfiles(cfg: EngineConfig, fetchImpl: typeof fetch = fetch): Promise<EngineProfile[]> {
  const list = await Promise.all([
    ...cfg.claudeProfiles.map((p) => detectClaude(p)),
    ...(cfg.antigravity ? [detectAntigravity()] : []),
    // IA gratuites dont la clé est enregistrée, après les comptes (jamais le choix par défaut devant eux).
    ...API_TOOLS.flatMap((tool) => {
      const key = readKey(tool);
      return key ? [detectApiProfile(tool, key, fetchImpl)] : [];
    }),
  ]);
  return list;
}
