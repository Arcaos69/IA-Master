// GitHub : tout passe par la fonction Edge « github » (connexion par code, lecture des dépôts).
// Le jeton GitHub n'arrive jamais ici : il reste dans Vault, côté serveur.
import type { CiState, GithubActivity, GithubRepo } from '@ia-master/core';
import { Linking, Platform } from 'react-native';
import * as WebBrowser from 'expo-web-browser';

import { supabase } from '@/lib/supabase';

function client() {
  if (!supabase) throw new Error('Supabase n’est pas configuré');
  return supabase;
}

/** Erreur de la fonction « github » : `code` dit quoi faire (not_connected, reconnect, not_found, rate_limited…). */
export class GithubError extends Error {
  constructor(
    message: string,
    readonly code: string,
  ) {
    super(message);
  }
}

/** GitHub n'est pas relié, ou la connexion a expiré : il faut passer par Réglages. */
export const needsConnection = (e: unknown): boolean =>
  e instanceof GithubError && (e.code === 'not_connected' || e.code === 'reconnect');

async function call<T>(body: Record<string, unknown>): Promise<T> {
  const { data, error } = await client().functions.invoke<T>('github', { body });
  if (error) {
    const detail = await (error as { context?: Response }).context?.json?.().catch(() => null);
    throw new GithubError(
      typeof detail?.error === 'string' ? detail.error : 'Impossible de joindre GitHub pour le moment. Réessaie.',
      typeof detail?.code === 'string' ? detail.code : 'network',
    );
  }
  return data as T;
}

export type GithubStatus =
  | { connected: false }
  | {
      connected: true;
      /** Jeton périmé : il faut se reconnecter. */
      expired: boolean;
      login: string;
      avatar_url: string;
      scopes: string[];
      has_repo_scope: boolean;
    };

export const githubStatus = () => call<GithubStatus>({ action: 'status' });

export type DeviceCode = { user_code: string; verification_uri: string; interval: number; expires_in: number };
export const startGithubConnect = () => call<DeviceCode>({ action: 'start' });

export type PollResult =
  | { status: 'pending'; interval: number }
  | { status: 'connected'; login: string; avatar_url: string }
  | { status: 'expired' | 'denied' };
export const pollGithubConnect = () => call<PollResult>({ action: 'poll' });

export const disconnectGithub = () => call<{ connected: false }>({ action: 'disconnect' });

export const listGithubRepos = async (): Promise<GithubRepo[]> => (await call<{ repos: GithubRepo[] }>({ action: 'repos' })).repos;

export const getGithubActivity = async (repo: string): Promise<GithubActivity> =>
  (await call<{ activity: GithubActivity }>({ action: 'activity', repo })).activity;

export type CiLine = { state: CiState; total: number; pending: number; failed: string[] } | { error: string };
export const getGithubCi = async (repos: string[]): Promise<Record<string, CiLine>> =>
  (await call<{ ci: Record<string, CiLine> }>({ action: 'ci', repos })).ci;

/** Ouvre un lien : nouvel onglet sur le web, navigateur intégré sur mobile. */
export function openUrl(url: string) {
  if (Platform.OS === 'web') Linking.openURL(url);
  else WebBrowser.openBrowserAsync(url);
}
