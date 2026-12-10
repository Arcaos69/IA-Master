// Commandes envoyées depuis l'app à ce moteur : connecter ou déconnecter un compte, vérifier les
// comptes, se mettre à jour. Indispensable pour le serveur dans le cloud, qui n'a ni écran ni clavier.
import { type ApiTool, type EngineCommand, type EngineProfile, isApiTool } from '@ia-master/core';

import { isPlausibleKey, removeKey, saveKey } from './api-keys.ts';
import { claudeConfigDir } from './config.ts';
import { ANTIGRAVITY_PROFILE_ID } from './detect.ts';
import { type AutoAnswer, relayLogin } from './login.ts';
import { IS_WINDOWS, type Resolved, resolveCommand, runTool } from './process.ts';
import { redactSecrets } from './redact.ts';
import { CLAUDE_ENV_TO_REMOVE } from './tools/claude.ts';
import { checkKey } from './tools/openai.ts';
import type { Db } from './supabase.ts';

export type CommandPatch = Partial<Pick<EngineCommand, 'status' | 'url' | 'code' | 'message'>>;

export type CommandStore = {
  /** Passe la commande de « pending » à « running » ; false si un autre l'a déjà prise. */
  claim(id: string): Promise<boolean>;
  update(id: string, patch: CommandPatch): Promise<void>;
  read(id: string): Promise<Pick<EngineCommand, 'status' | 'code'> | null>;
};

export type LoginSpec = {
  tool: Resolved;
  args: string[];
  env?: Record<string, string>;
  removeEnv?: string[];
  stopAfterCodeMs?: number;
  autoAnswers?: AutoAnswer[];
  enter?: string;
};

export type CommandDeps = {
  store: CommandStore;
  profiles: () => EngineProfile[];
  redetect: () => Promise<EngineProfile[]>;
  loginSpec: (profileId: string) => LoginSpec | null;
  logout: (profileId: string) => Promise<void>;
  /** Mise à jour : le moteur s'arrête, le service le relance avec la dernière version. */
  restart: () => void;
  log: (msg: string) => void;
  codePollMs?: number;
  loginTimeoutMs?: number;
  keyTimeoutMs?: number;
  fetchImpl?: typeof fetch;
};

/** Connexion officielle : `claude auth login` (un dossier de configuration par compte) ou Antigravity. */
export function defaultLoginSpec(profileId: string): LoginSpec | null {
  if (profileId === ANTIGRAVITY_PROFILE_ID) {
    const agy = resolveCommand('agy');
    if (!agy) return null;
    // Antigravity se connecte depuis son écran interactif : il lui faut un terminal (fourni par `script`),
    // assez large pour que le lien tienne sur une ligne. On choisit « Google OAuth » à sa place.
    const script = IS_WINDOWS ? null : resolveCommand('script');
    if (!script) return null;
    return {
      tool: script,
      args: ['-qfec', `stty cols 4000 rows 60 2>/dev/null; exec "${agy.path}"`, '/dev/null'],
      env: { TERM: 'xterm-256color' },
      autoAnswers: [{ when: /Select login method/i, send: '\r' }],
      enter: '\r',
      stopAfterCodeMs: 20_000,
    };
  }
  const claude = resolveCommand('claude');
  if (!claude) return null;
  return {
    tool: claude,
    args: ['auth', 'login', '--claudeai'],
    env: { CLAUDE_CONFIG_DIR: claudeConfigDir(profileId) },
    removeEnv: CLAUDE_ENV_TO_REMOVE,
  };
}

export async function defaultLogout(profileId: string): Promise<void> {
  if (profileId === ANTIGRAVITY_PROFILE_ID) return;
  const claude = resolveCommand('claude');
  if (!claude) return;
  await runTool({
    tool: claude,
    args: ['auth', 'logout'],
    env: { CLAUDE_CONFIG_DIR: claudeConfigDir(profileId) },
    removeEnv: CLAUDE_ENV_TO_REMOVE,
    timeoutMs: 30_000,
  });
}

function waitCodeFrom(store: CommandStore, id: string, pollMs: number) {
  return async (signal: AbortSignal): Promise<string | null> => {
    while (!signal.aborted) {
      const row = await store.read(id).catch(() => null);
      if (!row || row.status === 'cancelled') return null;
      if (row.code && row.code.trim()) return row.code;
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, pollMs);
        signal.addEventListener('abort', () => {
          clearTimeout(t);
          resolve();
        }, { once: true });
      });
    }
    return null;
  };
}

/**
 * Ajout d'une IA gratuite. Le moteur passe la commande en « waiting_code » sans lien : l'app n'envoie la clé qu'à ce
 * moment-là (un moteur trop ancien ne répond pas ainsi et ne la reçoit jamais). Elle est effacée de la base dès sa
 * lecture, avant même d'être vérifiée.
 */
async function addAi(cmd: EngineCommand, tool: ApiTool, d: CommandDeps): Promise<void> {
  await d.store.update(cmd.id, { status: 'waiting_code', url: null });
  const timeout = AbortSignal.timeout(d.keyTimeoutMs ?? 2 * 60_000);
  const key = (await waitCodeFrom(d.store, cmd.id, d.codePollMs ?? 1_000)(timeout))?.trim();
  if (!key) {
    if ((await d.store.read(cmd.id))?.status === 'cancelled') return;
    throw new Error('Clé non reçue. Recommence.');
  }
  await d.store.update(cmd.id, { status: 'code_sent', code: null });
  try {
    if (!isPlausibleKey(key)) throw new Error('Ce texte n’est pas une clé : copie-la en entier, sans espace.');
    const check = await checkKey(tool, key, d.fetchImpl);
    if (!check.ok) throw new Error(check.message);
    saveKey(tool, key);
    const profile = (await d.redetect()).find((p) => p.id === tool);
    if (!profile?.ready) throw new Error(profile?.detail ?? 'La clé est enregistrée mais l’IA n’est pas prête.');
    d.log(`✓ ${profile.label} ajouté.`);
    await d.store.update(cmd.id, { status: 'done', code: null, message: `${profile.label} est prêt.` });
  } catch (e) {
    throw new Error(redactSecrets(e instanceof Error ? e.message : String(e), [key]));
  }
}

export async function processCommand(cmd: EngineCommand, d: CommandDeps): Promise<void> {
  if (!(await d.store.claim(cmd.id))) return;
  const fail = (message: string) => d.store.update(cmd.id, { status: 'error', message, code: null });
  try {
    if (cmd.kind === 'refresh') {
      await d.redetect();
      await d.store.update(cmd.id, { status: 'done', message: 'Comptes vérifiés.' });
      return;
    }
    if (cmd.kind === 'update') {
      await d.store.update(cmd.id, { status: 'done', message: 'Redémarrage avec la dernière version…' });
      d.log('Mise à jour demandée depuis IA Master : redémarrage.');
      d.restart();
      return;
    }
    const profileId = cmd.profile_id ?? '';
    const label = d.profiles().find((p) => p.id === profileId)?.label ?? profileId;
    if (!profileId) return void (await fail('Compte non précisé.'));

    if (cmd.kind === 'add_ai') {
      if (!isApiTool(profileId)) return void (await fail('Cette IA n’est pas encore disponible.'));
      return await addAi(cmd, profileId, d);
    }

    if (isApiTool(profileId)) {
      if (cmd.kind !== 'logout') return void (await fail('Cette IA s’ajoute avec une clé, sans connexion.'));
      removeKey(profileId);
      await d.redetect();
      await d.store.update(cmd.id, { status: 'done', message: `${label} retiré : sa clé est effacée du serveur.` });
      return;
    }

    if (cmd.kind === 'logout') {
      await d.logout(profileId);
      await d.redetect();
      await d.store.update(cmd.id, { status: 'done', message: `${label} déconnecté.` });
      return;
    }

    // Connexion
    const spec = d.loginSpec(profileId);
    if (!spec) return void (await fail('L’outil officiel n’est pas installé sur ce moteur.'));
    d.log(`Connexion de ${label} demandée depuis IA Master.`);
    const result = await relayLogin({
      ...spec,
      timeoutMs: d.loginTimeoutMs ?? 15 * 60_000,
      io: {
        showUrl: (url) => d.store.update(cmd.id, { status: 'waiting_code', url }),
        waitCode: waitCodeFrom(d.store, cmd.id, d.codePollMs ?? 2_000),
        // Le code ne reste pas en base une fois transmis.
        codeSent: () => d.store.update(cmd.id, { status: 'code_sent', code: null }),
      },
    });
    const current = await d.store.read(cmd.id).catch(() => null);
    if (current?.status === 'cancelled') return;
    const profiles = await d.redetect();
    const profile = profiles.find((p) => p.id === profileId);
    if (profile?.ready) {
      d.log(`✓ ${profile.label} connecté.`);
      await d.store.update(cmd.id, { status: 'done', code: null, message: `${profile.label} est connecté.` });
    } else {
      const tail = result.output.split('\n').filter(Boolean).slice(-3).join(' ').slice(0, 400);
      await fail(profile?.detail ?? (tail || 'La connexion n’a pas abouti. Réessaie.'));
    }
  } catch (e) {
    await fail(e instanceof Error ? e.message : String(e)).catch(() => {});
  }
}

export function supabaseCommandStore(db: Db): CommandStore {
  return {
    async claim(id) {
      const { data } = await db
        .from('engine_commands')
        .update({ status: 'running' })
        .eq('id', id)
        .eq('status', 'pending')
        .select('id');
      return (data?.length ?? 0) > 0;
    },
    async update(id, patch) {
      const { error } = await db.from('engine_commands').update(patch).eq('id', id);
      if (error) throw new Error(error.message);
    },
    async read(id) {
      const { data } = await db.from('engine_commands').select('status, code').eq('id', id).maybeSingle();
      return data;
    },
  };
}

/** Écoute les commandes de ce moteur (temps réel + vérification régulière). */
export function startCommands(o: { db: Db; engineId: string; deps: Omit<CommandDeps, 'store'> }): { stop: () => Promise<void> } {
  const { db, engineId } = o;
  const deps: CommandDeps = { ...o.deps, store: supabaseCommandStore(db) };
  const busy = new Set<string>();
  let stopped = false;

  const run = (cmd: EngineCommand) => {
    if (stopped || busy.has(cmd.id) || cmd.status !== 'pending') return;
    busy.add(cmd.id);
    processCommand(cmd, deps).finally(() => busy.delete(cmd.id));
  };

  const poll = async () => {
    const { data } = await db
      .from('engine_commands')
      .select('*')
      .eq('engine_id', engineId)
      .eq('status', 'pending')
      .order('created_at')
      .limit(10);
    for (const c of data ?? []) run(c);
  };

  const channel = db
    .channel(`commandes-${engineId}`)
    .on(
      'postgres_changes',
      { event: 'INSERT', schema: 'public', table: 'engine_commands', filter: `engine_id=eq.${engineId}` },
      (payload) => run(payload.new as EngineCommand),
    )
    .subscribe();
  const timer = setInterval(poll, 10_000);
  poll();

  return {
    async stop() {
      stopped = true;
      clearInterval(timer);
      await db.removeChannel(channel);
    },
  };
}
