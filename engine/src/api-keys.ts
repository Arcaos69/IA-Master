// Clés API des IA gratuites : un fichier par IA dans le dossier du moteur, lisible par lui seul (droits 600).
// Elles ne sont jamais journalisées ni renvoyées à l'app.
import type { ApiTool } from '@ia-master/core';

import { dataDir, join } from './config.ts';
import { IS_WINDOWS } from './process.ts';

const keysDir = () => join(dataDir(), 'cles');
export const keyPath = (tool: ApiTool) => join(keysDir(), `${tool}.key`);

export function readKey(tool: ApiTool): string | null {
  try {
    return Deno.readTextFileSync(keyPath(tool)).trim() || null;
  } catch (e) {
    if (e instanceof Deno.errors.NotFound) return null;
    throw e;
  }
}

export function saveKey(tool: ApiTool, key: string): void {
  Deno.mkdirSync(keysDir(), { recursive: true, mode: 0o700 });
  // Fichier neuf (droits 600 dès sa création) puis renommage : jamais de clé dans un fichier plus ouvert.
  const tmp = `${keyPath(tool)}.${crypto.randomUUID()}.tmp`;
  Deno.writeTextFileSync(tmp, key, { mode: 0o600, createNew: true });
  if (!IS_WINDOWS) Deno.chmodSync(tmp, 0o600);
  Deno.renameSync(tmp, keyPath(tool));
}

export function removeKey(tool: ApiTool): void {
  try {
    Deno.removeSync(keyPath(tool));
  } catch (e) {
    if (!(e instanceof Deno.errors.NotFound)) throw e;
  }
}

/** Une clé plausible : ni espace ni caractère spécial (elle part dans un en-tête HTTP). */
export function isPlausibleKey(key: string): boolean {
  return /^[\x21-\x7e]{10,500}$/.test(key);
}
