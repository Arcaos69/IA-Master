import type { Engine } from '@ia-master/core';
import { Linking, Platform, StyleSheet, View } from 'react-native';
import * as WebBrowser from 'expo-web-browser';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { Button } from '@/components/ui/button';
import { Accent, Spacing, Radius } from '@/constants/theme';
import { useEngines } from '@/hooks/use-engines';
import { deleteEngine, ENGINE_DOWNLOAD_URL } from '@/lib/chat';

function open(url: string) {
  if (Platform.OS === 'web') Linking.openURL(url);
  else WebBrowser.openBrowserAsync(url);
}

function lastSeen(engine: Engine): string {
  const d = new Date(engine.last_seen_at);
  if (d.getTime() <= 0) return 'arrêté';
  return `vu le ${d.toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })}`;
}

export function OnlineDot({ online }: { online: boolean }) {
  return <View style={[styles.dot, { backgroundColor: online ? Accent.success : Accent.muted }]} />;
}

/** « Mon PC » : état du moteur local, comptes prêts, et comment l'installer. */
export function EngineStatusCard({ compact = false }: { compact?: boolean }) {
  const all = useEngines();
  const { isOnline, error, reload } = all;
  // Réglages : seulement les PC (les serveurs ont leur propre carte). Discussions : tous les moteurs.
  const engines = compact ? all.engines : all.engines.filter((e) => e.kind !== 'server');

  return (
    <ThemedView type="backgroundElement" style={styles.card}>
      <ThemedText type="smallBold">{compact ? 'Mes moteurs IA' : 'Mon PC (facultatif)'}</ThemedText>
      {error && <ThemedText style={styles.error}>{error}</ThemedText>}
      {!compact && (
        <ThemedText type="small" themeColor="textSecondary">
          Le moteur n’est PAS l’application IA Master. C’est un programme technique facultatif, qui s’ouvre dans une
          fenêtre noire. Il est inutile si tu as un serveur IA.
        </ThemedText>
      )}
      {engines.length === 0 ? (
        compact ? (
          <ThemedText type="small">
            Pour discuter avec Claude et Gemini ici, avec tes abonnements, installe ton serveur IA gratuit : onglet
            Réglages, « Serveur et comptes ».
          </ThemedText>
        ) : (
          <InstallSteps />
        )
      ) : (
        engines.map((engine) => {
          const online = isOnline(engine);
          return (
            <View key={engine.id} style={styles.engine}>
              <View style={styles.row}>
                <OnlineDot online={online} />
                <ThemedText type="smallBold">{engine.name}</ThemedText>
                <ThemedText type="small" themeColor="textSecondary">
                  {online ? 'en ligne' : `hors ligne (${lastSeen(engine)})`}
                </ThemedText>
              </View>
              {!compact &&
                engine.profiles.map((p) => (
                  <ThemedText key={p.id} type="small" themeColor={p.ready ? 'text' : 'textSecondary'}>
                    {p.ready ? '✓' : '✗'} {p.label}
                    {!p.ready && p.detail ? ` : ${p.detail}` : ''}
                  </ThemedText>
                ))}
              {!compact && !online && (
                <View style={styles.row}>
                  <ThemedText type="small" themeColor="textSecondary">
                    {engine.kind === 'server' ? 'Voir Réglages, « Serveur et comptes ».' : 'Rallume ton PC ou relance « IA Master - moteur ».'}
                  </ThemedText>
                  {engine.kind !== 'server' && (
                    <Button variant="secondary" label="Retirer ce PC" onPress={() => deleteEngine(engine.id).then(reload)} />
                  )}
                </View>
              )}
            </View>
          );
        })
      )}
      {!compact && engines.length > 0 && (
        <ThemedText type="small" themeColor="textSecondary">
          Pour mettre à jour le moteur ou l’installer sur un autre PC, télécharge la dernière version.
        </ThemedText>
      )}
      {!compact && (
        <View style={styles.row}>
          <Button
            variant="secondary"
            label="Télécharger le moteur pour Windows"
            onPress={() => open(ENGINE_DOWNLOAD_URL)}
          />
        </View>
      )}
    </ThemedView>
  );
}

function InstallSteps() {
  return (
    <View style={styles.steps}>
      <ThemedText type="small">
        Alternative au serveur : installer le moteur sur ton PC Windows (il ne marche alors que quand le PC est
        allumé) :
      </ThemedText>
      <ThemedText type="small">1. Télécharge « ia-master-moteur.exe » avec le bouton ci-dessous.</ThemedText>
      <ThemedText type="small">
        2. Double-clique dessus. Si Windows affiche « Windows a protégé votre ordinateur », clique « Informations
        complémentaires » puis « Exécuter quand même ».
      </ThemedText>
      <ThemedText type="small">
        3. Réponds aux questions : ton e-mail IA Master, puis la connexion de tes comptes Claude et Google dans le
        navigateur.
      </ThemedText>
      <ThemedText type="small" themeColor="textSecondary">
        Ensuite, laisse la fenêtre ouverte (réduite) : tu peux discuter depuis ton téléphone tant que le PC est allumé.
      </ThemedText>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { padding: Spacing.three, borderRadius: Radius.large, gap: Spacing.two },
  engine: { gap: Spacing.one },
  steps: { gap: Spacing.one },
  row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: Spacing.two },
  dot: { width: 10, height: 10, borderRadius: 5 },
  error: { color: Accent.danger },
});
