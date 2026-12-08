// Script d'installation du serveur IA (cloud-init), à coller à la création de la machine chez Oracle
// Cloud (ou tout hébergeur Linux qui accepte cloud-init). Il installe le moteur comme service
// permanent : il redémarre seul, se met à jour à chaque démarrage, et se relie au compte IA Master
// grâce au code d'appairage à usage unique (aucun mot de passe, aucune clé API).

export type ServerSetupOptions = {
  /** Adresse du projet Supabase d'IA Master (publique). */
  supabaseUrl: string;
  /** Code d'appairage (48 caractères hexadécimaux, valable 7 jours, à usage unique). */
  pairingCode: string;
  /** Mot de passe aléatoire du trousseau local où Antigravity range sa connexion Google. */
  keyringPassword: string;
  claudeAccounts: number;
  gemini: boolean;
  name: string;
};

export const ENGINE_BUCKET = 'moteur';
/** Programmes compressés en xz (limite de 50 Mo par fichier du stockage gratuit). */
export const ENGINE_BINARIES = { x64: 'ia-master-moteur-linux-x64.xz', arm64: 'ia-master-moteur-linux-arm64.xz' } as const;

export function engineDownloadBase(supabaseUrl: string): string {
  return `${supabaseUrl.replace(/\/+$/, '')}/storage/v1/object/public/${ENGINE_BUCKET}`;
}

/** Valeur sûre pour un fichier d'environnement systemd (une ligne, sans guillemets ni $). */
function envValue(v: string): string {
  return v.replace(/[\r\n"'`$\\]/g, '').slice(0, 80);
}

function indent(text: string, spaces: number): string {
  const pad = ' '.repeat(spaces);
  return text
    .split('\n')
    .map((l) => (l ? pad + l : l))
    .join('\n');
}

export function buildCloudInit(o: ServerSetupOptions): string {
  if (!/^[0-9a-f]{48}$/.test(o.pairingCode)) throw new Error('Code d’appairage invalide.');
  if (!/^[A-Za-z0-9]{16,}$/.test(o.keyringPassword)) throw new Error('Mot de passe du trousseau invalide.');
  const url = o.supabaseUrl.replace(/\/+$/, '');
  const parsed = new URL(url);
  const host = parsed.hostname;
  const port = parsed.port || (parsed.protocol === 'https:' ? '443' : '80');
  // https obligatoire, sauf base locale de test.
  if (!/^https:\/\/[a-z0-9.-]+(:\d+)?$/.test(url) && !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(url)) {
    throw new Error('Adresse IA Master invalide.');
  }
  const accounts = Math.min(Math.max(Math.round(o.claudeAccounts), 0), 5);

  const env = [
    `IA_MASTER_CODE_APPAIRAGE=${o.pairingCode}`,
    `IA_MASTER_CLAUDE_COMPTES=${accounts}`,
    `IA_MASTER_GEMINI=${o.gemini ? 'oui' : 'non'}`,
    `IA_MASTER_NOM=${envValue(o.name) || 'Serveur IA (cloud)'}`,
    `IA_MASTER_TROUSSEAU=${o.keyringPassword}`,
  ].join('\n');

  const launcher = `#!/bin/bash
# Lance le moteur IA Master (dernière version) avec un trousseau pour la connexion Google.
set -uo pipefail
case "$(uname -m)" in
  aarch64|arm64) f=${ENGINE_BINARIES.arm64} ;;
  *) f=${ENGINE_BINARIES.x64} ;;
esac
bin=/var/lib/ia-master/ia-master-moteur
if curl -fsSL --retry 3 "${engineDownloadBase(o.supabaseUrl)}/$f" | xz -dc > "$bin.new" && [ -s "$bin.new" ]; then
  chmod +x "$bin.new" && mv "$bin.new" "$bin"
else
  rm -f "$bin.new"
fi
if [ ! -x "$bin" ]; then echo "Moteur introuvable, nouvel essai bientôt."; exit 1; fi
# Petite machine (1 Go) : une seule réponse à la fois.
if [ "$(awk '/MemTotal/{print $2}' /proc/meminfo)" -lt 3000000 ]; then export IA_MASTER_PARALLELE=1; fi
export PATH="$HOME/.local/bin:$PATH"
exec dbus-run-session -- bash -c 'printf "%s" "$IA_MASTER_TROUSSEAU" | gnome-keyring-daemon --unlock --components=secrets > /dev/null; exec "$0" serveur' "$bin"
`;

  // Ubuntu/Debian (apt) ou Oracle Linux (dnf) ; mémoire d'appoint sur les machines de moins de 3 Go.
  const prepare = `#!/bin/bash
# Lancé à chaque démarrage du service (en administrateur) : ne fait le travail qu'une fois.
# Sans Internet (adresse IP publique oubliée), il échoue et le service réessaie toutes les 15 s :
# tout se règle seul dès que le serveur a Internet.
set -u
mkdir -p /var/lib/ia-master
chown iamaster: /var/lib/ia-master
[ -f /var/lib/ia-master/.pret ] && exit 0
# Test sans curl (il peut manquer avant l'installation des paquets).
if ! timeout 15 bash -c "exec 3<>/dev/tcp/${host}/${port}" 2> /dev/null; then
  echo "Pas d'accès à Internet : ajoute une adresse IP publique à ce serveur (Networking, Public IP)."
  exit 1
fi
if command -v apt-get > /dev/null; then
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -y || exit 1
  apt-get install -y curl ca-certificates xz-utils dbus dbus-user-session gnome-keyring libsecret-1-0 util-linux || exit 1
elif command -v dnf > /dev/null; then
  dnf install -y --skip-broken curl ca-certificates xz dbus dbus-daemon dbus-tools gnome-keyring libsecret util-linux || exit 1
fi
if [ "$(awk '/MemTotal/{print $2}' /proc/meminfo)" -lt 3000000 ] && [ ! -f /swapfile ]; then
  fallocate -l 4G /swapfile || dd if=/dev/zero of=/swapfile bs=1M count=4096
  chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile && echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi
touch /var/lib/ia-master/.pret
`;

  const service = `[Unit]
Description=IA Master (moteur serveur)
After=network-online.target
Wants=network-online.target

[Service]
User=iamaster
WorkingDirectory=/home/iamaster
Environment=HOME=/home/iamaster
EnvironmentFile=/etc/ia-master/moteur.env
# « + » : préparation en administrateur (paquets), puis le moteur avec un compte limité.
ExecStartPre=+/usr/local/bin/ia-master-preparer
ExecStart=/usr/local/bin/ia-master-lancer
TimeoutStartSec=900
# Journal visible sans connexion dans la console Oracle (« Console history »).
StandardOutput=journal+console
StandardError=journal+console
Restart=always
RestartSec=15

[Install]
WantedBy=multi-user.target
`;

  return `#cloud-config
# IA Master : serveur IA permanent (moteur + Claude Code + Antigravity CLI officiels).
users:
  - default
  - name: iamaster
    shell: /bin/bash
    lock_passwd: true
write_files:
  - path: /etc/ia-master/moteur.env
    owner: root:root
    permissions: '0600'
    content: |
${indent(env, 6)}
  - path: /usr/local/bin/ia-master-preparer
    permissions: '0755'
    content: |
${indent(prepare, 6)}
  - path: /usr/local/bin/ia-master-lancer
    permissions: '0755'
    content: |
${indent(launcher, 6)}
  - path: /etc/systemd/system/ia-master.service
    permissions: '0644'
    content: |
${indent(service, 6)}
runcmd:
  - [systemctl, daemon-reload]
  - [systemctl, enable, --now, ia-master.service]
`;
}

/** Mot de passe aléatoire (trousseau local du serveur). */
export function randomKeyringPassword(): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  return Array.from(bytes, (b) => chars[b % chars.length]).join('');
}
