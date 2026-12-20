#!/usr/bin/env bash
# wisal-doctor : vérifie qu'une installation de Wisal est prête et dit, en clair, quoi corriger.
#
#   Sur le serveur (utilisateur wisal, groupe docker) — vérification complète :
#     bash wisal-doctor.sh
#     bash wisal-doctor.sh --recette                    # environnement de recette test.wisal.ma
#     bash wisal-doctor.sh --email-test vous@exemple.ma # + envoi réel de 2 e-mails de test (Resend)
#   Depuis votre ordinateur (sans accès au serveur) — tout ce qui se voit d'Internet :
#     bash wisal-doctor.sh --depuis-mon-poste https://wisal.ma
#     bash wisal-doctor.sh --depuis-mon-poste https://test.wisal.ma
#   Options :
#     --seulement dns,mail,tls,entetes,ports,acces,api,services,env,cmi,google,sauvegarde,systeme
#     --ip ADRESSE          IPv4 attendue du serveur (sinon : IP de la machine, ou celle de api.<domaine>)
#     --projet NOM          projet Docker Compose de Dokploy (sinon : détecté par l'adresse du site)
#     --sans-restic-check   ne lance pas « restic check » (quelques minutes sur un gros dépôt)
#     --simulation DOSSIER  rejoue des réponses enregistrées (tests : deploy/dokploy/tests/tester-doctor.sh)
#
# Sortie : ✔ conforme · ✘ à corriger (avec la correction) · ⚠ conseil · ℹ information ; puis « WISAL PRÊT »
# ou la liste des points à corriger. Code de sortie : 0 prêt, 1 points à corriger, 2 mauvais usage.
# Aucune valeur secrète n'est jamais affichée : seules leur présence, leur longueur et leur cohérence sont contrôlées.
# Guide : docs/09-deploiement.md (« Mise en ligne en 10 étapes » et section 20).
# ok() rend toujours 0 : « condition && ok … || ko … » est donc un vrai si/sinon (SC2015).
# Les commandes passées aux conteneurs sont volontairement entre apostrophes : elles s'évaluent dans le conteneur (SC2016).
# shellcheck disable=SC2015,SC2016
set -uo pipefail
export LC_ALL=C

MODE=serveur
URL_SITE=""
DOMAINE=""
INSTANCE=""
EMAIL_TEST=""
SEULEMENT=""
SIM=""
IP_ATTENDUE=""
PROJET=""
RESTIC_CHECK=1

usage() { sed -n '2,22p' "$0" | sed 's/^# \{0,1\}//'; }
while [[ $# -gt 0 ]]; do
  case "$1" in
    --depuis-mon-poste) MODE=poste; URL_SITE="${2:-}"; shift 2 || { usage; exit 2; } ;;
    --recette) INSTANCE=recette; shift ;;
    --domaine) DOMAINE="${2:-}"; shift 2 || exit 2 ;;
    --email-test) EMAIL_TEST="${2:-}"; shift 2 || exit 2 ;;
    --seulement) SEULEMENT=",${2:-},"; shift 2 || exit 2 ;;
    --ip) IP_ATTENDUE="${2:-}"; shift 2 || exit 2 ;;
    --projet) PROJET="${2:-}"; shift 2 || exit 2 ;;
    --sans-restic-check) RESTIC_CHECK=0; shift ;;
    --simulation) SIM="${2:-}"; shift 2 || exit 2 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Paramètre inconnu : $1 (voir --help)" >&2; exit 2 ;;
  esac
done

if [[ -n "$SIM" && ! -d "$SIM" ]]; then echo "Dossier de simulation introuvable : $SIM" >&2; exit 2; fi
if [[ -n "$EMAIL_TEST" && ! "$EMAIL_TEST" =~ ^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$ ]]; then
  echo "--email-test : adresse invalide" >&2; exit 2
fi
if [[ -n "$IP_ATTENDUE" && ! "$IP_ATTENDUE" =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}$ ]]; then echo "--ip : IPv4 attendue (ex. 203.0.113.10)" >&2; exit 2; fi

# Domaine et instance : déduits de l'adresse donnée (https://test.wisal.ma → recette de wisal.ma)
if [[ -n "$URL_SITE" ]]; then
  hote="${URL_SITE#*://}"; hote="${hote%%/*}"; hote="${hote%%:*}"
  hote=$(printf '%s' "$hote" | tr '[:upper:]' '[:lower:]')
  [[ "$hote" =~ ^[a-z0-9.-]+\.[a-z]{2,}$ ]] || { echo "Adresse invalide : $URL_SITE (ex. https://wisal.ma)" >&2; exit 2; }
  case "$hote" in
    test.*) INSTANCE=recette; DOMAINE="${DOMAINE:-${hote#test.}}" ;;
    www.*) DOMAINE="${DOMAINE:-${hote#www.}}" ;;
    *) DOMAINE="${DOMAINE:-$hote}" ;;
  esac
fi
DOMAINE="${DOMAINE:-wisal.ma}"
INSTANCE="${INSTANCE:-production}"
[[ "$DOMAINE" =~ ^[a-z0-9.-]+\.[a-z]{2,}$ ]] || { echo "Domaine invalide : $DOMAINE" >&2; exit 2; }

if [[ $INSTANCE == recette ]]; then
  SITE="test.$DOMAINE"; API="api-test.$DOMAINE"; ADMIN="admin-test.$DOMAINE"; MEDIA="media-test.$DOMAINE"; TILES=""; WWW=""
  SUFFIXE="-test"; DEPOT_RESTIC_HOTE="/srv/wisal/externe/recette"
else
  SITE="$DOMAINE"; API="api.$DOMAINE"; ADMIN="admin.$DOMAINE"; MEDIA="media.$DOMAINE"; TILES="tiles.$DOMAINE"; WWW="www.$DOMAINE"
  SUFFIXE=""; DEPOT_RESTIC_HOTE="/srv/wisal/externe"
fi
PANNEAU="deploy.$DOMAINE"

# ------------------------------------------------------------------ Affichage et bilan
if [[ -t 1 && -z "${NO_COLOR:-}" ]]; then V=$'\e[32m'; R=$'\e[31m'; J=$'\e[33m'; G=$'\e[1m'; N=$'\e[0m'; else V=""; R=""; J=""; G=""; N=""; fi
NB_OK=0; NB_KO=0; NB_AV=0
A_CORRIGER=()
titre() { printf '\n%s── %s ──%s\n' "$G" "$1" "$N"; }
ok() { NB_OK=$((NB_OK + 1)); printf '%s✔%s %s\n' "$V" "$N" "$1"; }
ko() { NB_KO=$((NB_KO + 1)); printf '%s✘ %s%s\n' "$R" "$1" "$N"; [[ -n "${2:-}" ]] && printf '    → Correction : %s\n' "$2"; A_CORRIGER+=("$1"); }
avert() { NB_AV=$((NB_AV + 1)); printf '%s⚠%s %s\n' "$J" "$N" "$1"; [[ -n "${2:-}" ]] && printf '    → Conseil : %s\n' "$2"; return 0; }
info() { printf 'ℹ %s\n' "$1"; }
groupe() { [[ -z "$SEULEMENT" || "$SEULEMENT" == *",$1,"* ]]; }

# ------------------------------------------------------------------ Sondes (remplacées par des fichiers en simulation)
cle() { printf '%s' "$*" | tr -c 'A-Za-z0-9._-' '_'; }
avec_delai() {
  local s="$1"; shift
  if command -v timeout >/dev/null 2>&1; then timeout "$s" "$@"; else perl -e 'alarm shift; exec @ARGV' "$s" "$@"; fi
}

# p_dns TYPE NOM → une valeur par ligne (sans guillemets ni point final)
p_dns() {
  local type="$1" nom="$2"
  if [[ -n "$SIM" ]]; then cat "$SIM/dns/${type}_${nom}" 2>/dev/null; return 0; fi
  if command -v dig >/dev/null 2>&1; then
    dig +short +time=3 +tries=2 @1.1.1.1 "$type" "$nom" 2>/dev/null | filtre_dns "$type"
  else
    # Repli sans dig (Windows, macOS minimal) : DNS sur HTTPS de Cloudflare, réponse JSON lue sans jq
    local num
    case "$type" in A) num=1 ;; AAAA) num=28 ;; CNAME) num=5 ;; TXT) num=16 ;; MX) num=15 ;; CAA) num=257 ;; *) return 0 ;; esac
    curl -fsS --max-time 8 -H 'accept: application/dns-json' "https://cloudflare-dns.com/dns-query?name=$nom&type=$type" 2>/dev/null \
      | grep -oE "\"type\":$num,\"TTL\":[0-9]+,\"data\":\"([^\"\\\\]|\\\\.)*\"" \
      | sed -E 's/^.*"data":"//; s/"$//; s/\\"//g; s/\.$//'
  fi
}
filtre_dns() {
  case "$1" in
    A) grep -E '^[0-9]+(\.[0-9]+){3}$' ;;
    AAAA) grep -E '^[0-9a-fA-F:]+:[0-9a-fA-F:]*$' ;;
    TXT) grep '^"' | sed -E 's/" "//g; s/^"//; s/"$//' ;;
    *) sed -E 's/\.$//; s/"//g' ;;
  esac
}

# p_http MÉTHODE URL [IP] [DONNÉES] [EN-TÊTE] → ligne 1 : code ; puis en-têtes « nom: valeur » (noms en minuscules) ; ligne vide ; corps
p_http() {
  local m="$1" u="$2" ip="${3:-}" d="${4:-}" h="${5:-}"
  if [[ -n "$SIM" ]]; then
    local f; f="$SIM/http/$(cle "$m $u${ip:+ via $ip}")"
    if [[ -f "$f" ]]; then cat "$f"; else echo 000; fi
    return 0
  fi
  local hdr body code hote args
  hdr=$(mktemp); body=$(mktemp)
  args=(-sS -o "$body" -D "$hdr" -w '%{http_code}' --max-time 15 -X "$m")
  if [[ -n "$ip" ]]; then hote="${u#*://}"; hote="${hote%%/*}"; args+=(--resolve "$hote:443:$ip" --resolve "$hote:80:$ip"); fi
  [[ -n "$d" ]] && args+=(--data-binary "$d" -H 'Content-Type: application/json')
  [[ -n "$h" ]] && args+=(-H "$h")
  code=$(curl "${args[@]}" "$u" 2>/dev/null); code="${code:-000}"
  echo "$code"
  tr -d '\r' <"$hdr" | awk '/^[A-Za-z0-9-]+:/ { i = index($0, ":"); v = substr($0, i + 1); sub(/^[ \t]+/, "", v); print tolower(substr($0, 1, i - 1)) ": " v }'
  echo
  head -c 4000 "$body"
  rm -f "$hdr" "$body"
}
http_code() { printf '%s\n' "$1" | head -n 1; }
http_entete() { printf '%s\n' "$1" | sed -n '2,/^$/p' | awk -v n="$2: " 'index($0, n) == 1 { print substr($0, length(n) + 1); exit }'; }
http_corps() { printf '%s\n' "$1" | sed '1,/^$/d'; }

# p_tls HÔTE → « verify=0|1 expire=ok|bientot|critique|inconnu emetteur=… » ou « connexion=impossible »
p_tls() {
  local hote="$1"
  if [[ -n "$SIM" ]]; then cat "$SIM/tls/$hote" 2>/dev/null || echo "connexion=impossible"; return 0; fi
  local sortie cert verify=1 expire=ok emetteur cible="$hote"
  [[ "$cible" == *:* ]] || cible="$cible:443"
  sortie=$(avec_delai 10 openssl s_client -connect "$cible" -servername "${hote%%:*}" </dev/null 2>&1)
  cert=$(printf '%s\n' "$sortie" | sed -n '/-----BEGIN CERTIFICATE-----/,/-----END CERTIFICATE-----/p')
  if [[ -z "$cert" ]]; then
    # openssl ne passe pas (réseau filtré) : curl vérifie au moins la chaîne et le nom
    if curl -fsS -o /dev/null --max-time 10 "https://$cible/" 2>/dev/null || [[ $? -eq 22 ]]; then echo "verify=0 expire=inconnu emetteur=inconnu"; else echo "connexion=impossible"; fi
    return 0
  fi
  grep -q 'Verify return code: 0 ' <<<"$sortie" && verify=0
  emetteur=$(printf '%s\n' "$cert" | openssl x509 -noout -issuer 2>/dev/null | sed 's/^issuer= *//; s/ /_/g')
  if ! printf '%s\n' "$cert" | openssl x509 -noout -checkend $((7 * 86400)) >/dev/null 2>&1; then expire=critique
  elif ! printf '%s\n' "$cert" | openssl x509 -noout -checkend $((21 * 86400)) >/dev/null 2>&1; then expire=bientot; fi
  echo "verify=$verify expire=$expire emetteur=${emetteur:-inconnu}"
}

# p_port HÔTE PORT → ouvert | ferme
p_port() {
  if [[ -n "$SIM" ]]; then cat "$SIM/ports/$1_$2" 2>/dev/null || echo ferme; return 0; fi
  if command -v nc >/dev/null 2>&1; then
    if avec_delai 5 nc -z -w 4 "$1" "$2" >/dev/null 2>&1; then echo ouvert; else echo ferme; fi
  elif avec_delai 5 bash -c "exec 3<>/dev/tcp/$1/$2" 2>/dev/null; then echo ouvert; else echo ferme; fi
}

# p_sys ÉTIQUETTE → sortie d'une commande système (lecture seule)
p_sys() {
  if [[ -n "$SIM" ]]; then cat "$SIM/sys/$1" 2>/dev/null; return 0; fi
  case "$1" in
    ip_publique) ip -4 route get 1.1.1.1 2>/dev/null | awk '{ for (i = 1; i <= NF; i++) if ($i == "src") print $(i + 1) }' ;;
    maintenant) date +%s ;;
    docker) docker info --format '{{.ServerVersion}}' 2>/dev/null ;;
    ecoute) ss -ltnH 2>/dev/null | awk '{ print $4 }' ;;
    port_panneau) docker service inspect dokploy --format '{{range .Endpoint.Ports}}{{.PublishedPort}} {{end}}{{range .Spec.EndpointSpec.Ports}}{{.PublishedPort}} {{end}}' 2>/dev/null ;;
    disque) df -P / | awk 'NR == 2 { sub(/%/, "", $5); print $5 }' ;;
    disque_externe) mountpoint -q /srv/wisal/externe && df -P /srv/wisal/externe | awk 'NR == 2 { sub(/%/, "", $5); print $5 }' ;;
    nfs) if mountpoint -q /srv/wisal/externe && [[ -f "$DEPOT_RESTIC_HOTE/.wisal-externe" ]]; then echo monte; elif mountpoint -q /srv/wisal/externe; then echo sans-temoin; else echo absent; fi ;;
    maj_securite) apt-get -s -o Debug::NoLocking=1 upgrade 2>/dev/null | grep -c '^Inst .*-security' ;;
    unattended) systemctl is-enabled unattended-upgrades 2>/dev/null ;;
    reboot) if [[ -f /var/run/reboot-required ]]; then echo oui; else echo non; fi ;;
    ufw) systemctl is-active ufw 2>/dev/null ;;
    fail2ban) systemctl is-active fail2ban 2>/dev/null ;;
  esac
}

# Conteneurs du projet Compose (Dokploy) de cette instance
p_projet() {
  if [[ -n "$SIM" ]]; then cat "$SIM/docker/projet" 2>/dev/null; return 0; fi
  local id web
  for id in $(docker ps -q --filter label=com.docker.compose.service=api 2>/dev/null); do
    web=$(docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$id" 2>/dev/null | sed -n 's/^WEB_URL=//p')
    if [[ "$web" == "https://$SITE" ]]; then docker inspect -f '{{index .Config.Labels "com.docker.compose.project"}}' "$id"; return 0; fi
  done
}
id_conteneur() { docker ps -aq --filter "label=com.docker.compose.project=$PROJET" --filter "label=com.docker.compose.service=$1" 2>/dev/null | head -n 1; }
# p_etat SERVICE → healthy | unhealthy | starting | running | exited | absent
p_etat() {
  if [[ -n "$SIM" ]]; then cat "$SIM/docker/etat_$1" 2>/dev/null || echo absent; return 0; fi
  local id; id=$(id_conteneur "$1"); [[ -n "$id" ]] || { echo absent; return 0; }
  docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$id" 2>/dev/null || echo absent
}
# p_env SERVICE → NOM=valeur (gardé en mémoire, jamais affiché)
p_env() {
  if [[ -n "$SIM" ]]; then cat "$SIM/docker/env_$1" 2>/dev/null; return 0; fi
  local id; id=$(id_conteneur "$1"); [[ -n "$id" ]] || return 0
  docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$id" 2>/dev/null
}
# p_env_swarm SERVICE → variables d'une Application Dokploy (service Swarm wisal-front…)
p_env_swarm() {
  if [[ -n "$SIM" ]]; then cat "$SIM/docker/swarm_env_$1" 2>/dev/null; return 0; fi
  docker service inspect "$1" -f '{{range .Spec.TaskTemplate.ContainerSpec.Env}}{{println .}}{{end}}' 2>/dev/null
}
p_repliques() {
  if [[ -n "$SIM" ]]; then cat "$SIM/docker/repliques_$1" 2>/dev/null || echo absent; return 0; fi
  docker service ls --filter "name=$1" --format '{{.Name}} {{.Replicas}}' 2>/dev/null | awk -v n="$1" '$1 == n { print $2; f = 1 } END { if (!f) print "absent" }'
}
# p_exec ÉTIQUETTE SERVICE COMMANDE [VARIABLES -e…] → sortie de la commande dans le conteneur (script sur l'entrée standard possible)
p_exec() {
  local etiq="$1" service="$2" commande="$3"; shift 3
  if [[ -n "$SIM" ]]; then
    cat >/dev/null
    if [[ -f "$SIM/docker/exec_$etiq" ]]; then cat "$SIM/docker/exec_$etiq"; return 0; fi
    if [[ -f "$SIM/docker/exec_$etiq.echec" ]]; then cat "$SIM/docker/exec_$etiq.echec"; return 1; fi
    return 127
  fi
  local id; id=$(id_conteneur "$service"); [[ -n "$id" ]] || return 127
  avec_delai 900 docker exec -i "$@" "$id" sh -c "$commande"
}

# Variables lues en mémoire : valeur d'une ligne NOM=…
val() { printf '%s\n' "$1" | awk -v n="$2=" 'index($0, n) == 1 { print substr($0, length(n) + 1); exit }'; }
factice() { grep -qiE 'factice|remplacer|exemple|changeme|example' <<<"$1"; }

# IPv4 dans une plage CIDR (calcul en bash, sans outil externe)
# shellcheck disable=SC2086 # découpage voulu de l'adresse sur les points
ip_num() { local IFS=.; set -- $1; echo $(( ($1 << 24) + ($2 << 16) + ($3 << 8) + $4 )); }
dans_cidr() {
  local ip="$1" reseau="${2%/*}" bits="${2#*/}" masque
  masque=$(( bits == 0 ? 0 : (0xFFFFFFFF << (32 - bits)) & 0xFFFFFFFF ))
  (( ($(ip_num "$ip") & masque) == ($(ip_num "$reseau") & masque) ))
}
# Plages IPv4 publiées par Cloudflare (https://www.cloudflare.com/ips-v4), identiques au middleware wisal-panneau-cloudflare
CLOUDFLARE_V4="173.245.48.0/20 103.21.244.0/22 103.22.200.0/22 103.31.4.0/22 141.101.64.0/18 108.162.192.0/18 190.93.240.0/20 188.114.96.0/20 197.234.240.0/22 198.41.128.0/17 162.158.0.0/15 104.16.0.0/13 104.24.0.0/14 172.64.0.0/13 131.0.72.0/22"
est_cloudflare() { local p; for p in $CLOUDFLARE_V4; do dans_cidr "$1" "$p" && return 0; done; return 1; }

# Chargé par « source » (tests) : fonctions seulement
if [[ "${BASH_SOURCE[0]}" != "$0" ]]; then return 0; fi

# ------------------------------------------------------------------ En-tête
printf '%sWisal doctor%s — %s (%s), %s\n' "$G" "$N" "$SITE" "$INSTANCE" "$([[ $MODE == poste ]] && echo 'depuis votre poste' || echo 'sur le serveur')"
[[ -n "$SIM" ]] && info "mode simulé : réponses lues dans $SIM"

if [[ -z "$IP_ATTENDUE" ]]; then
  if [[ $MODE == serveur ]]; then IP_ATTENDUE=$(p_sys ip_publique | head -n 1); fi
  if [[ -z "$IP_ATTENDUE" ]]; then IP_ATTENDUE=$(p_dns A "$API" | head -n 1); fi
fi
if [[ -n "$IP_ATTENDUE" ]] && est_cloudflare "$IP_ATTENDUE"; then IP_ATTENDUE=""; fi
[[ -n "$IP_ATTENDUE" ]] && info "IP du serveur prise comme référence : $IP_ATTENDUE"

# ------------------------------------------------------------------ 1. DNS
if groupe dns; then
  titre "DNS (Cloudflare)"
  # nom:attendu (gris = « DNS only », orange = « Proxied » pour Cloudflare Access)
  noms=("$SITE:gris" "$API:gris" "$ADMIN:gris" "$MEDIA:gris" "$PANNEAU:orange")
  [[ -n "$WWW" ]] && noms+=("$WWW:gris" "$TILES:gris")
  [[ $INSTANCE == recette ]] && noms=("$SITE:orange" "$ADMIN:orange" "$API:gris" "$MEDIA:gris" "$PANNEAU:orange")
  for entree in "${noms[@]}"; do
    nom="${entree%%:*}"; attendu="${entree##*:}"
    etiquette="${nom%."$DOMAINE"}"; [[ "$nom" == "$DOMAINE" ]] && etiquette="@"
    a=$(p_dns A "$nom" | head -n 1)
    if [[ -z "$a" ]]; then
      ko "DNS : aucun enregistrement A pour $nom" "Cloudflare → $DOMAINE → DNS → Records → Add record : Type A, Name « $etiquette », IPv4 = IP du serveur, Proxy status « $([[ $attendu == gris ]] && echo 'DNS only (nuage gris)' || echo 'Proxied (nuage orange)') »."
      continue
    fi
    if [[ $attendu == gris ]]; then
      if est_cloudflare "$a"; then
        ko "DNS : $nom passe par le proxy Cloudflare (nuage orange) alors qu'il doit être « DNS only »" "Cloudflare → DNS → ligne « $etiquette » → Edit → Proxy status : DNS only (nuage gris). Sinon pas de certificat Let's Encrypt ni d'IP réelle des visiteurs."
      elif [[ -n "$IP_ATTENDUE" && "$a" != "$IP_ATTENDUE" ]]; then
        ko "DNS : $nom pointe vers $a au lieu de $IP_ATTENDUE" "Cloudflare → DNS → ligne « $etiquette » → Edit → IPv4 address = $IP_ATTENDUE."
      else
        ok "DNS : $nom → $a (DNS only)"
      fi
    else
      if est_cloudflare "$a"; then ok "DNS : $nom passe par Cloudflare (Proxied, protégé par Access)"
      else ko "DNS : $nom n'est pas « Proxied » : Cloudflare Access ne peut pas le protéger" "Cloudflare → DNS → ligne « $etiquette » → Edit → Proxy status : Proxied (nuage orange), APRÈS avoir obtenu le certificat (docs/09, étape 6)."; fi
    fi
    if [[ $attendu == gris && -n "$(p_dns AAAA "$nom")" ]]; then
      avert "DNS : $nom a un enregistrement AAAA (IPv6)" "le supprimer tant que l'IPv6 du serveur n'est pas vérifiée : une IPv6 fausse fait échouer les certificats et une partie des visiteurs."
    fi
  done
  caa=$(p_dns CAA "$DOMAINE" | sed 's/[\\"]//g')
  if [[ -z "$caa" ]]; then
    ko "DNS : aucun enregistrement CAA sur $DOMAINE" "Cloudflare → DNS → Add record : Type CAA, Name @, Flags 0, Tag « Only allow specific hostnames » (issue), CA domain name letsencrypt.org."
  elif grep -qiE '^0 issue letsencrypt\.org' <<<"$caa"; then
    ok "DNS : CAA autorise Let's Encrypt"
  else
    ko "DNS : le CAA de $DOMAINE n'autorise pas Let's Encrypt (certificats refusés)" "Cloudflare → DNS → ajouter CAA @ : 0 issue \"letsencrypt.org\"."
  fi
fi

# ------------------------------------------------------------------ 2. E-mails (Resend : mail.<domaine>)
if groupe mail; then
  titre "E-mails (Resend, mail.$DOMAINE)"
  dkim=$(p_dns TXT "resend._domainkey.mail.$DOMAINE")
  if grep -q 'p=' <<<"$dkim"; then ok "DKIM : resend._domainkey.mail.$DOMAINE publié"
  else ko "DKIM absent (resend._domainkey.mail.$DOMAINE)" "Resend → Domains → mail.$DOMAINE : recopier l'enregistrement TXT DKIM dans Cloudflare (DNS only), puis « Verify DNS records »."; fi
  spf=$(p_dns TXT "send.mail.$DOMAINE")
  if grep -q 'v=spf1' <<<"$spf"; then ok "SPF : send.mail.$DOMAINE publié"
  else ko "SPF absent (send.mail.$DOMAINE)" "Resend → Domains → mail.$DOMAINE : recopier l'enregistrement « send » (CNAME ou TXT v=spf1) dans Cloudflare, DNS only."; fi
  if [[ -n "$(p_dns MX "send.mail.$DOMAINE")" ]]; then ok "Retour des rejets : MX de send.mail.$DOMAINE publié"
  else avert "Pas de MX pour send.mail.$DOMAINE" "Resend → Domains : vérifier que tous les enregistrements sont « Verified » (les rejets ne remonteraient pas)."; fi
  dmarc=$(p_dns TXT "_dmarc.$DOMAINE")
  if grep -q 'v=DMARC1' <<<"$dmarc"; then
    ok "DMARC : _dmarc.$DOMAINE publié"
    grep -q 'p=none' <<<"$dmarc" && info "DMARC en mode surveillance (p=none) : passer à p=quarantine après un mois sans envoi rejeté."
  else ko "DMARC absent (_dmarc.$DOMAINE)" "Cloudflare → DNS → Add record : TXT, Name _dmarc, Content « v=DMARC1; p=none; »."; fi

  rep=$(p_http POST "https://$API/api/webhooks/resend" "" '{}')
  case "$(http_code "$rep")" in
    401) ok "Webhook Resend joignable et protégé par signature (requête non signée refusée)" ;;
    503) if [[ $INSTANCE == recette ]]; then avert "Webhook Resend de la recette non configuré (facultatif : statuts « délivré » non suivis)" "Resend → Webhooks → endpoint https://$API/api/webhooks/resend → RESEND_WEBHOOK_SECRET dans Dokploy."
         else ko "Webhook Resend joignable mais secret absent (RESEND_WEBHOOK_SECRET vide)" "Resend → Webhooks → Add endpoint https://$API/api/webhooks/resend (événements email.*) → copier le Signing secret → Dokploy → Compose → Environment → RESEND_WEBHOOK_SECRET → Deploy."; fi ;;
    *) ko "Webhook Resend injoignable (https://$API/api/webhooks/resend → $(http_code "$rep"))" "vérifier que l'API répond (section API ci-dessous) et le fichier Traefik wisal.yml." ;;
  esac

  if [[ $MODE == serveur ]]; then
    # Événement signé avec le vrai secret, envoyé de l'intérieur du conteneur à l'adresse publique : prouve que
    # Resend sera accepté. Type inconnu « wisal.doctor.ping » : sans effet sur le journal des e-mails.
    resultat=$(p_exec webhook_signe api 'node -' <<'JS'
const crypto = require('node:crypto');
const secret = process.env.RESEND_WEBHOOK_SECRET || '';
if (!secret) { console.log('statut=sans-secret'); process.exit(0); }
const id = 'msg_doctor_' + crypto.randomBytes(6).toString('hex');
const ts = String(Math.floor(Date.now() / 1000));
const body = JSON.stringify({ type: 'wisal.doctor.ping', created_at: new Date().toISOString(), data: {} });
const key = Buffer.from(secret.startsWith('whsec_') ? secret.slice(6) : secret, 'base64');
const sig = crypto.createHmac('sha256', key).update(`${id}.${ts}.${body}`).digest('base64');
fetch(`${process.env.API_PUBLIC_URL}/api/webhooks/resend`, { method: 'POST', body,
  headers: { 'content-type': 'application/json', 'svix-id': id, 'svix-timestamp': ts, 'svix-signature': `v1,${sig}` } })
  .then((r) => console.log('statut=' + r.status)).catch((e) => console.log('statut=erreur ' + e.message));
JS
)
    case "$resultat" in
      *statut=204*) ok "Webhook Resend : un événement signé avec le secret configuré est accepté (204)" ;;
      *statut=sans-secret*) : ;;  # déjà signalé ci-dessus
      *statut=401*) ko "Webhook Resend : la signature calculée avec RESEND_WEBHOOK_SECRET est refusée" "recopier le Signing secret exact de l'endpoint dans Dokploy (il commence par whsec_), puis Deploy." ;;
      *) ko "Webhook Resend : test signé impossible ($(printf '%s' "$resultat" | head -c 80))" "vérifier que le conteneur api tourne et sort sur Internet." ;;
    esac
    if [[ -n "$EMAIL_TEST" ]]; then
      envoi=$(p_exec email_test api 'node dist/scripts/email-test-send.js' -e "DESTINATAIRE=$EMAIL_TEST" </dev/null); code=$?
      if [[ $code -eq 0 ]] && ! grep -q 'REFUSÉ' <<<"$envoi"; then ok "E-mail de test : 2 e-mails acceptés par Resend pour $EMAIL_TEST (vérifier la boîte principale et Resend → Logs)"
      else ko "E-mail de test refusé par Resend" "lire le motif : $(printf '%s' "$envoi" | grep -m1 'REFUSÉ' | head -c 160). Clé RESEND_API_KEY (Sending access, domaine mail.$DOMAINE) et domaine « Verified » dans Resend."; fi
    fi
  elif [[ -n "$EMAIL_TEST" ]]; then
    info "--email-test : l'envoi se fait depuis le serveur (relancer wisal-doctor sur le serveur)."
  fi
fi

# ------------------------------------------------------------------ 3. Certificats TLS
if groupe tls; then
  titre "Certificats HTTPS"
  for hote in "$SITE" "$API" "$ADMIN" "$MEDIA" ${WWW:+"$WWW"} ${TILES:+"$TILES"} "$PANNEAU"; do
    t=$(p_tls "$hote")
    case "$t" in
      connexion=impossible*) ko "HTTPS : $hote ne répond pas sur le port 443" "vérifier le DNS de $hote, le pare-feu netcup (443 ouvert) et que Traefik tourne (Dokploy)." ; continue ;;
    esac
    if [[ "$t" != *verify=0* ]]; then
      ko "HTTPS : certificat invalide pour $hote" "attendre 2 minutes après l'installation du fichier Traefik ; sinon Dokploy → Traefik → View Logs (ligne « acme » citant $hote) : DNS faux, CAA, ou nuage orange posé trop tôt."
    elif [[ "$t" == *expire=critique* ]]; then
      ko "HTTPS : le certificat de $hote expire dans moins de 7 jours" "le renouvellement automatique échoue : Dokploy → Traefik → View Logs ; si $hote est derrière Cloudflare Access, ajouter l'application Access « Bypass » pour /.well-known/acme-challenge/."
    elif [[ "$t" == *expire=bientot* ]]; then
      avert "HTTPS : le certificat de $hote expire dans moins de 21 jours" "normalement renouvelé à 30 jours de l'échéance : si ce message persiste, lire les journaux de Traefik."
    elif [[ "$t" == *expire=inconnu* ]]; then
      ok "HTTPS : certificat valide pour $hote (date d'expiration non lisible depuis ce poste)"
    else
      ok "HTTPS : certificat valide pour $hote"
    fi
    emetteur="${t##*emetteur=}"
    if [[ "$emetteur" != inconnu && ! "$emetteur" =~ (Let.s_Encrypt|Google_Trust_Services|Cloudflare|SSL\.com|Sectigo|DigiCert) ]]; then
      avert "HTTPS : émetteur inattendu pour $hote ($emetteur)" "un proxy d'entreprise ou un antivirus intercepte peut-être la connexion de ce poste : refaire le test sur https://www.ssllabs.com/ssltest/."
    fi
  done
fi

# ------------------------------------------------------------------ 4. En-têtes de sécurité, redirections, indexation
if groupe entetes; then
  titre "En-têtes de sécurité et redirections"
  if [[ $INSTANCE == recette ]]; then cible="https://$API/health/live"; else cible="https://$SITE/"; fi
  rep=$(p_http GET "$cible"); code=$(http_code "$rep")
  if [[ "$code" != 200 ]]; then
    ko "$cible répond $code au lieu de 200" "voir les sections API et Services ; puis Dokploy → wisal-front → Deployments."
  else
    hsts=$(http_entete "$rep" strict-transport-security)
    age=$(printf '%s' "$hsts" | sed -n 's/.*max-age=\([0-9]*\).*/\1/p')
    if [[ -n "$age" && "$age" -ge 31536000 ]]; then ok "HSTS (1 an au moins)"; else ko "HSTS absent ou trop court sur $cible" "recopier deploy/dokploy/traefik/wisal.yml (middleware wisal-securite) dans Dokploy → Traefik File System → dynamic."; fi
    [[ "$(http_entete "$rep" x-content-type-options)" == nosniff ]] && ok "X-Content-Type-Options: nosniff" || ko "X-Content-Type-Options absent sur $cible" "même correction : fichier Traefik wisal.yml à jour."
    [[ -n "$(http_entete "$rep" referrer-policy)" ]] && ok "Referrer-Policy" || ko "Referrer-Policy absent sur $cible" "même correction : fichier Traefik wisal.yml à jour."
    csp=$(http_entete "$rep" content-security-policy)
    if [[ -n "$(http_entete "$rep" x-frame-options)" || "$csp" == *frame-ancestors* ]]; then ok "Protection contre l'intégration en cadre (X-Frame-Options / frame-ancestors)"; else ko "Ni X-Frame-Options ni frame-ancestors sur $cible" "même correction : fichier Traefik wisal.yml à jour."; fi
    if [[ $INSTANCE == production ]]; then
      [[ -n "$csp" ]] && ok "Content-Security-Policy présente sur le site" || ko "Content-Security-Policy absente du site" "redéployer wisal-front (la CSP est posée par next.config.ts) avec les bons Build-time Arguments (NEXT_PUBLIC_API_URL…)."
      if grep -qi noindex <<<"$(http_entete "$rep" x-robots-tag)"; then
        ko "Le site public $SITE est marqué « noindex » : Google ne l'indexera pas" "retirer wisal-noindex du routeur wisal-site dans le fichier Traefik (seuls admin et la recette sont non indexés)."
      else ok "Site public indexable (pas de noindex)"; fi
    fi
  fi
  rep=$(p_http GET "http://$SITE/"); loc=$(http_entete "$rep" location)
  if [[ "$(http_code "$rep")" =~ ^30[18]$ && "$loc" == "https://$SITE/"* ]]; then ok "http://$SITE redirige vers HTTPS"
  else ko "http://$SITE ne redirige pas vers https:// (code $(http_code "$rep"))" "fichier Traefik à jour (routeur wisal-http) ; port 80 ouvert dans le pare-feu netcup."; fi
  if [[ -n "$WWW" ]]; then
    rep=$(p_http GET "https://$WWW/immo"); loc=$(http_entete "$rep" location)
    if [[ "$(http_code "$rep")" =~ ^30[18]$ && "$loc" == "https://$SITE/immo" ]]; then ok "$WWW redirige vers $SITE"
    else ko "$WWW ne redirige pas vers https://$SITE (code $(http_code "$rep"))" "fichier Traefik à jour (routeur wisal-www) et enregistrement DNS « www »."; fi
  fi
  if [[ $INSTANCE == production ]]; then
    rep=$(p_http GET "https://$SITE/api/revalidate")
    [[ "$(http_code "$rep")" == 403 ]] && ok "/api/revalidate fermée depuis Internet (403)" || ko "https://$SITE/api/revalidate répond $(http_code "$rep") au lieu de 403" "fichier Traefik à jour (routeur wisal-site-revalidation)."
    rep=$(p_http GET "https://$ADMIN/connexion")
    grep -qi noindex <<<"$(http_entete "$rep" x-robots-tag)" && ok "Admin non indexé (X-Robots-Tag: noindex)" || ko "L'admin $ADMIN n'envoie pas X-Robots-Tag: noindex" "fichier Traefik à jour (middleware wisal-noindex sur wisal-admin)."
  else
    for u in "https://$API/health/live" "https://$MEDIA/"; do
      rep=$(p_http GET "$u")
      grep -qi noindex <<<"$(http_entete "$rep" x-robots-tag)" && ok "Recette non indexée : $u (noindex)" || ko "Recette indexable : $u sans X-Robots-Tag: noindex" "recopier deploy/dokploy/traefik/wisal-recette.yml dans Dokploy → Traefik File System → dynamic."
    done
  fi
fi

# ------------------------------------------------------------------ 5. Ports internes fermés
if groupe ports; then
  titre "Ports internes fermés"
  INTERDITS="3000 3200 4000 5432 6379 8080 8081 8082 3310 2322 9000"
  if [[ $MODE == poste ]]; then
    if [[ -z "$IP_ATTENDUE" ]]; then
      avert "Ports non testés : IP du serveur inconnue" "relancer avec --ip ADRESSE_DU_SERVEUR."
    elif [[ "$(p_port "$IP_ATTENDUE" 443)" != ouvert ]]; then
      # Témoin : si même 443 est injoignable d'ici, un port « fermé » ne prouverait rien
      avert "Ports non vérifiables depuis ce poste (même le port 443 de $IP_ATTENDUE est injoignable)" "réseau filtré : refaire le test depuis une autre connexion (4G)."
    else
      ouverts=""
      for p in $INTERDITS; do [[ "$(p_port "$IP_ATTENDUE" "$p")" == ouvert ]] && ouverts="$ouverts $p"; done
      if [[ -z "$ouverts" ]]; then ok "Aucun port interne joignable depuis Internet ($INTERDITS fermés ; 443 ouvert)"
      else ko "Ports ouverts depuis Internet :$ouverts" "netcup SCP → Firewall : n'autoriser en entrée que 22/tcp, 80/tcp, 443/tcp et 443/udp ; Dokploy → Web Server → Disable Port 3000."; fi
    fi
  else
    ecoute=$(p_sys ecoute)
    ouverts=""
    for p in $INTERDITS; do
      lignes=$(grep -E ":$p\$" <<<"$ecoute")
      if [[ -n "$lignes" ]] && grep -vqE '^(127\.|\[?::1\]?:|localhost)' <<<"$lignes"; then ouverts="$ouverts $p"; fi
    done
    panneau=$(p_sys port_panneau)
    if [[ " $panneau " == *" 3000 "* ]]; then
      ko "Le panneau Dokploy est encore publié sur le port 3000" "une fois connecté par https://$PANNEAU : Dokploy → Web Server → Disable Port 3000."
    fi
    if [[ -z "$ouverts" ]]; then ok "Aucun port interne en écoute sur une adresse publique"
    else ko "Ports en écoute sur une adresse publique :$ouverts" "aucun service Wisal ne doit publier de port (compose sans « ports: ») ; vérifier « sudo ss -ltnp » et le pare-feu netcup (22, 80, 443 seulement)."; fi
    info "Le pare-feu réseau netcup ne se voit pas d'ici : lancer aussi « wisal-doctor.sh --depuis-mon-poste https://$SITE » depuis votre ordinateur."
  fi
fi

# ------------------------------------------------------------------ 6. Cloudflare Access
if groupe acces; then
  titre "Cloudflare Access"
  proteges=("$PANNEAU")
  [[ $INSTANCE == recette ]] && proteges=("$SITE" "$ADMIN" "$PANNEAU")
  for hote in "${proteges[@]}"; do
    rep=$(p_http GET "https://$hote/"); loc=$(http_entete "$rep" location)
    if [[ "$(http_code "$rep")" =~ ^30[1278]$ && "$loc" == *cloudflareaccess.com* ]]; then ok "Cloudflare Access protège $hote (connexion demandée)"
    else ko "Cloudflare Access n'est pas actif sur $hote (code $(http_code "$rep"))" "Cloudflare Zero Trust → Access → Applications → Add → Self-hosted : domaine $hote, politique Allow limitée à vos adresses e-mail (docs/09, étape 6)."; fi
    if [[ -n "$IP_ATTENDUE" ]]; then
      rep=$(p_http GET "https://$hote/" "$IP_ATTENDUE"); code=$(http_code "$rep")
      if [[ "$code" == 403 || "$code" == 000 ]]; then ok "$hote n'est pas joignable en contournant Cloudflare (accès direct à l'IP refusé)"
      else ko "$hote est joignable directement par l'IP du serveur (code $code) : Access est contournable" "$([[ "$hote" == "$PANNEAU" ]] && echo "Dokploy → Traefik File System → dynamic/dokploy.yml : ajouter « middlewares: [wisal-panneau-cloudflare@file] » au routeur HTTPS du panneau" || echo "recopier deploy/dokploy/traefik/wisal-recette.yml (middleware wisal-panneau-cloudflare sur la recette)")."; fi
    fi
    rep=$(p_http GET "http://$hote/.well-known/acme-challenge/wisal-doctor"); loc=$(http_entete "$rep" location)
    if [[ "$loc" == *cloudflareaccess.com* ]]; then
      ko "Le renouvellement du certificat de $hote sera bloqué par Access" "Zero Trust → Access → Applications → Add → Self-hosted : domaine $hote, chemin .well-known/acme-challenge/, politique Action « Bypass », Include « Everyone »."
    else ok "Renouvellement Let's Encrypt de $hote possible (chemin ACME non bloqué)"; fi
  done
fi

# ------------------------------------------------------------------ 7. API et carte
if groupe api; then
  titre "API"
  rep=$(p_http GET "https://$API/health"); corps=$(http_corps "$rep")
  if [[ "$(http_code "$rep")" == 200 && "$corps" == *'"status":"ok"'* ]]; then ok "API en bonne santé (base et Redis joignables) : https://$API/health"
  else
    detail=$(printf '%s' "$corps" | grep -oE '"(database|redis)":"ko"' | tr -d '"' | tr '\n' ' ')
    ko "API en mauvaise santé : https://$API/health → $(http_code "$rep") ${detail}" "Dokploy → Compose wisal → Logs du service api (et postgres/redis si cités)."
  fi
  if [[ -n "$TILES" ]]; then
    rep=$(p_http GET "https://$TILES/current.pmtiles" "" "" "Range: bytes=0-6"); code=$(http_code "$rep")
    if [[ "$code" == 206 && "$(http_corps "$rep")" == PMTiles* ]]; then ok "Carte de secours servie (https://$TILES/current.pmtiles, requêtes partielles)"
    elif [[ "$code" == 404 ]]; then info "Carte de secours pas encore construite (facultatif : docs/09 section 15)."
    else avert "Carte de secours : https://$TILES/current.pmtiles répond $code" "docs/10-cartes.md (fichier /srv/wisal/maps/public/current.pmtiles)."; fi
  fi
fi

# ------------------------------------------------------------------ Partie serveur
if [[ $MODE == poste ]]; then
  if groupe services || groupe env || groupe cmi || groupe google || groupe sauvegarde || groupe systeme; then
    printf '\n'; info "Services, variables, CMI, Google, sauvegardes et système : vérifiés sur le serveur (ssh wisal@IP puis bash wisal-doctor.sh$([[ $INSTANCE == recette ]] && echo ' --recette'))."
  fi
else
  if [[ -z "$SIM" ]] && [[ -z "$(p_sys docker)" ]]; then
    titre "Serveur"
    ko "Docker inaccessible pour cet utilisateur" "lancer en tant que « wisal » (groupe docker, créé par bootstrap-ubuntu.sh) ou avec sudo."
  else
    [[ -n "$PROJET" ]] || PROJET=$(p_projet)
    if groupe sauvegarde; then
      # Montage du Storage Space : vérifiable dès l'étape 5 (avant tout déploiement)
      titre "Stockage externe des sauvegardes"
      case "$(p_sys nfs)" in
        monte) ok "netcup Storage Space monté (/srv/wisal/externe) et marqué comme destination externe" ;;
        sans-temoin) ko "Storage Space monté mais sans fichier témoin dans $DEPOT_RESTIC_HOTE" "sudo install -d -o 1000 -g 1000 $DEPOT_RESTIC_HOTE && sudo touch $DEPOT_RESTIC_HOTE/.wisal-externe" ;;
        *) ko "netcup Storage Space non monté sur /srv/wisal/externe" "panneau client netcup (CCP) : activer l'IP ${IP_ATTENDUE:-du serveur} pour le Storage Space ; puis sudo bash /root/bootstrap-ubuntu.sh --nfs-sauvegardes ADRESSE:/chemin, et Deploy du Compose." ;;
      esac
    fi
    if [[ -z "$PROJET" ]] && { groupe services || groupe env || groupe cmi || groupe google || groupe sauvegarde; }; then
      titre "Services"
      ko "Aucun Compose Dokploy dont le site est https://$SITE" "Dokploy → projet Wisal → Compose $([[ $INSTANCE == recette ]] && echo wisal-recette || echo wisal) → Deploy (étape 9 du guide) ; ou préciser --projet NOM."
    elif [[ -n "$PROJET" ]]; then
      ENV_API=$(p_env api)
      ENV_SAUV=$(p_env sauvegarde)

      if groupe services; then
        titre "Services (projet $PROJET)"
        for s in postgres redis openfga clamav api worker statique sauvegarde; do
          e=$(p_etat "$s")
          case "$e" in
            healthy) ok "Service $s : en bonne santé" ;;
            starting) if [[ $s == clamav ]]; then avert "Service clamav : démarrage en cours (jusqu'à 5 minutes)" "relancer wisal-doctor dans quelques minutes."; else avert "Service $s : démarrage en cours" "relancer wisal-doctor dans une minute."; fi ;;
            *) ko "Service $s : $e" "Dokploy → Compose → onglet Logs, service $s ; puis Deploy." ;;
          esac
        done
        e=$(p_etat photon)
        case "$e" in absent) info "Photon (adresses de secours) éteint : normal tant que COMPOSE_PROFILES=secours n'est pas ajouté (section 15)." ;;
          healthy) ok "Service photon : en bonne santé" ;; *) ko "Service photon : $e" "deploy/photon/README.md (index importé ?) ou retirer COMPOSE_PROFILES=secours." ;; esac
        [[ "$(p_exec redis_ping redis 'REDISCLI_AUTH="$REDIS_PASSWORD" redis-cli ping' </dev/null)" == *PONG* ]] && ok "Redis répond (PING)" || ko "Redis ne répond pas au PING" "Dokploy → Compose → Logs du service redis (mot de passe REDIS_PASSWORD ?)."
        [[ "$(p_exec pg_isready postgres 'pg_isready -U wisal -d wisal' </dev/null)" == *"accepting connections"* ]] && ok "PostgreSQL accepte les connexions" || ko "PostgreSQL n'accepte pas les connexions" "Dokploy → Compose → Logs du service postgres (disque plein ?)."
        [[ "$(p_exec openfga_probe openfga '/usr/local/bin/grpc_health_probe -addr=127.0.0.1:8081' </dev/null)" == *SERVING* ]] && ok "OpenFGA (autorisations) répond" || ko "OpenFGA ne répond pas" "Dokploy → Compose → Logs des services openfga-migrate puis openfga."
        [[ "$(p_exec clamav_ping clamav 'clamdcheck.sh && echo CLAMD_OK' </dev/null)" == *CLAMD_OK* ]] && ok "ClamAV (antivirus) répond" || ko "ClamAV ne répond pas" "attendre 5 minutes après un déploiement ; sinon Logs du service clamav (mémoire ?)."
        for app in "wisal-front$SUFFIXE" "wisal-admin$SUFFIXE"; do
          r=$(p_repliques "$app")
          if [[ "$r" =~ ^([0-9]+)/([0-9]+) && "${BASH_REMATCH[1]}" -ge 1 && "${BASH_REMATCH[1]}" == "${BASH_REMATCH[2]}" ]]; then ok "Application $app : en ligne ($r)"
          elif [[ "$r" == absent ]]; then ko "Application $app introuvable" "Dokploy → Create Service → Application, App Name exactement « $app » (docs/09 section 7.2)."
          else ko "Application $app : $r répliques prêtes" "Dokploy → $app → Deployments / Logs."; fi
        done
      fi

      if groupe env; then
        titre "Variables d'environnement (valeurs jamais affichées)"
        manquantes=""; factices=""; courtes=""
        obligatoires="JWT_SECRET TOKEN_PEPPER API_INTERNAL_TOKEN REVALIDATE_TOKEN OPENFGA_API_TOKEN RESEND_API_KEY DATABASE_URL REDIS_URL CLAMAV_HOST EMAIL_FROM WEB_URL API_PUBLIC_URL MEDIA_PUBLIC_URL"
        # Webhook Resend : obligatoire en production (statuts, liste de suppression), facultatif en recette
        [[ $INSTANCE == production ]] && obligatoires="$obligatoires RESEND_WEBHOOK_SECRET"
        for v in $obligatoires; do
          x=$(val "$ENV_API" "$v")
          if [[ -z "$x" ]]; then manquantes="$manquantes $v"
          elif factice "$x"; then factices="$factices $v"
          fi
        done
        for v in JWT_SECRET TOKEN_PEPPER API_INTERNAL_TOKEN REVALIDATE_TOKEN OPENFGA_API_TOKEN; do
          x=$(val "$ENV_API" "$v"); [[ -n "$x" && ${#x} -lt 32 ]] && courtes="$courtes $v"
        done
        [[ -z "$manquantes" ]] && ok "Variables obligatoires de l'API présentes" || ko "Variables manquantes dans le Compose :$manquantes" "Dokploy → Compose → Environment : coller les lignes du fichier wisal-secrets-….env (deploy/generer-secrets.sh) et les clés tierces, puis Deploy."
        [[ -z "$factices" ]] || ko "Valeurs d'exemple encore en place :$factices" "remplacer par les vraies valeurs (fichier de secrets généré, clés Resend), puis Deploy."
        [[ -z "$courtes" ]] || ko "Secrets trop courts (32 caractères au moins) :$courtes" "les régénérer avec deploy/generer-secrets.sh."
        dupliques=""
        liste="JWT_SECRET TOKEN_PEPPER API_INTERNAL_TOKEN REVALIDATE_TOKEN OPENFGA_API_TOKEN"
        for a in $liste; do for b in $liste; do
          [[ "$a" < "$b" ]] || continue
          xa=$(val "$ENV_API" "$a"); xb=$(val "$ENV_API" "$b")
          [[ -n "$xa" && "$xa" == "$xb" ]] && dupliques="$dupliques $a=$b"
        done; done
        [[ -z "$dupliques" ]] && ok "Secrets internes tous différents" || ko "Même valeur réutilisée pour :$dupliques" "un secret différent par variable (deploy/generer-secrets.sh)."
        rmdp=$(val "$ENV_SAUV" BACKUP_RESTIC_PASSWORD)
        if [[ -z "$rmdp" ]]; then ko "BACKUP_RESTIC_PASSWORD absent (service sauvegarde)" "coller la ligne du fichier de secrets dans Dokploy → Environment, puis Deploy."
        elif factice "$rmdp" || [[ ${#rmdp} -lt 24 ]]; then ko "BACKUP_RESTIC_PASSWORD factice ou trop court (24 caractères au moins)" "valeur du fichier de secrets généré (2 copies hors ligne)."
        else ok "Mot de passe des sauvegardes présent ($(printf '%s' "$rmdp" | wc -c | tr -d ' ') caractères)"; fi
        alerte=$(val "$ENV_SAUV" BACKUP_ALERT_EMAIL)
        if [[ -z "$alerte" ]] || factice "$alerte"; then avert "BACKUP_ALERT_EMAIL vide ou d'exemple : aucune alerte si une sauvegarde échoue" "renseigner votre adresse dans Dokploy → Environment."; else ok "Alerte d'échec de sauvegarde : adresse renseignée"; fi
        ENV_FRONT=$(p_env_swarm "wisal-front$SUFFIXE")
        for v in API_INTERNAL_TOKEN REVALIDATE_TOKEN; do
          xa=$(val "$ENV_API" "$v"); xf=$(val "$ENV_FRONT" "$v")
          if [[ -z "$xf" ]]; then ko "$v absent de l'application wisal-front$SUFFIXE" "Dokploy → wisal-front$SUFFIXE → Environment : même valeur que dans le Compose, puis Deploy."
          elif [[ "$xa" != "$xf" ]]; then ko "$v différent entre le Compose et wisal-front$SUFFIXE" "recopier la valeur du Compose (fichier de secrets) dans wisal-front$SUFFIXE → Environment, puis Deploy des deux."
          else ok "$v identique dans le Compose et wisal-front$SUFFIXE"; fi
        done
        redir=$(val "$ENV_API" EMAIL_REDIRECT_TO); demo=$(val "$ENV_API" DEMO_DATA_ALLOWED)
        if [[ $INSTANCE == production ]]; then
          [[ -z "$redir" ]] && ok "E-mails envoyés aux vrais destinataires (EMAIL_REDIRECT_TO vide)" || ko "EMAIL_REDIRECT_TO est renseigné en production : tous les e-mails partent vers une seule adresse" "Dokploy → Compose wisal → Environment : supprimer EMAIL_REDIRECT_TO, puis Deploy."
          [[ "$demo" != true ]] && ok "Données d'exemple interdites en production" || ko "DEMO_DATA_ALLOWED=true en production" "le supprimer des variables du Compose wisal, puis Deploy."
        else
          if [[ -n "$redir" ]] && factice "$redir"; then ko "Recette : EMAIL_REDIRECT_TO contient encore l'adresse d'exemple" "Dokploy → Compose wisal-recette → Environment : EMAIL_REDIRECT_TO=votre adresse, puis Deploy."
          else [[ -n "$redir" ]] && ok "Recette : tous les e-mails redirigés vers une seule adresse" || ko "Recette : EMAIL_REDIRECT_TO vide, les e-mails partiraient vers de vraies adresses" "Dokploy → Compose wisal-recette → Environment : EMAIL_REDIRECT_TO=votre adresse, puis Deploy."; fi
          [[ -n "$(val "$ENV_API" GOOGLE_CLIENT_ID)" ]] && avert "Recette : connexion Google active (contourne la redirection des e-mails)" "laisser GOOGLE_CLIENT_ID vide en recette."
        fi
        for v in GOOGLE_MAPS_BROWSER_KEY GOOGLE_PLACES_API_KEY GOOGLE_CLIENT_ID; do
          [[ $INSTANCE == recette && $v == GOOGLE_CLIENT_ID ]] && continue
          [[ -n "$(val "$ENV_API" "$v")" ]] || info "$v vide : fonctionnalité de repli (carte Wisal, pas de bouton Google). À renseigner quand la clé est prête."
        done
      fi

      if groupe cmi; then
        titre "Paiement CMI"
        cid=$(val "$ENV_API" CMI_CLIENT_ID); ckey=$(val "$ENV_API" CMI_STORE_KEY); test_mode=$(val "$ENV_API" CMI_TEST_MODE); gw=$(val "$ENV_API" CMI_GATEWAY_URL); rep_cmi=$(val "$ENV_API" CMI_CALLBACK_RESPONSE)
        if [[ -z "$cid" && -z "$ckey" ]]; then
          if [[ $INSTANCE == recette ]]; then avert "CMI non configuré en recette : paiement par carte désactivé" "coller les identifiants de TEST du CMI (CMI_CLIENT_ID, CMI_STORE_KEY) pour tester les achats."
          else avert "CMI non configuré : paiement par carte désactivé (normal avant le contrat)" "à la réception des identifiants : docs/09 section 8.5."; fi
        elif [[ -z "$cid" || -z "$ckey" ]]; then ko "CMI à moitié configuré (CMI_CLIENT_ID et CMI_STORE_KEY vont ensemble)" "Dokploy → Environment : renseigner les deux, puis Deploy."
        else
          if [[ "$test_mode" == true && "$gw" == *testpayment* ]]; then ok "CMI configuré en mode TEST (passerelle de test)"
            [[ $INSTANCE == production ]] && info "Production encore en mode test CMI : passage en production à faire après validation de la banque (docs/09 section 8.6)."
          elif [[ "$test_mode" == false && "$gw" != *testpayment* && "$gw" == https://* ]]; then
            if [[ $INSTANCE == recette ]]; then ko "La recette est en mode PRODUCTION CMI : de vraies cartes seraient débitées" "CMI_TEST_MODE=true et CMI_GATEWAY_URL=https://testpayment.cmi.co.ma/fim/est3Dgate avec les identifiants de test."
            else ok "CMI configuré en mode PRODUCTION"; fi
          else ko "CMI incohérent : CMI_TEST_MODE=$test_mode avec la passerelle ${gw:-vide}" "mode test → passerelle testpayment.cmi.co.ma ; production → CMI_TEST_MODE=false et l'URL de production fournie par la banque."; fi
          [[ "$rep_cmi" == POSTAUTH || "$rep_cmi" == APPROVED ]] && ok "Réponse au rappel CMI : $rep_cmi" || ko "CMI_CALLBACK_RESPONSE invalide" "POSTAUTH ou APPROVED selon le contrat CMI."
        fi
      fi

      if groupe google; then
        titre "Google Maps"
        if [[ -z "$(val "$ENV_API" GOOGLE_PLACES_API_KEY)" ]]; then
          info "Clé serveur Google absente : adresses par Photon / épingle (repli prévu)."
        else
          # Appel réel depuis le conteneur (donc depuis l'IP du serveur) ; la clé ne sort pas du conteneur
          r=$(p_exec google_places api 'node -' <<'JS'
fetch('https://places.googleapis.com/v1/places:autocomplete', { method: 'POST',
  headers: { 'content-type': 'application/json', 'x-goog-api-key': process.env.GOOGLE_PLACES_API_KEY || '' },
  body: JSON.stringify({ input: 'Meknès', includedRegionCodes: ['ma'], languageCode: 'fr' }) })
  .then(async (r) => { const t = await r.text(); let raison = ''; try { const j = JSON.parse(t); raison = (j.error && (j.error.status + ' ' + JSON.stringify(j.error.details || []).match(/"reason":"([A-Z_]+)"/)?.[1])) || ''; } catch {} console.log('statut=' + r.status + ' ' + raison); })
  .catch((e) => console.log('statut=erreur ' + e.message));
JS
)
          case "$r" in
            *statut=200*) ok "Clé serveur Google : appel Places (New) réussi depuis l'IP du serveur" ;;
            *API_KEY_IP_ADDRESS_BLOCKED*) ko "Clé serveur Google refusée pour l'IP de ce serveur" "Google Cloud → Identifiants → « Wisal - serveur » → Restrictions d'application : Adresses IP = ${IP_ATTENDUE:-IP du serveur}." ;;
            *API_KEY_SERVICE_BLOCKED*|*SERVICE_DISABLED*) ko "Clé serveur Google : API Places (New) non autorisée sur la clé" "Google Cloud → API activées : Places API (New) ; et dans la clé : Restrictions d'API → Places API (New), Geocoding API." ;;
            *) ko "Clé serveur Google : appel refusé ($(printf '%s' "$r" | head -c 80))" "vérifier GOOGLE_PLACES_API_KEY (clé « Wisal - serveur ») et la facturation du projet Google Cloud." ;;
          esac
          info "Restriction de la clé serveur à l'IP ${IP_ATTENDUE:-du serveur} : à confirmer une fois dans Google Cloud (non visible par un appel autorisé)."
        fi
      fi

      if groupe sauvegarde; then
        titre "Sauvegardes (restic)"
        temoin=$(p_exec temoin sauvegarde 'cat /sauvegardes/.derniere-reussite 2>/dev/null' </dev/null | tr -dc '0-9')
        maintenant=$(p_sys maintenant | tr -dc '0-9')
        if [[ -z "$temoin" ]]; then
          ko "Aucune sauvegarde réussie à ce jour" "Dokploy → Compose → service sauvegarde → Terminal → wisal-sauvegarde --verifier (étape 10 du guide)."
        else
          age_h=$(( (maintenant - temoin) / 3600 ))
          if [[ $age_h -lt 26 ]]; then ok "Dernière sauvegarde réussie il y a ${age_h} h"
          else ko "Dernière sauvegarde réussie il y a ${age_h} h (plus de 26 h)" "lire /sauvegardes/journal.log (terminal du service sauvegarde) ; puis wisal-sauvegarde."; fi
        fi
        if [[ $RESTIC_CHECK -eq 1 ]]; then
          rc=$(p_exec restic_check sauvegarde 'export RESTIC_PASSWORD="$BACKUP_RESTIC_PASSWORD"; restic -r /externe/wisal-restic check 2>&1 | tail -n 3' </dev/null)
          if [[ "$rc" == *"no errors were found"* ]]; then ok "restic check : dépôt de sauvegardes intact"
          elif [[ "$rc" == *"wrong password"* || "$rc" == *"no key found"* ]]; then ko "restic check : mot de passe refusé par le dépôt" "BACKUP_RESTIC_PASSWORD doit être celui de la copie hors ligne (docs/09 section 13.1)."
          else ko "restic check : erreur ($(printf '%s' "$rc" | tr '\n' ' ' | head -c 120))" "docs/09 section 13.3 ; si le dépôt n'existe pas encore, lancer d'abord wisal-sauvegarde."; fi
        else info "restic check non lancé (--sans-restic-check)."; fi
      fi
    fi

    if groupe systeme; then
      titre "Système"
      d=$(p_sys disque | tr -dc '0-9')
      if [[ -z "$d" ]]; then avert "Espace disque illisible" ""
      elif [[ $d -ge 90 ]]; then ko "Disque plein à ${d} %" "sudo docker system prune (images inutilisées) ; vérifier /var/lib/docker et le cache du site."
      elif [[ $d -ge 80 ]]; then avert "Disque rempli à ${d} %" "faire de la place avant 90 % (sudo docker image prune -a)."
      else ok "Disque : ${d} % utilisés"; fi
      de=$(p_sys disque_externe | tr -dc '0-9')
      [[ -n "$de" && $de -ge 80 ]] && avert "Storage Space rempli à ${de} %" "réduire BACKUP_KEEP_MONTHLY ou agrandir le Storage Space."
      [[ "$(p_sys unattended)" == enabled ]] && ok "Mises à jour de sécurité automatiques actives" || ko "Mises à jour de sécurité automatiques désactivées" "relancer sudo bash /root/bootstrap-ubuntu.sh (idempotent)."
      n=$(p_sys maj_securite | tr -dc '0-9'); n="${n:-0}"
      [[ $n -eq 0 ]] && ok "Aucune mise à jour de sécurité en attente" || avert "$n mise(s) à jour de sécurité en attente" "appliquées cette nuit automatiquement ; ou tout de suite : sudo unattended-upgrade."
      [[ "$(p_sys reboot)" == oui ]] && avert "Redémarrage nécessaire (noyau mis à jour)" "instantané netcup, puis sudo reboot un dimanche matin."
      [[ "$(p_sys ufw)" == active ]] && ok "Pare-feu ufw actif" || ko "Pare-feu ufw inactif" "sudo ufw --force enable (après avoir vérifié que 22 est autorisé)."
      [[ "$(p_sys fail2ban)" == active ]] && ok "fail2ban actif (protection SSH)" || ko "fail2ban inactif" "sudo systemctl enable --now fail2ban"
    fi
  fi
fi

# ------------------------------------------------------------------ Bilan
printf '\n%s══ Bilan ══%s %d ✔  %d ✘  %d ⚠\n' "$G" "$N" "$NB_OK" "$NB_KO" "$NB_AV"
if [[ $NB_KO -eq 0 ]]; then
  printf '%s%sWISAL PRÊT%s (%s, %s)\n' "$G" "$V" "$N" "$SITE" "$([[ $MODE == poste ]] && echo 'vérifications visibles depuis Internet' || echo 'vérification complète')"
  [[ $NB_AV -gt 0 ]] && echo "Les conseils ⚠ ci-dessus ne bloquent pas la mise en ligne."
  exit 0
fi
printf '%s%sWISAL PAS ENCORE PRÊT%s — %d point(s) à corriger :\n' "$G" "$R" "$N" "$NB_KO"
i=1; for p in "${A_CORRIGER[@]}"; do printf '  %d. %s\n' "$i" "$p"; i=$((i + 1)); done
echo "Corriger dans l'ordre, puis relancer wisal-doctor."
exit 1
