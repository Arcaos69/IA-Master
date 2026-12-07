import 'react-native-url-polyfill/auto';
import 'expo-sqlite/localStorage/install';

import type { Database } from '@ia-master/core';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';

const url = process.env.EXPO_PUBLIC_SUPABASE_URL;
const publishableKey = process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY;

// Pendant le rendu statique du web (Node), il n'y a ni fenêtre ni localStorage : pas de session.
const canPersist = typeof localStorage !== 'undefined';

/** Faux tant que .env.local n'est pas rempli : l'app affiche alors un écran d'aide. */
export const isSupabaseConfigured = Boolean(url && publishableKey);

export const supabase: SupabaseClient<Database> | null = isSupabaseConfigured
  ? createClient<Database>(url!, publishableKey!, {
      auth: {
        storage: canPersist ? localStorage : undefined,
        autoRefreshToken: canPersist,
        persistSession: canPersist,
        detectSessionInUrl: false,
      },
    })
  : null;
