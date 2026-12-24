import { type Engine, type EngineCommand, type EngineProfile, isApiTool } from '@ia-master/core';
import * as Clipboard from 'expo-clipboard';
import * as WebBrowser from 'expo-web-browser';
import { useEffect, useState } from 'react';
import { Linking, Platform, StyleSheet, View } from 'react-native';

import { AiCatalog } from '@/components/ai-catalog';
import { OnlineDot } from '@/components/engine-status';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { AsyncButton, Button } from '@/components/ui/button';
import { Chip } from '@/components/ui/chip';
import { Collapsible } from '@/components/ui/collapsible';
import { TextField } from '@/components/ui/text-field';
import { Accent, Spacing, Radius } from '@/constants/theme';
import { useEngines } from '@/hooks/use-engines';
import { useScreenActive } from '@/hooks/use-screen-active';
import { deleteEngine } from '@/lib/chat';
import { errorMessage } from '@/lib/errors';
import {
  cancelCommand,
  createServerSetup,
  latestPairing,
  type PairingStatus,
  revokePairings,
  listCommands,
  sendCommand,
  sendLoginCode,
  watchCommands,
} from '@/lib/server';

function open(url: string) {
  if (Platform.OS === 'web') Linking.openURL(url);
  else WebBrowser.openBrowserAsync(url);
}

/** « Mon serveur IA » : moteur permanent dans le cloud, comptes connectés depuis l'app. */
export function ServerCard() {
  const { engines, isOnline, reload } = useEngines();
  const servers = engines.filter((e) => e.kind === 'server');
  const [commands, setCommands] = useState<EngineCommand[]>([]);
  const [error, setError] = useState<string | null>(null);
  const ids = servers.map((s) => s.id).join(',');

  const [tick, setTick] = useState(0);
  const [pairing, setPairing] = useState<PairingStatus | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const active = useScreenActive();

  useEffect(() => {
    if (!active) return;
    let alive = true;
    const load = () =>
      latestPairing()
        .then((p) => alive && (setPairing(p), setNow(Date.now())))
        .catch(() => {});
    const first = setTimeout(load, 0);
    const timer = setInterval(load, 30_000);
    return () => {
      alive = false;
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [active, tick]);
  // Script créé il y a plus de 12 minutes et jamais utilisé : le serveur n'a pas réussi à joindre IA Master.
  const stuck =
    !!pairing && !pairing.used_at && now - new Date(pairing.created_at).getTime() > 12 * 60_000 && !servers.some(isOnline);

  useEffect(() => {
    if (!active) return;
    let alive = true;
    const load = async () => {
      try {
        const list = await listCommands(ids ? ids.split(',') : []);
        if (alive) setCommands(list);
      } catch (e) {
        if (alive) setError(errorMessage(e));
      }
    };
    const first = setTimeout(load, 0);
    const stop = watchCommands(load);
    return () => {
      alive = false;
      clearTimeout(first);
      stop();
    };
  }, [active, ids, tick]);

  async function act(action: () => Promise<void>) {
    setError(null);
    try {
      await action();
      setTick((t) => t + 1);
      await reload();
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  return (
    <ThemedView type="backgroundElement" style={styles.card}>
      <ThemedText type="smallBold">Mon serveur IA (toujours allumé, gratuit)</ThemedText>
      {error && <ThemedText style={styles.error}>{error}</ThemedText>}
      {pairing && !pairing.used_at && pairing.last_report && !servers.some(isOnline) && (
        <View style={styles.steps}>
          <ThemedText type="smallBold">Installation de ton serveur en cours</ThemedText>
          <ThemedText type="code" selectable>
            {pairing.last_report}
          </ThemedText>
          <ThemedText type="small" themeColor="textSecondary">
            Dernier message reçu du serveur (mis à jour automatiquement).
          </ThemedText>
        </View>
      )}
      {stuck && !pairing?.last_report && (
        <View style={styles.alert}>
          <ThemedText type="smallBold" style={styles.error}>
            Ton serveur ne s’est pas encore relié à IA Master.
          </ThemedText>
          <ThemedText type="small">
            Cause la plus fréquente : il n’a pas d’adresse IP publique, donc pas Internet. Chez Oracle, ouvre ton instance,
            onglet « Networking », clique sur la carte réseau (VNIC), puis « IP administration » (ou « IPv4 Addresses »), les « ⋯ » de la ligne,
            « Edit », coche « Ephemeral public IP » et enregistre. Le serveur se termine d’installer tout seul dans les 10
            minutes qui suivent.
          </ThemedText>
          <ThemedText type="small" themeColor="textSecondary">
            Vérifie aussi que l’instance est « Running » et que tu as collé le dernier script créé ici.
          </ThemedText>
        </View>
      )}
      {servers.length === 0 ? (
        <ServerInstall />
      ) : (
        servers.map((server) => (
          <ServerItem
            key={server.id}
            server={server}
            online={isOnline(server)}
            replaced={!isOnline(server) && servers.some((other) => other.id !== server.id && isOnline(other))}
            commands={commands.filter((c) => c.engine_id === server.id)}
            act={act}
            refresh={() => act(async () => {})}
          />
        ))
      )}
      {servers.length > 0 && (
        <Collapsible title="Réinstaller ou ajouter un serveur">
          <ServerInstall />
        </Collapsible>
      )}
    </ThemedView>
  );
}

function ServerItem({
  server,
  online,
  replaced,
  commands,
  act,
  refresh: reloadAll,
}: {
  server: Engine;
  online: boolean;
  /** Hors ligne alors qu'un autre serveur tourne : sans doute un ancien serveur supprimé chez l'hébergeur. */
  replaced?: boolean;
  commands: EngineCommand[];
  act: (a: () => Promise<void>) => Promise<void>;
  /** Relit le serveur et ses commandes (après l'ajout d'une IA). */
  refresh: () => Promise<void>;
}) {
  const [catalog, setCatalog] = useState(false);
  const latest = (kind: EngineCommand['kind'], profileId: string | null = null) =>
    commands.find((c) => c.kind === kind && (profileId === null || c.profile_id === profileId));
  const refresh = latest('refresh');
  const update = latest('update');

  return (
    <View style={styles.engine}>
      <View style={styles.row}>
        <OnlineDot online={online} />
        <ThemedText type="smallBold">{server.name}</ThemedText>
        <ThemedText type="small" themeColor="textSecondary">
          {online ? 'en ligne' : replaced ? 'ancien serveur' : 'hors ligne'} · créé le{' '}
          {new Date(server.created_at).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' })}
        </ThemedText>
      </View>
      {replaced && (
        <ThemedText type="small" themeColor="textSecondary">
          Ce serveur ne répond plus et un autre a pris le relais. C’est sûrement un ancien serveur supprimé chez ton
          hébergeur : tu peux le retirer sans risque.
        </ThemedText>
      )}
      {!online && !replaced && (
        <ThemedText type="small" themeColor="textSecondary">
          Le serveur ne répond pas. S’il vient d’être créé, attends 5 minutes. Sinon, redémarre-le depuis la console
          de ton hébergeur (Instances, puis « Reboot »).
        </ThemedText>
      )}
      {!replaced &&
        server.profiles.map((p) =>
          isApiTool(p.tool) ? (
            <ApiRow key={p.id} server={server} profile={p} online={online} removal={latest('logout', p.id)} act={act} />
          ) : (
            <ProfileRow key={p.id} server={server} profile={p} online={online} login={latest('login', p.id)} act={act} />
          ),
        )}
      {!replaced && (
        <View style={styles.row}>
          <Button variant="outline" label={catalog ? 'Fermer le catalogue' : 'Ajouter une IA'} onPress={() => setCatalog((v) => !v)} />
        </View>
      )}
      {!replaced && catalog && (
        <AiCatalog engineId={server.id} online={online} added={server.profiles.map((p) => p.id)} onAdded={reloadAll} />
      )}
      {online && (
        <View style={styles.row}>
          <AsyncButton variant="secondary" label="Vérifier les comptes" onPress={() => act(() => sendCommand(server.id, 'refresh'))} />
          <AsyncButton variant="secondary" label="Mettre à jour" onPress={() => act(() => sendCommand(server.id, 'update'))} />
          {[refresh, update].map(
            (c) =>
              c &&
              ['pending', 'running'].includes(c.status) && (
                <ThemedText key={c.id} type="small" themeColor="textSecondary">
                  En cours…
                </ThemedText>
              ),
          )}
        </View>
      )}
      {online && (
        <ThemedText type="small" themeColor="textSecondary">
          « Mettre à jour » redémarre le serveur avec la dernière version du moteur et de Claude Code. Le serveur se met aussi à jour tout seul quand rien ne tourne.
        </ThemedText>
      )}
      {!online && (
        <AsyncButton variant="secondary" label="Retirer ce serveur" onPress={() => act(() => deleteEngine(server.id))} />
      )}
    </View>
  );
}

/** IA gratuite ajoutée avec une clé : rien à connecter, seulement la retirer (le serveur efface la clé). */
function ApiRow({
  server,
  profile,
  online,
  removal,
  act,
}: {
  server: Engine;
  profile: EngineProfile;
  online: boolean;
  removal: EngineCommand | undefined;
  act: (a: () => Promise<void>) => Promise<void>;
}) {
  const active = removal && (removal.status === 'pending' || removal.status === 'running');

  return (
    <View style={styles.profile}>
      <View style={styles.row}>
        <ThemedText type="small" themeColor={profile.ready ? 'text' : 'textSecondary'}>
          {profile.ready ? '✓' : '✗'} {profile.label}
        </ThemedText>
        {online && (
          <AsyncButton
            variant="secondary"
            label="Retirer"
            aria-label={`Retirer ${profile.label}`}
            loading={active}
            onPress={() => act(() => sendCommand(server.id, 'logout', profile.id))}
          />
        )}
      </View>
      {removal?.status === 'error' && <ThemedText style={styles.error}>{removal.message}</ThemedText>}
      {!profile.ready && profile.detail && (
        <ThemedText type="small" themeColor="textSecondary">
          {profile.detail}
        </ThemedText>
      )}
    </View>
  );
}

function ProfileRow({
  server,
  profile,
  online,
  login,
  act,
}: {
  server: Engine;
  profile: EngineProfile;
  online: boolean;
  login: EngineCommand | undefined;
  act: (a: () => Promise<void>) => Promise<void>;
}) {
  const [code, setCode] = useState('');
  const active = login && ['pending', 'running', 'waiting_code', 'code_sent'].includes(login.status);
  const provider = profile.tool === 'claude' ? 'Claude (Anthropic)' : 'Google';

  return (
    <View style={styles.profile}>
      <View style={styles.row}>
        <ThemedText type="small" themeColor={profile.ready ? 'text' : 'textSecondary'}>
          {profile.ready ? '✓' : '✗'} {profile.label}
        </ThemedText>
        {online && !active && (
          <AsyncButton
            variant={profile.ready ? 'secondary' : 'primary'}
            label={profile.ready ? 'Reconnecter' : 'Connecter'}
            onPress={() => act(() => sendCommand(server.id, 'login', profile.id))}
          />
        )}
      </View>
      {login && (login.status === 'pending' || login.status === 'running') && (
        <ThemedText type="small" themeColor="textSecondary">
          Préparation du lien de connexion officiel… (jusqu’à 30 secondes)
        </ThemedText>
      )}
      {login?.status === 'waiting_code' && login.url && (
        <View style={styles.steps}>
          <ThemedText type="small">1. Ouvre la page de connexion officielle {provider} :</ThemedText>
          <View style={styles.row}>
            <Button label="Ouvrir la page de connexion" onPress={() => open(login.url!)} />
          </View>
          <ThemedText type="small">
            2. Connecte-toi avec le compte voulu{profile.tool === 'claude' ? ' (celui de ce profil)' : ''} et accepte. La
            page affiche ensuite un code : copie-le.
          </ThemedText>
          <TextField
            label="3. Colle le code ici"
            value={code}
            onChangeText={setCode}
            autoCapitalize="none"
            autoCorrect={false}
            placeholder="Code affiché par la page officielle"
          />
          <View style={styles.row}>
            <AsyncButton
              label="Valider"
              disabled={!code.trim()}
              onPress={() =>
                act(async () => {
                  await sendLoginCode(login.id, code);
                  setCode('');
                })
              }
            />
            <AsyncButton variant="secondary" label="Annuler" onPress={() => act(() => cancelCommand(login.id))} />
          </View>
        </View>
      )}
      {login?.status === 'code_sent' && (
        <ThemedText type="small" themeColor="textSecondary">
          Code transmis, vérification de la connexion…
        </ThemedText>
      )}
      {login?.status === 'error' && <ThemedText style={styles.error}>{login.message}</ThemedText>}
      {!profile.ready && !active && profile.detail && login?.status !== 'error' && (
        <ThemedText type="small" themeColor="textSecondary">
          {profile.detail.replace('relance le moteur pour le connecter', 'clique « Connecter »')}
        </ThemedText>
      )}
    </View>
  );
}

/** Installation guidée chez Oracle Cloud (offre « Always Free ») avec le script généré ici. */
function ServerInstall() {
  const [accounts, setAccounts] = useState(2);
  const [gemini, setGemini] = useState(true);
  const [script, setScript] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [revoked, setRevoked] = useState<string | null>(null);

  async function revoke() {
    setError(null);
    try {
      const n = await revokePairings();
      setScript(null);
      setRevoked(n > 0 ? `${n} script(s) annulé(s). Crée un nouveau script pour ton prochain serveur.` : 'Aucun script à annuler.');
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  async function generate() {
    setBusy(true);
    setError(null);
    try {
      setScript(await createServerSetup({ claudeAccounts: accounts, gemini }));
      setCopied(false);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  async function copy() {
    if (!script) return;
    await Clipboard.setStringAsync(script);
    setCopied(true);
  }

  return (
    <View style={styles.steps}>
      <ThemedText type="small">
        Un petit serveur dans le cloud fait tourner les outils officiels Claude Code et Antigravity, connectés à tes
        abonnements. Tu discutes ensuite depuis le site, ton téléphone ou ton PC, sans rien laisser allumé chez toi.
      </ThemedText>
      <ThemedText type="small" themeColor="textSecondary">
        Hébergement conseillé : Oracle Cloud « Always Free », gratuit sans limite de durée. Pas encore de compte ? Va
        sur oracle.com/cloud/free, « Start for free ». La carte bancaire sert à vérifier ton identité, sans débit.
      </ThemedText>

      <ThemedText type="smallBold">Étape A : crée ton script d’installation</ThemedText>
      <View style={styles.row}>
        <ThemedText type="small">Comptes Claude :</ThemedText>
        {[1, 2].map((n) => (
          <Chip key={n} label={String(n)} selected={accounts === n} onPress={() => setAccounts(n)} />
        ))}
        <Chip label="Gemini (Google AI Plus)" selected={gemini} onPress={() => setGemini(!gemini)} />
      </View>
      <View style={styles.row}>
        {!script && <Button label="Créer mon script" loading={busy} onPress={generate} />}
        {script && <Button variant="secondary" label={copied ? 'Copié ✓' : 'Copier le script'} onPress={copy} />}
      </View>
      {error && <ThemedText style={styles.error}>{error}</ThemedText>}
      {script && (
        <ThemedText type="small" themeColor="textSecondary">
          Ce script contient un code valable 7 jours, qui relie le serveur à ton compte IA Master. Ne le partage pas. Tu
          peux recopier le même script autant de fois que nécessaire.
        </ThemedText>
      )}
      {revoked && <ThemedText type="small">{revoked}</ThemedText>}

      <ThemedText type="smallBold">Étape B : rends ton compte Oracle fiable (5 minutes, une seule fois)</ThemedText>
      <ThemedText type="small">
        Les serveurs gratuits Ampere sont souvent « Out of capacity » sur les comptes d’essai. En passant le compte en
        « Pay As You Go », Oracle te donne accès à toute sa capacité et ne supprime plus les serveurs gratuits inactifs.
        Les ressources « Always Free » restent gratuites : tu ne paies que si tu crées toi-même autre chose.
      </ThemedText>
      <ThemedText type="small">
        1. Console Oracle : menu ☰ en haut à gauche, « Billing & Cost Management », puis « Upgrade and Manage Payment »,
        puis « Upgrade to Pay As You Go ». Valide avec ta carte. Une autorisation temporaire peut apparaître sur ta
        carte, puis disparaître. Le passage prend parfois quelques heures.
      </ThemedText>
      <ThemedText type="small">
        2. Alerte : menu ☰, « Billing & Cost Management », « Budgets », « Create Budget ». Montant 1, alerte à 1 % du
        budget avec ton e-mail. Tu seras prévenu au moindre centime facturé.
      </ThemedText>

      <ThemedText type="smallBold">Étape C : crée le serveur (10 minutes)</ThemedText>
      <ThemedText type="small">
        1. Menu ☰, « Compute », « Instances », puis « Create instance ». Name : ia-master.
      </ThemedText>
      <ThemedText type="small">
        2. Image : clique « Change image », choisis « Ubuntu », coche « Canonical Ubuntu 24.04 » (pas « Minimal »), puis
        « Select image ». Vérifie que l’écran affiche bien Ubuntu et non « Oracle Linux ».
      </ThemedText>
      <ThemedText type="small">
        3. Shape : « Change shape », « Ampere », coche « VM.Standard.A1.Flex », règle 2 OCPU et 12 GB, puis « Select
        shape ».
      </ThemedText>
      <View style={styles.alert}>
        <ThemedText type="smallBold" style={styles.error}>
          4. Networking : coche « Automatically assign public IPv4 address » (Oracle la laisse décochée). Sans elle, le
          serveur n’a pas Internet et rien ne marche.
        </ThemedText>
        <ThemedText type="small">
          Laisse « Create new virtual cloud network ». SSH keys : « No SSH keys ». Avant « Create », la page « Review »
          doit afficher « Public IPv4 address : Yes ».
        </ThemedText>
      </View>
      <ThemedText type="small">
        5. « Show advanced options », onglet « Management », « Paste cloud-init script ». Vide d’abord la zone si elle
        contient déjà du texte, puis colle le script une seule fois (il doit commencer par #cloud-config une seule
        fois).
      </ThemedText>
      <ThemedText type="small">
        6. Clique « Create ». Après 5 à 10 minutes, ton serveur apparaît ici « en ligne ». Clique alors « Connecter » à
        côté de chaque compte.
      </ThemedText>
      <ThemedText type="small" themeColor="textSecondary">
        Toujours « Out of capacity » ? Réessaie un peu plus tard, ou choisis à l’étape 3 la shape « VM.Standard.E2.1.Micro »
        (onglet « Specialty and previous generation »), gratuite elle aussi : plus lente (1 Go de mémoire), elle répond
        à une seule discussion à la fois.
      </ThemedText>
      <ThemedText type="small" themeColor="textSecondary">
        Le script contient un code secret : ne le colle nulle part ailleurs que chez Oracle. Si tu l’as partagé par
        erreur, annule-le (un serveur pas encore relié ne pourra plus se connecter avec) :
      </ThemedText>
      <View style={styles.row}>
        <AsyncButton variant="secondary" label="Annuler mes scripts non utilisés" onPress={revoke} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { padding: Spacing.three, borderRadius: Radius.large, gap: Spacing.two },
  engine: { gap: Spacing.two },
  profile: { gap: Spacing.one },
  steps: { gap: Spacing.two },
  row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: Spacing.two },
  error: { color: Accent.danger },
  alert: { gap: Spacing.one, padding: Spacing.two, borderRadius: Radius.medium, borderWidth: 2, borderColor: Accent.danger },
});
