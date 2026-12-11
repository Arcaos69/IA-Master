import { GITHUB_DEVICE_PAGE } from '@ia-master/core';
import * as Clipboard from 'expo-clipboard';
import { useState } from 'react';
import { ActivityIndicator, Image, Pressable, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Button } from '@/components/ui/button';
import { Accent, Fonts, Radius, Spacing, Tap } from '@/constants/theme';
import { useGithub } from '@/hooks/use-github';
import { useGithubConnect } from '@/hooks/use-github-connect';
import { useTheme } from '@/hooks/use-theme';
import { disconnectGithub, githubStatus, openUrl } from '@/lib/github';
import { errorMessage } from '@/lib/errors';

/** « GitHub » : relie le GitHub d'Antoine par un code à taper sur github.com (aucun mot de passe, aucune clé). */
export function GithubCard() {
  const theme = useTheme();
  const status = useGithub(githubStatus);
  const connect = useGithubConnect(() => {
    status.reload();
  });
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const connected = status.data?.connected ? status.data : null;
  const phase = connect.phase;
  const waiting = phase.kind === 'waiting' ? phase.code : null;
  const missingRepo = connected !== null && !connected.expired && !connected.has_repo_scope;
  // Exactement false : une ancienne version de la fonction ne renvoie pas ce champ.
  const missingWorkflow =
    connected !== null && !connected.expired && connected.has_repo_scope && connected.has_workflow_scope === false;

  async function disconnect() {
    connect.cancel();
    setBusy(true);
    setError(null);
    try {
      await disconnectGithub();
      await status.reload();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  async function copy(code: string) {
    await Clipboard.setStringAsync(code);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  return (
    <ThemedView type="backgroundElement" style={styles.card}>
      <ThemedText type="smallBold">GitHub</ThemedText>

      {waiting ? (
        <View style={styles.steps}>
          <ThemedText type="small">1. Ouvre la page de GitHub où l’on tape le code :</ThemedText>
          <Pressable role="link" onPress={() => openUrl(waiting.verification_uri || GITHUB_DEVICE_PAGE)} style={Tap}>
            <ThemedText type="linkPrimary">Ouvrir github.com/login/device</ThemedText>
          </Pressable>
          <ThemedText type="small">2. Tape ce code, puis valide :</ThemedText>
          <View style={[styles.codeBox, { borderColor: Accent.primary, backgroundColor: theme.background }]}>
            <ThemedText
              type="figure"
              selectable
              aria-label={`Code GitHub : ${waiting.user_code.split('').join(' ')}`}
              style={styles.code}>
              {waiting.user_code}
            </ThemedText>
            <Button
              variant="outline"
              label={copied ? 'Copié ✓' : 'Copier'}
              aria-label="Copier le code GitHub"
              onPress={() => copy(waiting.user_code)}
            />
          </View>
          <View style={styles.row}>
            <ActivityIndicator color={Accent.primary} />
            <ThemedText type="small" themeColor="textSecondary" style={styles.grow}>
              En attente de ton accord sur GitHub. IA Master se connecte tout seul dès que c’est fait. Le code
              est valable 15 minutes.
            </ThemedText>
          </View>
          <Pressable role="button" aria-label="Annuler la connexion à GitHub" onPress={connect.cancel} style={Tap}>
            <ThemedText type="small" style={styles.danger}>
              Annuler
            </ThemedText>
          </Pressable>
        </View>
      ) : connected ? (
        <>
          <View style={styles.row}>
            {connected.avatar_url ? (
              <Image
                source={{ uri: connected.avatar_url }}
                style={[styles.avatar, { backgroundColor: theme.backgroundSelected }]}
                accessibilityLabel={`Photo de ${connected.login}`}
              />
            ) : (
              <View style={[styles.avatar, { backgroundColor: theme.backgroundSelected }]} />
            )}
            <View style={styles.grow}>
              <ThemedText type="smallBold">{connected.login}</ThemedText>
              <View style={styles.row}>
                <View
                  style={[styles.dot, { backgroundColor: connected.expired ? Accent.danger : Accent.success }]}
                />
                <ThemedText type="small" themeColor="textSecondary">
                  {connected.expired ? 'Connexion expirée' : 'GitHub connecté'}
                </ThemedText>
              </View>
            </View>
          </View>
          {connected.expired ? (
            <ThemedText type="small">
              La connexion à GitHub a expiré : reconnecte GitHub pour revoir tes projets et laisser le Master lire ton
              code.
            </ThemedText>
          ) : (
            <ThemedText type="small" themeColor="textSecondary">
              Tes projets peuvent afficher leurs commits, leurs PR et l’état des tests, et le Master peut lire le code.
              Pour un chantier, IA Master pousse seulement sa propre branche « ia-master/… » et ouvre une PR : il ne
              touche jamais à tes autres branches. Les droits demandés à GitHub comprennent la création
              d’automatisations (GitHub Actions).
            </ThemedText>
          )}
          {(missingRepo || missingWorkflow) && (
            <View style={[styles.notice, { backgroundColor: theme.background }]}>
              <ThemedText type="smallBold">Une autorisation à ajouter</ThemedText>
              <ThemedText type="small">
                {missingRepo
                  ? 'IA Master a besoin du droit de lire et d’écrire tes dépôts.'
                  : 'IA Master a besoin du droit de créer des automatisations GitHub pour fabriquer tes applications PC et Android.'}{' '}
                Reconnecte GitHub une fois, en acceptant ce que GitHub demande.
              </ThemedText>
              <View style={styles.row}>
                <Button label="Reconnecter GitHub" loading={phase.kind === 'starting'} onPress={connect.start} />
              </View>
            </View>
          )}
          {phase.kind === 'expired' && (
            <ThemedText type="small" style={styles.danger}>
              Le code a expiré ou a été remplacé : rien n’a changé. Tu peux recommencer avec « Reconnecter GitHub ».
            </ThemedText>
          )}
          {phase.kind === 'denied' && (
            <ThemedText type="small" style={styles.danger}>
              Tu as refusé l’accès sur GitHub : rien n’a changé. Tu peux recommencer quand tu veux.
            </ThemedText>
          )}
          <View style={styles.row}>
            {connected.expired && (
              <Button label="Reconnecter GitHub" loading={phase.kind === 'starting'} onPress={connect.start} />
            )}
            <Button variant="secondary" label="Déconnecter" loading={busy} onPress={disconnect} />
          </View>
          <ThemedText type="small" themeColor="textSecondary">
            Pour retirer aussi l’autorisation côté GitHub : GitHub, Paramètres, Applications, « IA Master ».
          </ThemedText>
        </>
      ) : (
        <>
          <ThemedText type="small" themeColor="textSecondary">
            Relie ton GitHub pour voir l’avancement de chaque projet (commits, PR, tests) et laisser le Master lire
            ton code, même privé. Aucun mot de passe : GitHub te donne un code à taper. Pour un chantier, IA Master
            pousse seulement sa propre branche « ia-master/… » et ouvre une PR : il ne touche jamais à tes autres branches.
            Les droits demandés à GitHub comprennent la création d’automatisations (GitHub Actions).
          </ThemedText>
          {status.loading && !status.error && (
            <ThemedText type="small" themeColor="textSecondary">
              Vérification…
            </ThemedText>
          )}
          {phase.kind === 'expired' && (
            <ThemedText type="small" style={styles.danger}>
              Le code a expiré. Appuie à nouveau sur « Connecter GitHub ».
            </ThemedText>
          )}
          {phase.kind === 'denied' && (
            <ThemedText type="small" style={styles.danger}>
              Tu as refusé l’accès sur GitHub : rien n’a été connecté. Tu peux recommencer quand tu veux.
            </ThemedText>
          )}
          {!status.loading && (
            <View style={styles.row}>
              <Button label="Connecter GitHub" loading={phase.kind === 'starting'} onPress={connect.start} />
            </View>
          )}
        </>
      )}

      {phase.kind === 'error' && <ThemedText style={styles.danger}>{phase.message}</ThemedText>}
      {status.error && !connected && !waiting && <ThemedText style={styles.danger}>{status.error.message}</ThemedText>}
      {error && <ThemedText style={styles.danger}>{error}</ThemedText>}
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  card: { padding: Spacing.three, borderRadius: Radius.large, gap: Spacing.two },
  steps: { gap: Spacing.two },
  notice: {
    gap: Spacing.two,
    borderWidth: 1.5,
    borderColor: Accent.primary,
    borderRadius: Radius.large,
    padding: Spacing.three,
  },
  row: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: Spacing.three },
  grow: { flex: 1, gap: Spacing.half },
  avatar: { width: 40, height: 40, borderRadius: Radius.medium },
  dot: { width: 8, height: 8, borderRadius: 4 },
  codeBox: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: Spacing.three,
    borderWidth: 1.5,
    borderRadius: Radius.large,
    padding: Spacing.three,
  },
  code: { fontFamily: Fonts.monoBold, fontSize: 36, lineHeight: 42, letterSpacing: 4 },
  danger: { color: Accent.danger },
});
