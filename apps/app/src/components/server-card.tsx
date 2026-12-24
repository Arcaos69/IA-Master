import { type Engine, type EngineCommand, type EngineProfile, isApiTool, sortAccounts } from '@ia-master/core';
import * as Clipboard from 'expo-clipboard';
import * as WebBrowser from 'expo-web-browser';
import { useEffect, useState } from 'react';
import { Linking, Platform, StyleSheet, View } from 'react-native';

import { AiCatalog } from '@/components/ai-catalog';
import { OnlineDot } from '@/components/engine-status';
import { Disclosure, ExpandButton, Hint, Notice, SaveStatus, SettingsBlock, SettingsRow } from '@/components/settings-ui';
import { ThemedText } from '@/components/themed-text';
import { AsyncButton, Button } from '@/components/ui/button';
import { Chip } from '@/components/ui/chip';
import { TextField } from '@/components/ui/text-field';
import { Accent, Spacing } from '@/constants/theme';
import { useEngines } from '@/hooks/use-engines';
import { useScreenActive } from '@/hooks/use-screen-active';
import { useServerCommands } from '@/hooks/use-server-commands';
import { deleteEngine } from '@/lib/chat';
import { errorMessage } from '@/lib/errors';
import { cancelCommand, createServerSetup, latestPairing, type PairingStatus, revokePairings, sendCommand, sendLoginCode } from '@/lib/server';

function open(url: string) {
  if (Platform.OS === 'web') Linking.openURL(url);
  else WebBrowser.openBrowserAsync(url);
}

/** « Mon serveur IA » : moteur permanent dans le cloud, comptes connectés depuis l'app. */
export function ServerCard() {
  const { engines, isOnline, reload } = useEngines();
  const servers = engines.filter((e) => e.kind === 'server');
  const ids = servers.map((s) => s.id).join(',');
  const { commands, error, tick, act } = useServerCommands(ids, reload);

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

  return (
    <SettingsBlock title="Mon serveur IA (toujours allumé, gratuit)">
      <SaveStatus error={error} />
      {pairing && !pairing.used_at && pairing.last_report && !servers.some(isOnline) && (
        <View style={styles.steps}>
          <ThemedText type="smallBold">Installation de ton serveur en cours</ThemedText>
          <ThemedText type="code" selectable>
            {pairing.last_report}
          </ThemedText>
          <Hint>Dernier message reçu du serveur (mis à jour automatiquement).</Hint>
        </View>
      )}
      {stuck && !pairing?.last_report && (
        <Notice tone="danger">
          <ThemedText type="smallBold" style={styles.error}>
            Ton serveur ne s’est pas encore relié à IA Master.
          </ThemedText>
          <ThemedText type="small">
            Cause la plus fréquente : il n’a pas d’adresse IP publique, donc pas Internet. Chez Oracle, ouvre ton instance,
            onglet « Networking », clique sur la carte réseau (VNIC), puis « IP administration » (ou « IPv4 Addresses »), les « ⋯ » de la ligne,
            « Edit », coche « Ephemeral public IP » et enregistre. Le serveur se termine d’installer tout seul dans les 10
            minutes qui suivent.
          </ThemedText>
          <Hint>Vérifie aussi que l’instance est « Running » et que tu as collé le dernier script créé ici.</Hint>
        </Notice>
      )}
      {servers.length === 0 ? (
        <ServerInstall />
      ) : (
        <>
          {servers.map((server) => (
            <ServerItem
              key={server.id}
              server={server}
              online={isOnline(server)}
              replaced={!isOnline(server) && servers.some((other) => other.id !== server.id && isOnline(other))}
              commands={commands.filter((c) => c.engine_id === server.id)}
              act={act}
              refresh={() => act(async () => {})}
            />
          ))}
          <Disclosure label="Réinstaller ou ajouter un serveur">
            <ServerInstall />
          </Disclosure>
        </>
      )}
    </SettingsBlock>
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
  const created = new Date(server.created_at).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });
  const state = `${online ? 'en ligne' : replaced ? 'ancien serveur' : 'hors ligne'} · créé le ${created}`;

  if (replaced) {
    return (
      <SettingsRow
        leading={<OnlineDot online={false} />}
        title={server.name}
        detail={`${state} · remplacé par un autre : tu peux le retirer sans risque.`}
        action={
          <AsyncButton variant="secondary" label="Retirer" aria-label={`Retirer ${server.name}`} onPress={() => act(() => deleteEngine(server.id))} />
        }
      />
    );
  }

  return (
    <View style={styles.steps}>
      <SettingsRow leading={<OnlineDot online={online} />} title={server.name} detail={state}>
        {!online && (
          <Notice tone="warning">
            <ThemedText type="small">
              Le serveur ne répond pas. S’il vient d’être créé, attends 5 minutes. Sinon, redémarre-le depuis la console
              de ton hébergeur (Instances, puis « Reboot »).
            </ThemedText>
          </Notice>
        )}
      </SettingsRow>
      {sortAccounts(server.profiles).map((p) =>
        isApiTool(p.tool) ? (
          <ApiRow key={p.id} server={server} profile={p} online={online} removal={latest('logout', p.id)} act={act} />
        ) : (
          <ProfileRow key={p.id} server={server} profile={p} online={online} login={latest('login', p.id)} act={act} />
        ),
      )}
      <ExpandButton
        variant="button"
        label={catalog ? 'Fermer le catalogue' : 'Ajouter une IA'}
        expanded={catalog}
        onPress={() => setCatalog((v) => !v)}
      />
      {catalog && <AiCatalog engineId={server.id} online={online} added={server.profiles.map((p) => p.id)} onAdded={reloadAll} />}
      {online ? (
        <>
          <View style={styles.row}>
            <AsyncButton variant="secondary" label="Vérifier les comptes" onPress={() => act(() => sendCommand(server.id, 'refresh'))} />
            <AsyncButton variant="secondary" label="Mettre à jour" onPress={() => act(() => sendCommand(server.id, 'update'))} />
            {[refresh, update].map((c) => c && ['pending', 'running'].includes(c.status) && <Hint key={c.id}>En cours…</Hint>)}
          </View>
          <Hint>« Mettre à jour » redémarre le serveur.</Hint>
          <Disclosure about="la mise à jour du serveur">
            <Hint>
              Il repart avec la dernière version du moteur et de Claude Code. Le serveur se met aussi à jour tout seul quand
              rien ne tourne.
            </Hint>
          </Disclosure>
        </>
      ) : (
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
    <SettingsRow
      title={profile.label}
      detail={profile.ready ? '✓ connecté' : '✗ non connecté'}
      action={
        online && (
          <AsyncButton
            variant="secondary"
            label="Retirer"
            aria-label={`Retirer ${profile.label}`}
            loading={active}
            onPress={() => act(() => sendCommand(server.id, 'logout', profile.id))}
          />
        )
      }>
      <SaveStatus error={removal?.status === 'error' ? removal.message : null} />
      {!profile.ready && profile.detail && <Hint>{profile.detail}</Hint>}
    </SettingsRow>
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
    <SettingsRow
      title={profile.label}
      detail={profile.ready ? '✓ connecté' : '✗ non connecté'}
      action={
        online &&
        !active && (
          <AsyncButton
            variant={profile.ready ? 'secondary' : 'primary'}
            label={profile.ready ? 'Reconnecter' : 'Connecter'}
            aria-label={`${profile.ready ? 'Reconnecter' : 'Connecter'} ${profile.label}`}
            onPress={() => act(() => sendCommand(server.id, 'login', profile.id))}
          />
        )
      }>
      {login && (login.status === 'pending' || login.status === 'running') && (
        <Hint>Préparation du lien de connexion officiel… (jusqu’à 30 secondes)</Hint>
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
      {login?.status === 'code_sent' && <Hint>Code transmis, vérification de la connexion…</Hint>}
      <SaveStatus error={login?.status === 'error' ? login.message : null} />
      {!profile.ready && !active && profile.detail && login?.status !== 'error' && (
        <Hint>{profile.detail.replace('relance le moteur pour le connecter', 'clique « Connecter »')}</Hint>
      )}
    </SettingsRow>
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
      <Hint>
        Installe un serveur chez Oracle Cloud « Always Free » : gratuit sans limite de durée, la carte bancaire sert
        seulement à vérifier ton identité, sans débit.
      </Hint>
      <Disclosure about="le serveur IA">
        <Hint>
          Un petit serveur dans le cloud fait tourner les outils officiels Claude Code et Antigravity, connectés à tes
          abonnements. Tu discutes ensuite depuis le site, ton téléphone ou ton PC, sans rien laisser allumé chez toi.
        </Hint>
        <Hint>Pas encore de compte Oracle ? Va sur oracle.com/cloud/free, « Start for free ».</Hint>
      </Disclosure>

      <Disclosure label="Étape A : crée ton script d’installation" defaultOpen>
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
        {script && (
          <Hint>
            Ce script contient un code valable 7 jours, qui relie le serveur à ton compte IA Master. Ne le partage pas. Tu
            peux recopier le même script autant de fois que nécessaire.
          </Hint>
        )}
      </Disclosure>
      <SaveStatus error={error} />

      <Disclosure label="Étape B : rends ton compte Oracle fiable (5 minutes, une seule fois)">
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
      </Disclosure>
      <Hint>Étape B, coût : en « Pay As You Go », tu ne paies que ce que tu crées toi-même en plus des ressources gratuites.</Hint>

      <Disclosure label="Étape C : crée le serveur (10 minutes)">
        <ThemedText type="small">1. Menu ☰, « Compute », « Instances », puis « Create instance ». Name : ia-master.</ThemedText>
        <ThemedText type="small">
          2. Image : clique « Change image », choisis « Ubuntu », coche « Canonical Ubuntu 24.04 » (pas « Minimal »), puis
          « Select image ». Vérifie que l’écran affiche bien Ubuntu et non « Oracle Linux ».
        </ThemedText>
        <ThemedText type="small">
          3. Shape : « Change shape », « Ampere », coche « VM.Standard.A1.Flex », règle 2 OCPU et 12 GB, puis « Select
          shape ».
        </ThemedText>
        <Notice tone="danger">
          <ThemedText type="smallBold" style={styles.error}>
            4. Networking : coche « Automatically assign public IPv4 address » (Oracle la laisse décochée). Sans elle, le
            serveur n’a pas Internet et rien ne marche.
          </ThemedText>
          <ThemedText type="small">
            Laisse « Create new virtual cloud network ». SSH keys : « No SSH keys ». Avant « Create », la page « Review »
            doit afficher « Public IPv4 address : Yes ».
          </ThemedText>
        </Notice>
        <ThemedText type="small">
          5. « Show advanced options », onglet « Management », « Paste cloud-init script ». Vide d’abord la zone si elle
          contient déjà du texte, puis colle le script une seule fois (il doit commencer par #cloud-config une seule
          fois).
        </ThemedText>
        <ThemedText type="small">
          6. Clique « Create ». Après 5 à 10 minutes, ton serveur apparaît ici « en ligne ». Clique alors « Connecter » à
          côté de chaque compte.
        </ThemedText>
        <Hint>
          Toujours « Out of capacity » ? Réessaie un peu plus tard, ou choisis à l’étape 3 la shape « VM.Standard.E2.1.Micro »
          (onglet « Specialty and previous generation »), gratuite elle aussi : plus lente (1 Go de mémoire), elle répond
          à une seule discussion à la fois.
        </Hint>
      </Disclosure>

      <Hint>
        Le script contient un code secret : ne le colle nulle part ailleurs que chez Oracle. Si tu l’as partagé par
        erreur, annule-le (un serveur pas encore relié ne pourra plus se connecter avec) :
      </Hint>
      <View style={styles.row}>
        <AsyncButton variant="secondary" label="Annuler mes scripts non utilisés" onPress={revoke} />
      </View>
      <SaveStatus done={revoked} />
    </View>
  );
}

const styles = StyleSheet.create({
  steps: { gap: Spacing.two },
  row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: Spacing.two },
  error: { color: Accent.danger },
});
