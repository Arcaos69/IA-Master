// Sonde (CI) : la connexion d'Antigravity sans écran affiche-t-elle bien un lien officiel ?
// N'utilise aucun compte : on s'arrête dès que le lien est obtenu.
import { defaultLoginSpec } from '../src/commands.ts';
import { relayLogin } from '../src/login.ts';

const spec = defaultLoginSpec('antigravity');
if (!spec) {
  console.log('agy ou script introuvable');
  Deno.exit(1);
}
let url = '';
const r = await relayLogin({
  ...spec,
  timeoutMs: 60_000,
  io: {
    showUrl: async (u) => void (url = u),
    waitCode: async () => null,
    codeSent: async () => {},
  },
});
const u = url ? new URL(url) : null;
console.log(u ? `LIEN OK : ${u.origin}${u.pathname} (paramètres : ${[...u.searchParams.keys()].join(', ')})` : 'AUCUN LIEN');
console.log('--- fin de l’écran :');
console.log(r.output.split('\n').map((l) => l.trimEnd()).filter(Boolean).slice(-25).join('\n'));
Deno.exit(u ? 0 : 1);
