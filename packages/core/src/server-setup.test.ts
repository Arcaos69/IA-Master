import assert from 'node:assert/strict';
import { test } from 'node:test';

import { buildCloudInit, randomKeyringPassword } from './server-setup.ts';

const base = {
  supabaseUrl: 'https://abc.supabase.co',
  pairingCode: 'a'.repeat(48),
  keyringPassword: 'Abcdefgh23456789Xyz',
  publishableKey: 'sb_publishable_abcdefghijklmnop',
  claudeAccounts: 2,
  gemini: true,
  name: 'Serveur IA (Oracle)',
};

test('cloud-init : service permanent, code d’appairage, binaire adapté au processeur', () => {
  const y = buildCloudInit(base);
  assert.ok(y.startsWith('#cloud-config\n'));
  assert.match(y, /IA_MASTER_CODE_APPAIRAGE=a{48}\n/);
  assert.match(y, /IA_MASTER_CLAUDE_COMPTES=2\n/);
  assert.match(y, /IA_MASTER_GEMINI=oui\n/);
  assert.match(y, /https:\/\/abc\.supabase\.co\/storage\/v1\/object\/public\/moteur\/\$f/);
  assert.match(y, /aarch64\|arm64\) f=ia-master-moteur-linux-arm64\.xz/);
  assert.match(y, /Restart=always/);
  assert.match(y, /permissions: '0600'/);
  assert.match(y, /enable, --now, ia-master.service/);
  // Ubuntu comme Oracle Linux, mémoire d'appoint sur les petites machines.
  assert.match(y, /apt-get \$lock install -y git /);
  assert.match(y, /dnf install -y --skip-broken git /);
  assert.match(y, /mkswap \/swapfile/);
  // Préparation relancée à chaque démarrage jusqu'à réussite (IP publique ajoutée après coup).
  assert.match(y, /ExecStartPre=\+\/usr\/local\/bin\/ia-master-preparer/);
  assert.match(y, /TimeoutStartSec=900/);
  assert.match(y, /StandardOutput=journal\+console/);
  // Suivi de l'installation envoyé à IA Master, apt qui attend les mises à jour d'Ubuntu.
  assert.match(y, /IA_MASTER_CLE_PUBLIQUE=sb_publishable_abcdefghijklmnop\n/);
  assert.match(y, /functions\/v1\/engine-pair/);
  assert.match(y, /DPkg::Lock::Timeout=900/);
  assert.match(y, /Pas d'acces a Internet/);
  assert.ok(!/^packages:/m.test(y));
  // Indentation YAML cohérente : chaque ligne des blocs est décalée de 6 espaces.
  assert.match(y, /content: \|\n {6}#!\/bin\/bash\n/);
  assert.ok(!/\t/.test(y));
});

test('cloud-init : valeurs refusées ou nettoyées', () => {
  assert.throws(() => buildCloudInit({ ...base, pairingCode: 'xyz' }));
  assert.throws(() => buildCloudInit({ ...base, keyringPassword: 'court' }));
  assert.throws(() => buildCloudInit({ ...base, supabaseUrl: 'http://abc' }));
  const y = buildCloudInit({ ...base, name: 'A"$(rm -rf /)\nB', claudeAccounts: 9, gemini: false });
  assert.match(y, /IA_MASTER_NOM=A\(rm -rf \/\)B\n/);
  assert.match(y, /IA_MASTER_CLAUDE_COMPTES=5\n/);
  assert.match(y, /IA_MASTER_GEMINI=non\n/);
});

test('mot de passe du trousseau aléatoire', () => {
  const a = randomKeyringPassword();
  assert.match(a, /^[A-Za-z0-9]{24}$/);
  assert.notEqual(a, randomKeyringPassword());
});

test('le script est 100 % ASCII (la console Oracle refuse le reste)', () => {
  const s = buildCloudInit({
    supabaseUrl: 'https://abc.supabase.co',
    pairingCode: 'a'.repeat(48),
    keyringPassword: 'piqYkkCeCeKqCanYcDybSEZL',
    publishableKey: 'sb_publishable_xxxxxxxxxxxxxxxxxxxxxx',
    claudeAccounts: 2,
    gemini: true,
    name: 'Serveur d’Antoine… é',
  });
  assert.match(s, /^[\x00-\x7f]*$/);
  assert.doesNotThrow(() => btoa(s));
  assert.match(s, /Installation des paquets \(2 a 10 minutes\)\.\.\./);
});
