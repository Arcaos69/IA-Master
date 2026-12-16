#!/usr/bin/env bash
# IA Master : Supabase auto-hébergé (Docker) sur le serveur Oracle, à côté du moteur.
#
# Installation (une seule fois, en administrateur) :
#   curl -fsSL https://raw.githubusercontent.com/Arcaos69/IA-Master/main/serveur/supabase/ia-master-supabase.sh | sudo bash -s installer
#
# Ensuite, la commande `sudo ia-master-supabase <action>` :
#   infos               adresse, clés et identifiants du tableau de bord (à recopier, jamais dans un chat)
#   relier-moteur       relie le moteur déjà installé sur ce serveur à ce Supabase (garde les comptes Claude et Gemini)
#   fermer-inscriptions plus personne ne peut créer de compte (à faire une fois ton compte créé)
#   ouvrir-inscriptions rouvre les inscriptions
#   mettre-a-jour       applique les nouvelles migrations et fonctions de `main` (fait seul toutes les 10 minutes)
#   sauvegarder         sauvegarde la base maintenant (faite seule chaque nuit, 7 jours gardés)
#   statut              état des services
#   recuperer-ancien    copie les projets, chantiers, notes et conversations d'un ancien Supabase vers ton compte d'ici
#
# Options de l'installation (après `installer`) :
#   --domaine <nom>     ton propre nom de domaine (par défaut : <ip>.sslip.io, gratuit, sans inscription)
#   --site <url>        adresse du site IA Master (par défaut : https://ia-master-eight.vercel.app)
#   --forcer            installe même si la mémoire paraît trop juste
#
# Variables pour les essais (jamais utiles sur le vrai serveur) :
#   IA_MASTER_ESSAI=1   sans HTTPS ni pare-feu ni minuteries : API sur http://localhost:8000
#   IA_MASTER_COMPOSE_SUPPLEMENT=<fichier>  fichier Compose de plus, dans le dossier de Supabase (essais seulement)
set -euo pipefail

SUPABASE_REF="self-hosted/v0.8.6"
DEPOT_URL="${IA_MASTER_DEPOT_URL:-https://github.com/Arcaos69/IA-Master}"
DEPOT_BRANCHE="${IA_MASTER_DEPOT_BRANCHE:-main}"
RACINE="${IA_MASTER_RACINE:-/opt/ia-master-supabase}"
PROJET="$RACINE/supabase"
DEPOT="$RACINE/depot"
SAUVEGARDES="${IA_MASTER_SAUVEGARDES:-/var/backups/ia-master-supabase}"
SITE_PAR_DEFAUT="https://ia-master-eight.vercel.app"
FONCTIONS=(mcp run-task engine-pair push github)
ESSAI="${IA_MASTER_ESSAI:-0}"

info() { printf '\n\033[1;34m==> %s\033[0m\n' "$*"; }
ok() { printf '\033[1;32m  ✓ %s\033[0m\n' "$*"; }
alerte() { printf '\033[1;33m  ! %s\033[0m\n' "$*" >&2; }
echec() {
  printf '\n\033[1;31m✗ %s\033[0m\n' "$*" >&2
  exit 1
}

exiger_root() {
  [ "$(id -u)" = "0" ] || echec "Lance cette commande avec sudo devant."
}

# Lit une valeur du fichier .env de Supabase.
lire_env() {
  grep -m1 "^$1=" "$PROJET/.env" 2> /dev/null | cut -d= -f2- || true
}

# Écrit (ou ajoute) une valeur dans le fichier .env de Supabase.
ecrire_env() {
  local cle="$1" valeur="$2"
  if grep -q "^$cle=" "$PROJET/.env"; then
    local echappee
    echappee=$(printf '%s' "$valeur" | sed -e 's/[\/&|]/\\&/g')
    sed -i -e "s|^$cle=.*$|$cle=$echappee|" "$PROJET/.env"
  else
    printf '%s=%s\n' "$cle" "$valeur" >> "$PROJET/.env"
  fi
}

compose() {
  (cd "$PROJET" && docker compose "$@")
}

# SQL dans la base, en tant que `postgres` (comme les migrations sur supabase.com).
psql_base() {
  docker exec -i -e PGPASSWORD="$(lire_env POSTGRES_PASSWORD)" -e PGOPTIONS="-c client_min_messages=warning" supabase-db \
    psql -h 127.0.0.1 -U postgres -d postgres -v ON_ERROR_STOP=1 -X -q "$@"
}

adresse_publique() {
  lire_env SUPABASE_PUBLIC_URL
}

# --------------------------------------------------------------------------------------------------
# Vérifications
# --------------------------------------------------------------------------------------------------

verifier_machine() {
  local forcer="$1"
  info "Vérification du serveur"
  local memoire_ko disque_go
  memoire_ko=$(awk '/MemTotal/{print $2}' /proc/meminfo)
  local memoire_go=$((memoire_ko / 1024 / 1024))
  ok "Mémoire : environ ${memoire_go} Go"
  if [ "$memoire_ko" -lt 11000000 ]; then
    if [ "$forcer" = "1" ]; then
      alerte "Moins de 12 Go : Supabase et le moteur seront à l'étroit (--forcer)."
    else
      echec "Ce serveur a moins de 12 Go de mémoire. Supabase (4 Go au moins) et le moteur (jusqu'à 2 sessions
  Claude Code et un navigateur) n'y tiendront pas ensemble. Agrandis-le d'abord (gratuit jusqu'à 4 OCPU et 24 Go) :
  console Oracle > Compute > Instances > ton serveur > Edit > Change shape. Puis relance cette commande."
    fi
  fi
  mkdir -p "$(dirname "$RACINE")"
  disque_go=$(df -Pk "$(dirname "$RACINE")" | awk 'NR==2{print int($4/1024/1024)}')
  ok "Disque libre : ${disque_go} Go"
  [ "$disque_go" -ge 12 ] || echec "Il faut au moins 12 Go libres sur le disque (images Docker et base)."
  case "$(uname -m)" in
    aarch64 | arm64 | x86_64) ok "Processeur : $(uname -m)" ;;
    *) echec "Processeur $(uname -m) non pris en charge." ;;
  esac
}

installer_paquets() {
  info "Paquets de base (git, jq, curl, openssl)"
  if command -v apt-get > /dev/null; then
    export DEBIAN_FRONTEND=noninteractive
    apt-get update -qq
    apt-get install -y -qq git jq curl openssl ca-certificates gnupg > /dev/null
  elif command -v dnf > /dev/null; then
    dnf install -y -q git jq curl openssl ca-certificates > /dev/null
  else
    echec "Système non pris en charge (ni apt ni dnf)."
  fi
  ok "Paquets prêts"
}

# --------------------------------------------------------------------------------------------------
# Installation de Supabase
# --------------------------------------------------------------------------------------------------

recuperer_depot() {
  if [ -d "$DEPOT/.git" ]; then
    git -C "$DEPOT" fetch -q --depth 1 origin "$DEPOT_BRANCHE"
    git -C "$DEPOT" reset -q --hard FETCH_HEAD
  else
    rm -rf "$DEPOT"
    git clone -q --depth 1 --branch "$DEPOT_BRANCHE" --filter=blob:none --sparse "$DEPOT_URL" "$DEPOT"
    git -C "$DEPOT" sparse-checkout set supabase packages/core/src serveur
  fi
}

installer_supabase() {
  local domaine="$1" site="$2"
  info "Supabase ($SUPABASE_REF) : téléchargement et secrets"
  mkdir -p "$RACINE"
  if [ -f "$PROJET/.env" ]; then
    ok "Déjà installé dans $PROJET : secrets gardés"
  else
    local source
    source=$(mktemp -d)
    git -c advice.detachedHead=false clone -q --depth 1 --branch "$SUPABASE_REF" --filter=blob:none --sparse https://github.com/supabase/supabase "$source/supabase"
    git -C "$source/supabase" sparse-checkout set docker
    # Le script officiel installe Docker, copie la configuration et génère tous les secrets (JWT, clés
    # sb_publishable / sb_secret, paire ES256, mot de passe de la base et du tableau de bord).
    # Ses outils affichent chaque secret en clair : sortie gardée dans un journal réservé à root (supprimé si tout va
    # bien), et seules ses étapes (« ===> ») et ses erreurs s'affichent, sans aucune valeur.
    local journal="$RACINE/installation-supabase.log" code=0
    install -m 600 /dev/null "$journal"
    (cd "$RACINE" && sh "$source/supabase/docker/setup.sh" -y --ref "$SUPABASE_REF" --project-dir supabase) > "$journal" 2>&1 || code=$?
    grep -E '^(===>|ERROR|WARNING)' "$journal" | grep -v '=.*[A-Za-z0-9_-]\{20,\}' || true
    if [ "$code" != 0 ]; then
      echec "L'installation officielle de Supabase a échoué (journal complet, avec les secrets : $journal)."
    fi
    rm -f "$journal"
    rm -rf "$source"
    [ -f "$PROJET/.env" ] || echec "L'installation officielle de Supabase n'a pas créé sa configuration."
    ok "Supabase installé dans $PROJET"
  fi
  chmod 600 "$PROJET/.env"

  local publique
  if [ "$ESSAI" = "1" ]; then
    publique="http://localhost:8000"
  else
    publique="https://$domaine"
  fi
  ecrire_env SUPABASE_PUBLIC_URL "$publique"
  ecrire_env API_EXTERNAL_URL "$publique/auth/v1"
  ecrire_env SITE_URL "$site"
  ecrire_env PROXY_DOMAIN "$domaine"
  # Pas de serveur de courriel : les comptes sont confirmés d'office (inscriptions fermées ensuite).
  ecrire_env ENABLE_EMAIL_AUTOCONFIRM true
  # Chaque fonction vérifie elle-même les jetons (@supabase/server) ; le serveur MCP doit laisser passer la
  # découverte OAuth, qui arrive sans jeton (comme verify_jwt = false sur supabase.com).
  ecrire_env FUNCTIONS_VERIFY_JWT false
  # Serveur OAuth 2.1 : Claude.ai et Claude Code se connectent au serveur MCP (page de consentement du site).
  ecrire_env OAUTH_SERVER_ENABLED true
  ecrire_env OAUTH_SERVER_AUTHORIZATION_PATH /oauth/consent
  ecrire_env OAUTH_SERVER_ALLOW_DYNAMIC_REGISTRATION true
  if [ "$ESSAI" = "1" ]; then
    ecrire_env COMPOSE_FILE "docker-compose.yml:docker-compose.ia-master.yml${IA_MASTER_COMPOSE_SUPPLEMENT:+:$IA_MASTER_COMPOSE_SUPPLEMENT}"
  else
    ecrire_env COMPOSE_FILE "docker-compose.yml:docker-compose.caddy.yml:docker-compose.ia-master.yml"
  fi

  # Réglages propres à IA Master, à part pour survivre aux mises à jour de Supabase.
  cat > "$PROJET/docker-compose.ia-master.yml" << 'EOF'
# Réglages d'IA Master (écrit par ia-master-supabase, ne pas modifier à la main).
services:
  auth:
    environment:
      GOTRUE_OAUTH_SERVER_ENABLED: ${OAUTH_SERVER_ENABLED:-false}
      GOTRUE_OAUTH_SERVER_AUTHORIZATION_PATH: ${OAUTH_SERVER_AUTHORIZATION_PATH}
      GOTRUE_OAUTH_SERVER_ALLOW_DYNAMIC_REGISTRATION: ${OAUTH_SERVER_ALLOW_DYNAMIC_REGISTRATION:-false}
  # La base n'est joignable que depuis le serveur lui-même (sauvegardes, outils), jamais depuis Internet.
  supavisor:
    ports: !override
      - 127.0.0.1:${POSTGRES_PORT}:5432
      - 127.0.0.1:${POOLER_PROXY_PORT_TRANSACTION}:6543
EOF
  if [ "$ESSAI" = "1" ]; then
    cat >> "$PROJET/docker-compose.ia-master.yml" << 'EOF'
  api-gw:
    ports: !override
      - 127.0.0.1:8000:8000
EOF
  fi
  ok "Configuration écrite (adresse : $publique)"
}

ouvrir_pare_feu() {
  [ "$ESSAI" = "1" ] && return 0
  info "Pare-feu du serveur : ports 80 et 443"
  if command -v iptables > /dev/null; then
    for port in 80 443; do
      iptables -C INPUT -p tcp --dport "$port" -j ACCEPT 2> /dev/null ||
        iptables -I INPUT 1 -p tcp --dport "$port" -j ACCEPT
    done
    iptables -C INPUT -p udp --dport 443 -j ACCEPT 2> /dev/null || iptables -I INPUT 1 -p udp --dport 443 -j ACCEPT
    if command -v netfilter-persistent > /dev/null; then
      netfilter-persistent save > /dev/null 2>&1 || true
    elif [ -d /etc/iptables ]; then
      iptables-save > /etc/iptables/rules.v4
    fi
  fi
  if command -v firewall-cmd > /dev/null && firewall-cmd --state > /dev/null 2>&1; then
    firewall-cmd -q --permanent --add-service=http --add-service=https
    firewall-cmd -q --reload
  fi
  ok "Ports 80 et 443 ouverts (pense aussi à la règle dans la console Oracle)"
}

demarrer_supabase() {
  info "Démarrage de Supabase (plusieurs minutes la première fois)"
  compose pull -q || alerte "Téléchargement partiel des images : nouvel essai au démarrage."
  compose up -d --wait --wait-timeout 600 || {
    compose ps
    echec "Supabase ne démarre pas. Journal : sudo docker compose -f $PROJET/docker-compose.yml logs --tail 50"
  }
  ok "Services démarrés"
}

# --------------------------------------------------------------------------------------------------
# Migrations et fonctions d'IA Master
# --------------------------------------------------------------------------------------------------

attendre_base() {
  for _ in $(seq 1 60); do
    # Le stockage crée son schéma au démarrage : les migrations d'IA Master y ajoutent des buckets.
    if [ "$(psql_base -tAc "select to_regclass('storage.buckets') is not null" 2> /dev/null)" = t ]; then
      return 0
    fi
    sleep 5
  done
  echec "La base ne répond pas (ou le stockage n'a pas créé son schéma)."
}

appliquer_migrations() {
  info "Migrations d'IA Master"
  attendre_base
  # Même table de suivi que le CLI Supabase.
  psql_base -c "create schema if not exists supabase_migrations;
    create table if not exists supabase_migrations.schema_migrations (version text primary key, statements text[], name text);"
  local fichier nom version nouvelles=0
  for fichier in "$DEPOT"/supabase/migrations/*.sql; do
    nom=$(basename "$fichier" .sql)
    version=${nom%%_*}
    if [ "$(psql_base -tAc "select 1 from supabase_migrations.schema_migrations where version = '$version'")" = 1 ]; then
      continue
    fi
    {
      cat "$fichier"
      printf "\ninsert into supabase_migrations.schema_migrations (version, name) values ('%s', '%s');\n" "$version" "${nom#*_}"
    } | psql_base --single-transaction -f - || echec "Migration $nom refusée : rien n'a été changé pour elle."
    ok "$nom"
    nouvelles=$((nouvelles + 1))
  done
  [ "$nouvelles" -gt 0 ] || ok "Base déjà à jour"
}

deployer_fonctions() {
  info "Fonctions d'IA Master (${FONCTIONS[*]})"
  local dossier="$PROJET/volumes/functions" f
  # Code partagé : le paquet @ia-master/core (sans ses tests) et le dossier _shared des fonctions.
  rm -rf "$dossier/_ia-master-core" "$dossier/_shared"
  mkdir -p "$dossier/_ia-master-core"
  find "$DEPOT/packages/core/src" -maxdepth 1 -name '*.ts' ! -name '*.test.ts' -exec cp {} "$dossier/_ia-master-core/" \;
  cp -R "$DEPOT/supabase/functions/_shared" "$dossier/_shared"
  for f in "${FONCTIONS[@]}"; do
    rm -rf "${dossier:?}/$f"
    cp -R "$DEPOT/supabase/functions/$f" "$dossier/$f"
  done
  # Une seule carte des imports pour toutes les fonctions (le routeur auto-hébergé ne lit que celle-ci) :
  # celle de Supabase, complétée par celles de nos fonctions ; @ia-master/core pointe vers la copie ci-dessus.
  local cartes=()
  for f in "${FONCTIONS[@]}"; do cartes+=("$dossier/$f/deno.json"); done
  if [ ! -f "$dossier/deno.supabase.jsonc" ]; then cp "$dossier/deno.jsonc" "$dossier/deno.supabase.jsonc"; fi
  sed -e 's#^\s*//.*$##' "$dossier/deno.supabase.jsonc" |
    jq -s '{imports: (reduce .[] as $c ({}; . + ($c.imports // {})) + {"@ia-master/core": "./_ia-master-core/index.ts"})}' \
      - "${cartes[@]}" > "$dossier/deno.jsonc.nouveau"
  mv "$dossier/deno.jsonc.nouveau" "$dossier/deno.jsonc"
  for f in "${FONCTIONS[@]}" _shared; do
    find "$dossier/$f" \( -name '*.test.ts' -o -name 'deno.json' -o -name 'deno.lock' \) -delete
  done
  compose restart functions > /dev/null 2>&1
  ok "Fonctions installées"
}

# --------------------------------------------------------------------------------------------------
# Tâches automatiques : mise à jour depuis main, sauvegarde nocturne
# --------------------------------------------------------------------------------------------------

installer_commande() {
  local source="$DEPOT/serveur/supabase/ia-master-supabase.sh"
  if [ -f "$source" ]; then
    install -m 0755 "$source" /usr/local/bin/ia-master-supabase
  elif [ -f "$0" ] && [ "$(basename "$0")" != "bash" ]; then
    install -m 0755 "$0" /usr/local/bin/ia-master-supabase
  fi
}

installer_minuteries() {
  [ "$ESSAI" = "1" ] && return 0
  info "Mise à jour automatique (10 min) et sauvegarde chaque nuit"
  cat > /etc/systemd/system/ia-master-supabase-maj.service << EOF
[Unit]
Description=IA Master : migrations et fonctions depuis main
After=docker.service network-online.target

[Service]
Type=oneshot
ExecStart=/usr/local/bin/ia-master-supabase mettre-a-jour
EOF
  cat > /etc/systemd/system/ia-master-supabase-maj.timer << 'EOF'
[Unit]
Description=IA Master : mise à jour de Supabase toutes les 10 minutes

[Timer]
OnBootSec=3min
OnUnitActiveSec=10min

[Install]
WantedBy=timers.target
EOF
  cat > /etc/systemd/system/ia-master-supabase-sauvegarde.service << 'EOF'
[Unit]
Description=IA Master : sauvegarde de la base
After=docker.service

[Service]
Type=oneshot
ExecStart=/usr/local/bin/ia-master-supabase sauvegarder
EOF
  cat > /etc/systemd/system/ia-master-supabase-sauvegarde.timer << 'EOF'
[Unit]
Description=IA Master : sauvegarde de la base chaque nuit

[Timer]
OnCalendar=*-*-* 03:30:00
Persistent=true

[Install]
WantedBy=timers.target
EOF
  systemctl daemon-reload
  systemctl enable --now ia-master-supabase-maj.timer ia-master-supabase-sauvegarde.timer > /dev/null 2>&1
  ok "Minuteries actives"
}

attendre_https() {
  local adresse publishable
  adresse=$(adresse_publique)
  publishable=$(lire_env SUPABASE_PUBLISHABLE_KEY)
  info "Vérification de l'adresse $adresse (certificat HTTPS : jusqu'à 3 minutes)"
  for _ in $(seq 1 36); do
    if curl -fsS --max-time 10 "$adresse/auth/v1/health" -H "apikey: $publishable" > /dev/null 2>&1; then
      ok "Supabase répond sur $adresse"
      return 0
    fi
    sleep 5
  done
  alerte "Pas encore de réponse sur $adresse."
  alerte "Vérifie la règle des ports 80 et 443 dans la console Oracle (étape 1), puis : sudo ia-master-supabase statut"
  return 1
}

# --------------------------------------------------------------------------------------------------
# Actions
# --------------------------------------------------------------------------------------------------

action_installer() {
  exiger_root
  local domaine="" site="$SITE_PAR_DEFAUT" forcer=0
  while [ $# -gt 0 ]; do
    case "$1" in
      --domaine) domaine="$2"; shift 2 ;;
      --site) site="$2"; shift 2 ;;
      --forcer) forcer=1; shift ;;
      *) echec "Option inconnue : $1" ;;
    esac
  done
  verifier_machine "$forcer"
  installer_paquets
  if [ -z "$domaine" ]; then
    if [ -f "$PROJET/.env" ] && [ -n "$(lire_env PROXY_DOMAIN)" ] && [ "$(lire_env PROXY_DOMAIN)" != "your-domain.example.com" ]; then
      domaine=$(lire_env PROXY_DOMAIN)
    elif [ "$ESSAI" = "1" ]; then
      domaine="localhost"
    else
      local ip
      ip=$(curl -4 -fsS --max-time 10 https://api.ipify.org || curl -4 -fsS --max-time 10 https://ifconfig.me) ||
        echec "Adresse IP publique introuvable."
      domaine="${ip//./-}.sslip.io"
    fi
  fi
  ok "Adresse choisie : $domaine"
  recuperer_depot
  installer_supabase "$domaine" "$site"
  ouvrir_pare_feu
  demarrer_supabase
  appliquer_migrations
  deployer_fonctions
  installer_commande
  installer_minuteries
  [ "$ESSAI" = "1" ] || action_sauvegarder > /dev/null || true
  attendre_https || true
  action_infos
  cat << EOF

Installation terminée. Suite du guide : secrets GitHub et variables Vercel avec les valeurs ci-dessus.
Ces valeurs se retrouvent à tout moment avec : sudo ia-master-supabase infos
EOF
}

action_infos() {
  exiger_root
  [ -f "$PROJET/.env" ] || echec "Supabase n'est pas installé ici."
  local adresse
  adresse=$(adresse_publique)
  cat << EOF

==================================================================================================
  À recopier dans GitHub et Vercel. Ne les colle jamais dans un chat.
--------------------------------------------------------------------------------------------------
  Adresse (URL)          : $adresse
  Clé publique           : $(lire_env SUPABASE_PUBLISHABLE_KEY)
  Clé secrète            : $(lire_env SUPABASE_SECRET_KEY)
--------------------------------------------------------------------------------------------------
  Connecteur MCP Claude  : $adresse/functions/v1/mcp
  Tableau de bord        : $adresse  (identifiant : $(lire_env DASHBOARD_USERNAME), mot de passe : $(lire_env DASHBOARD_PASSWORD))
  Inscriptions           : $([ "$(lire_env DISABLE_SIGNUP)" = "true" ] && echo "fermées" || echo "OUVERTES (ferme-les après avoir créé ton compte)")
==================================================================================================
EOF
}

action_inscriptions() {
  exiger_root
  local fermer="$1"
  ecrire_env DISABLE_SIGNUP "$fermer"
  compose up -d --wait auth > /dev/null 2>&1
  if [ "$fermer" = "true" ]; then ok "Inscriptions fermées : seul ton compte existe."; else ok "Inscriptions ouvertes."; fi
}

action_mettre_a_jour() {
  exiger_root
  [ -f "$PROJET/.env" ] || echec "Supabase n'est pas installé ici."
  local avant apres
  avant=$(git -C "$DEPOT" rev-parse HEAD 2> /dev/null || echo aucun)
  recuperer_depot
  apres=$(git -C "$DEPOT" rev-parse HEAD)
  if [ "$avant" = "$apres" ] && [ "${1:-}" != "--forcer" ]; then
    return 0
  fi
  echo "IA Master : nouvelle version $apres (avant : $avant)"
  appliquer_migrations
  deployer_fonctions
  installer_commande
}

action_sauvegarder() {
  exiger_root
  mkdir -p "$SAUVEGARDES"
  chmod 700 "$SAUVEGARDES"
  local fichier
  fichier="$SAUVEGARDES/ia-master-$(date +%Y-%m-%d-%H%M).dump"
  docker exec supabase-db pg_dump -U supabase_admin -d postgres -Fc > "$fichier.partiel"
  mv "$fichier.partiel" "$fichier"
  chmod 600 "$fichier"
  # Les 7 plus récentes.
  ls -1t "$SAUVEGARDES"/ia-master-*.dump 2> /dev/null | tail -n +8 | xargs -r rm -f
  ok "Sauvegarde : $fichier ($(du -h "$fichier" | cut -f1))"
}

action_relier_moteur() {
  exiger_root
  [ -f "$PROJET/.env" ] || echec "Supabase n'est pas installé ici."
  local fichier_env=/etc/ia-master/moteur.env lanceur=/usr/local/bin/ia-master-lancer
  local config=/home/iamaster/.config/ia-master/moteur.json
  [ -f "$fichier_env" ] || echec "Aucun moteur IA Master installé sur ce serveur ($fichier_env absent)."
  local code="${1:-}"
  if [ -z "$code" ]; then
    cat << 'EOF'

Dans IA Master : Réglages > Mon serveur IA > « Créer mon script », puis « Copier le script ».
Colle-le ici (clic droit > Coller), puis appuie sur Entrée puis sur Ctrl+D.
EOF
    local colle
    colle=$(cat < /dev/tty)
    code=$(printf '%s\n' "$colle" | grep -o 'IA_MASTER_CODE_APPAIRAGE=[0-9a-f]*' | head -1 | cut -d= -f2)
  fi
  [[ "$code" =~ ^[0-9a-f]{48}$ ]] || echec "Code d'appairage introuvable dans ce que tu as collé."

  local adresse cle ancienne
  adresse=$(adresse_publique)
  cle=$(lire_env SUPABASE_PUBLISHABLE_KEY)
  ancienne=$(grep -m1 '^IA_MASTER_URL=' "$fichier_env" | cut -d= -f2- || true)
  info "Moteur : passage de ${ancienne:-?} à $adresse"
  systemctl stop ia-master.service || true
  cp "$fichier_env" "$fichier_env.avant-supabase-local"
  local ligne
  for ligne in "IA_MASTER_URL=$adresse" "IA_MASTER_CLE_PUBLIQUE=$cle" "IA_MASTER_CODE_APPAIRAGE=$code" \
    "IA_MASTER_SUPABASE_URL=$adresse" "IA_MASTER_SUPABASE_KEY=$cle"; do
    local nom=${ligne%%=*}
    if grep -q "^$nom=" "$fichier_env"; then
      sed -i -e "s|^$nom=.*$|$ligne|" "$fichier_env"
    else
      echo "$ligne" >> "$fichier_env"
    fi
  done
  # Le lanceur télécharge la dernière version du moteur depuis le stockage : celui de ce Supabase désormais.
  if [ -n "$ancienne" ] && [ -f "$lanceur" ]; then
    sed -i -e "s|$ancienne/storage/|$adresse/storage/|g" "$lanceur"
  fi
  # Session de l'ancien Supabase oubliée : le moteur se relie avec le code. Comptes Claude et Gemini gardés.
  if [ -f "$config" ]; then
    jq 'del(.auth, .engineId, .supabaseUrl, .publishableKey) + {auth: {}}' "$config" > "$config.nouveau"
    chown --reference="$config" "$config.nouveau"
    chmod --reference="$config" "$config.nouveau"
    mv "$config.nouveau" "$config"
  fi
  systemctl start ia-master.service
  ok "Moteur relancé. Dans une minute, il apparaît « en ligne » dans Réglages > Mon serveur IA."
  echo "  Journal en direct : sudo journalctl -u ia-master -f   (Ctrl+C pour sortir)"
}

# Tables recopiées depuis un ancien Supabase. Pas les moteurs, appairages, commandes, relevés de quotas, abonnements aux
# notifications ni connexions GitHub : ils dépendent de l'ancien serveur ou de secrets chiffrés propres à l'ancienne base.
TABLES_RECUPEREES=(projects tasks runs notes chats chat_messages provider_accounts reprises_programmees ai_choices notification_prefs)

# psql en administrateur sur la nouvelle base (sans déclencheurs ni contrôles de clés pendant la copie).
psql_admin() {
  docker exec -i -e PGOPTIONS="-c client_min_messages=warning" supabase-db \
    psql -U supabase_admin -d postgres -v ON_ERROR_STOP=1 -X -q "$@"
}

# psql sur l'ancienne base : l'adresse (avec son mot de passe) passe par l'environnement, jamais par la ligne de commande.
psql_ancien() {
  docker exec -i -e ANCIEN="$ANCIEN" -e PGCONNECT_TIMEOUT=30 supabase-db sh -c 'exec psql "$ANCIEN" -v ON_ERROR_STOP=1 -X -q "$@"' psql "$@"
}

action_recuperer_ancien() {
  exiger_root
  [ -f "$PROJET/.env" ] || echec "Supabase n'est pas installé ici."
  cat << 'EOF'

Copie de tes anciennes données (projets, chantiers, notes, conversations) vers ton compte sur ce serveur.
Rien n'est supprimé, ni dans l'ancien Supabase ni ici. Tu peux relancer la commande sans risque de doublons.

Colle l'adresse de connexion de l'ancienne base (« Session pooler », avec le mot de passe à la place de
[YOUR-PASSWORD]), puis Entrée. Elle ne s'affiche pas à l'écran, c'est normal.
EOF
  printf 'Adresse : '
  IFS= read -rs ANCIEN < /dev/tty
  echo
  export ANCIEN
  [[ "$ANCIEN" == postgres://* || "$ANCIEN" == postgresql://* ]] || echec "Ce n'est pas une adresse postgresql://…"
  [[ "$ANCIEN" != *YOUR-PASSWORD* ]] || echec "Remplace [YOUR-PASSWORD] par le mot de passe de l'ancienne base."
  printf 'Adresse e-mail de ton compte IA Master : '
  local email
  IFS= read -r email < /dev/tty
  email=$(printf '%s' "$email" | tr -d '[:space:]' | tr '[:upper:]' '[:lower:]')
  [[ "$email" =~ ^[^@\']+@[^@\']+$ ]] || echec "Adresse e-mail invalide."

  info "Connexion à l'ancienne base"
  local erreur
  if ! erreur=$(psql_ancien -tAc "select count(*) from public.projects" 2>&1); then
    echo "$erreur" | grep -v -i 'password\|postgres://\|postgresql://' | tail -3 >&2
    echec "L'ancienne base ne répond pas. Si elle est bridée (quota dépassé), on réessaie après le 8 janvier."
  fi
  ok "Ancienne base joignable : $erreur projet(s)"

  local ancien_id nouveau_id
  ancien_id=$(psql_ancien -tAc "select id from auth.users where lower(email) = '$email' limit 1")
  if [ -z "$ancien_id" ] && [ "$(psql_ancien -tAc "select count(*) from auth.users")" = 1 ]; then
    ancien_id=$(psql_ancien -tAc "select id from auth.users limit 1")
  fi
  [ -n "$ancien_id" ] || echec "Aucun compte $email dans l'ancienne base."
  nouveau_id=$(psql_admin -tAc "select id from auth.users where lower(email) = '$email' limit 1")
  [ -n "$nouveau_id" ] || echec "Crée d'abord ton compte $email sur le site, puis relance cette commande."
  ok "Ancien compte trouvé, rattaché à ton compte d'ici"

  info "Copie des tables"
  psql_admin -c "drop schema if exists ancien cascade; create schema ancien;"
  local table colonnes_nouvelles colonnes_anciennes colonnes
  local tables_copiees=()
  for table in "${TABLES_RECUPEREES[@]}"; do
    colonnes_nouvelles=$(psql_admin -tAc "select string_agg(column_name, ',' order by ordinal_position) from information_schema.columns where table_schema = 'public' and table_name = '$table' and is_generated = 'NEVER'")
    colonnes_anciennes=$(psql_ancien -tAc "select string_agg(column_name, ',') from information_schema.columns where table_schema = 'public' and table_name = '$table'")
    if [ -z "$colonnes_nouvelles" ] || [ -z "$colonnes_anciennes" ]; then
      alerte "$table : absente d'un côté, ignorée"
      continue
    fi
    # Colonnes communes, dans l'ordre de la nouvelle table.
    colonnes=$(tr ',' '\n' <<< "$colonnes_nouvelles" | grep -Fxf <(tr ',' '\n' <<< "$colonnes_anciennes") | paste -sd, -)
    psql_admin -c "create table ancien.$table (like public.$table including defaults)"
    psql_ancien -c "\\copy (select $colonnes from public.$table where owner_id = '$ancien_id') to stdout" |
      psql_admin -c "\\copy ancien.$table ($colonnes) from stdin" || echec "Copie de $table impossible."
    ok "$table : $(psql_admin -tAc "select count(*) from ancien.$table") ligne(s)"
    tables_copiees+=("$table:$colonnes")
  done

  info "Rattachement à ton compte et ajout dans ta base"
  local sql="set session_replication_role = replica;" entree
  for entree in "${tables_copiees[@]}"; do
    table=${entree%%:*}
    colonnes=${entree#*:}
    sql+="
update ancien.$table set owner_id = '$nouveau_id';"
    # Les anciens moteurs ne sont pas recopiés : on oublie le lien vers eux.
    if [[ ",$colonnes," == *,engine_id,* ]]; then
      sql+="
update ancien.$table set engine_id = null;"
    fi
    if [ "$table" = provider_accounts ]; then
      # Clés d'API chiffrées avec la clé de l'ancienne base : illisibles ici, à ressaisir.
      sql+="
update ancien.provider_accounts set secret_id = null, key_hint = null;"
    fi
    sql+="
insert into public.$table ($colonnes) select $colonnes from ancien.$table on conflict do nothing;"
  done
  sql+="
drop schema ancien cascade;"
  psql_admin --single-transaction -c "$sql" > /dev/null || echec "Ajout refusé : rien n'a été changé dans ta base."
  for entree in "${tables_copiees[@]}"; do
    table=${entree%%:*}
    ok "$table : $(psql_admin -tAc "select count(*) from public.$table where owner_id = '$nouveau_id'") ligne(s) sur ton compte"
  done
  unset ANCIEN
  cat << 'EOF'

Récupération terminée. Recharge IA Master : tes anciens projets sont là.
À refaire à la main : connexion GitHub, clés d'API éventuelles, notifications. Les pièces jointes (fichiers) ne sont pas recopiées.
EOF
}

action_statut() {
  exiger_root
  compose ps --format 'table {{.Name}}\t{{.Status}}'
  if [ "$ESSAI" != "1" ]; then
    systemctl list-timers 'ia-master-supabase-*' --no-pager || true
  fi
  ls -1t "$SAUVEGARDES" 2> /dev/null | head -3 | sed 's/^/  sauvegarde : /' || true
}

action_aide() {
  sed -n '2,23p' "$0" 2> /dev/null | sed 's/^# \{0,1\}//' || echo "Actions : installer, infos, relier-moteur, fermer-inscriptions, ouvrir-inscriptions, mettre-a-jour, sauvegarder, statut"
}

action="${1:-aide}"
[ $# -gt 0 ] && shift
case "$action" in
  installer) action_installer "$@" ;;
  infos) action_infos ;;
  relier-moteur) action_relier_moteur "$@" ;;
  fermer-inscriptions) action_inscriptions true ;;
  ouvrir-inscriptions) action_inscriptions false ;;
  mettre-a-jour) action_mettre_a_jour "$@" ;;
  sauvegarder) action_sauvegarder ;;
  statut) action_statut ;;
  recuperer-ancien) action_recuperer_ancien ;;
  aide | -h | --help) action_aide ;;
  *) echec "Action inconnue : $action (sudo ia-master-supabase aide)" ;;
esac
