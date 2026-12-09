// Aides communes aux tests qui utilisent le vrai git.

export async function sh(cwd: string, ...args: string[]): Promise<string> {
  const out = await new Deno.Command('git', {
    args: ['-c', 'user.name=T', '-c', 'user.email=t@example.com', '-c', 'init.defaultBranch=main', ...args],
    cwd,
    stdout: 'piped',
    stderr: 'piped',
  }).output();
  if (!out.success) throw new Error(`git ${args.join(' ')} : ${new TextDecoder().decode(out.stderr)}`);
  return new TextDecoder().decode(out.stdout);
}

/** Attend qu'une condition soit vraie (sondage toutes les 20 ms) : pas de pause fixe qui casse sur une machine chargée. */
export async function waitFor(condition: () => boolean, what = 'la condition', timeoutMs = 20_000): Promise<void> {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > timeoutMs) throw new Error(`Délai dépassé : ${what} n’est jamais arrivé.`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

/** Un « GitHub » local : dépôt nu avec un commit sur main. Renvoie son chemin. */
export async function makeRemote(root: string): Promise<string> {
  const bare = `${root}/remote.git`;
  const seed = `${root}/seed`;
  Deno.mkdirSync(bare);
  Deno.mkdirSync(seed);
  await sh(bare, 'init', '--bare', '-b', 'main');
  await sh(seed, 'init', '-b', 'main');
  Deno.writeTextFileSync(`${seed}/README.md`, '# Projet\n');
  await sh(seed, 'add', '-A');
  await sh(seed, 'commit', '-m', 'Départ');
  await sh(seed, 'push', bare, 'main');
  return bare;
}

/** Tous les fichiers sous `dir` (dossier .git compris) qui contiennent l'un des textes ; les contenus compressés ne comptent pas. */
export function filesContaining(dir: string, needles: string[]): string[] {
  const hits: string[] = [];
  const walk = (d: string) => {
    for (const e of Deno.readDirSync(d)) {
      const p = `${d}/${e.name}`;
      if (e.isDirectory) walk(p);
      else if (e.isFile) {
        const text = new TextDecoder('latin1').decode(Deno.readFileSync(p));
        if (needles.some((n) => text.includes(n))) hits.push(p);
      }
    }
  };
  walk(dir);
  return hits;
}
