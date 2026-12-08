// Connexion d'un compte à distance : l'outil officiel affiche un lien de connexion, Antoine l'ouvre
// (téléphone ou ordinateur), se connecte chez Anthropic ou Google, puis recopie dans IA Master le
// code affiché ; le moteur le transmet à l'outil. La connexion passe entièrement par la page officielle.
import type { Resolved } from './process.ts';
import { buildCommand } from './process.ts';

export type LoginIo = {
  /** Publie le lien à ouvrir ; renvoie quand c'est fait. */
  showUrl(url: string): Promise<void>;
  /** Attend le code recopié par Antoine (null : abandon ou délai dépassé). */
  waitCode(signal: AbortSignal): Promise<string | null>;
  /** Le code a été transmis à l'outil (il doit être effacé de la base). */
  codeSent(): Promise<void>;
};

export type LoginResult = { ok: boolean; output: string };

const URL_RE = /https:\/\/[^\s"'<>]+(?=\s)/;

/** Retire les séquences de contrôle du terminal (couleurs, liens OSC 8, déplacements du curseur). */
export function stripAnsi(text: string): string {
  return text
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    .replace(/\x1b\[[0-9;?<>=]*[ -\/]*[@-~]/g, '')
    .replace(/\x1b[@-Z\\-_]/g, '')
    .replace(/\r/g, '\n');
}

/** Réponse automatique à un écran de l'outil (ex. choisir « Google OAuth » dans Antigravity). */
export type AutoAnswer = { when: RegExp; send: string };

export async function relayLogin(o: {
  tool: Resolved;
  args: string[];
  env?: Record<string, string>;
  removeEnv?: string[];
  io: LoginIo;
  timeoutMs?: number;
  /** Outils interactifs qui ne se ferment pas seuls après la connexion : arrêt N ms après le code. */
  stopAfterCodeMs?: number;
  autoAnswers?: AutoAnswer[];
  /** Fin de ligne après le code : « \r » dans un terminal simulé. */
  enter?: string;
}): Promise<LoginResult> {
  const { command, args, raw } = buildCommand(o.tool, o.args);
  const env: Record<string, string> = { ...Deno.env.toObject(), ...(o.env ?? {}), BROWSER: Deno.build.os === 'windows' ? '' : '/bin/false' };
  for (const k of o.removeEnv ?? []) delete env[k];
  const child = new Deno.Command(command, {
    args,
    env,
    clearEnv: true,
    stdin: 'piped',
    stdout: 'piped',
    stderr: 'piped',
    windowsRawArguments: raw,
  }).spawn();

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), o.timeoutMs ?? 15 * 60_000);
  let output = '';
  let urlSent = false;
  let stopTimer: ReturnType<typeof setTimeout> | undefined;
  let codeTask: Promise<void> | null = null;
  const writer = child.stdin.getWriter();

  const pending = [...(o.autoAnswers ?? [])];
  const onChunk = (chunk: string) => {
    // Un écran interactif se redessine sans cesse : on ne garde que la fin.
    output = (output + chunk).slice(-100_000);
    const clean = stripAnsi(output);
    for (const a of [...pending]) {
      if (!a.when.test(clean)) continue;
      pending.splice(pending.indexOf(a), 1);
      writer.write(new TextEncoder().encode(a.send)).catch(() => {});
    }
    if (urlSent) return;
    const m = clean.match(URL_RE);
    if (!m) return;
    urlSent = true;
    codeTask = (async () => {
      await o.io.showUrl(m[0]);
      const code = await o.io.waitCode(ctrl.signal);
      if (code === null) {
        try {
          child.kill();
        } catch {
          // déjà terminé
        }
        return;
      }
      await writer.write(new TextEncoder().encode(`${code.trim()}${o.enter ?? '\n'}`)).catch(() => {});
      await o.io.codeSent();
      if (o.stopAfterCodeMs !== undefined && !ctrl.signal.aborted) {
        stopTimer = setTimeout(() => {
          try {
            child.kill();
          } catch {
            // déjà terminé
          }
        }, o.stopAfterCodeMs);
      }
    })();
  };

  const read = async (stream: ReadableStream<Uint8Array>) => {
    for await (const chunk of stream.pipeThrough(new TextDecoderStream())) onChunk(chunk);
  };
  const reading = Promise.all([read(child.stdout), read(child.stderr)]);
  const status = await Promise.race([
    child.status,
    new Promise<Deno.CommandStatus>((resolve) =>
      ctrl.signal.addEventListener('abort', () => {
        try {
          child.kill();
        } catch {
          // déjà terminé
        }
        child.status.then(resolve);
      }),
    ),
  ]);
  clearTimeout(timer);
  clearTimeout(stopTimer);
  ctrl.abort();
  await Promise.race([reading, new Promise((r) => setTimeout(r, 1000))]);
  await (codeTask ?? Promise.resolve()).catch(() => {});
  await writer.close().catch(() => {});
  return { ok: status.code === 0, output: stripAnsi(output).trim() };
}
