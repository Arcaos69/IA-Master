import 'react-native-url-polyfill/auto';
import './storage-polyfill';

import type { Database } from '@ia-master/core';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { AppState, Platform } from 'react-native';

import { fetchAvecRelais } from './relais-web';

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
      global: Platform.OS === 'web' ? { fetch: fetchAvecRelais(url!) } : undefined,
    })
  : null;

// Sur téléphone, le jeton de session ne se renouvelle que pendant que l'app est ouverte : sans cela, une session
// gardée longtemps en arrière-plan serait périmée au retour. (Le navigateur gère déjà cela seul.)
if (supabase && canPersist && Platform.OS !== 'web') {
  const refreshWhileActive = (state: string | null | undefined) => {
    if (state === 'active') supabase.auth.startAutoRefresh();
    else supabase.auth.stopAutoRefresh();
  };
  refreshWhileActive(AppState.currentState);
  AppState.addEventListener('change', refreshWhileActive);
}
