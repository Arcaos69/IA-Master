// Connexion à IA Master (Supabase) avec la session d'Antoine, gardée dans moteur.json.
import type { Database } from '@ia-master/core';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';

import { BUILD_INFO } from './build-info.ts';
import { type EngineConfig, saveConfig } from './config.ts';

export type Db = SupabaseClient<Database>;

export function supabaseSettings(cfg: EngineConfig): { url: string; key: string } | null {
  const url = Deno.env.get('IA_MASTER_SUPABASE_URL') ?? cfg.supabaseUrl ?? BUILD_INFO.supabaseUrl;
  const key = Deno.env.get('IA_MASTER_SUPABASE_KEY') ?? cfg.publishableKey ?? BUILD_INFO.publishableKey;
  return url && key ? { url, key } : null;
}

export function createDb(cfg: EngineConfig): Db {
  const s = supabaseSettings(cfg);
  if (!s) throw new Error('Adresse d’IA Master inconnue : ce moteur a été compilé sans configuration.');
  return createClient<Database>(s.url, s.key, {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: false,
      storage: {
        getItem: (k) => cfg.auth[k] ?? null,
        setItem: (k, v) => {
          cfg.auth[k] = v;
          saveConfig(cfg);
        },
        removeItem: (k) => {
          delete cfg.auth[k];
          saveConfig(cfg);
        },
      },
    },
  });
}
