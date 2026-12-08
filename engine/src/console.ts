// Petites aides pour dialoguer dans la fenêtre du moteur.
const enc = new TextEncoder();

export function say(text = ''): void {
  console.log(text);
}

export function ask(question: string, fallback = ''): string {
  const answer = prompt(question);
  return (answer ?? '').trim() || fallback;
}

export function yes(question: string, byDefault = true): boolean {
  const a = ask(`${question} ${byDefault ? '(O/n)' : '(o/N)'}`).toLowerCase();
  if (!a) return byDefault;
  return a.startsWith('o') || a.startsWith('y');
}

/** Lit un mot de passe sans l'afficher. */
export async function askSecret(question: string): Promise<string> {
  if (!Deno.stdin.isTerminal()) return ask(question);
  Deno.stdout.writeSync(enc.encode(`${question} `));
  Deno.stdin.setRaw(true);
  const chars: string[] = [];
  const buf = new Uint8Array(64);
  try {
    outer: while (true) {
      const n = await Deno.stdin.read(buf);
      if (n === null) break;
      for (const ch of new TextDecoder().decode(buf.subarray(0, n))) {
        if (ch === '\r' || ch === '\n') break outer;
        if (ch === '\u0003') {
          Deno.stdin.setRaw(false);
          Deno.exit(130);
        }
        if (ch === '\u007f' || ch === '\b') chars.pop();
        else if (ch >= ' ') chars.push(ch);
      }
    }
  } finally {
    Deno.stdin.setRaw(false);
    Deno.stdout.writeSync(enc.encode('\n'));
  }
  return chars.join('');
}

export function pause(message = 'Appuie sur Entrée pour fermer.'): void {
  prompt(message);
}

export function time(): string {
  return new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
}
