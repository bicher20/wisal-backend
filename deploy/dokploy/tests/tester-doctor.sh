#!/usr/bin/env bash
# Tests de deploy/wisal-doctor.sh, sans serveur ni Internet :
#  1. fonctions de bas niveau (plages IP Cloudflare, lecture DNS sur HTTPS, en-têtes HTTP réels sur un serveur local,
#     ports, certificats réels produits par openssl) ;
#  2. mode simulé : une installation « tout vert » donne WISAL PRÊT (serveur et poste, production et recette),
#     puis chaque panne, introduite seule, est détectée avec sa correction et fait échouer le bilan ;
#  3. aucune valeur secrète des variables d'environnement n'apparaît jamais dans la sortie.
# Usage : bash deploy/dokploy/tests/tester-doctor.sh   → DOCTOR_TEST_OK
# « [[ condition ]]; verifier $? … » : code de la condition voulu (SC2319). Le script testé est chargé par chemin
# calculé (SC1090/SC1091) ; les fausses commandes dig/curl/command remplacent les vraies dans p_dns (SC2329) ;
# les accents graves des réponses simulées sont du texte (SC2016).
# shellcheck disable=SC2319,SC1090,SC1091,SC2329,SC2016
set -uo pipefail
ICI="$(cd "$(dirname "$0")" && pwd)"
DOCTOR="$ICI/../../wisal-doctor.sh"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"; [[ -n "${PID_HTTP:-}" ]] && kill "$PID_HTTP" 2>/dev/null; [[ -n "${PID_TLS:-}" ]] && kill "$PID_TLS" 2>/dev/null' EXIT
echecs=0; total=0
verifier() { total=$((total + 1)); if [[ "$1" == 0 ]]; then printf '  ok  %s\n' "$2"; else printf '  KO  %s\n' "$2"; echecs=$((echecs + 1)); fi; }
cle() { printf '%s' "$*" | tr -c 'A-Za-z0-9._-' '_'; }

# ------------------------------------------------------------------ 1. Fonctions de bas niveau
echo "Fonctions"
(
  source "$DOCTOR"
  r=0
  est_cloudflare 104.16.1.1 || r=1; est_cloudflare 172.71.255.1 || r=1; est_cloudflare 131.0.75.255 || r=1
  est_cloudflare 203.0.113.10 && r=1; est_cloudflare 104.32.0.1 && r=1; est_cloudflare 8.8.8.8 && r=1
  exit $r
); verifier $? "plages Cloudflare : 104.16.1.1, 172.71.255.1, 131.0.75.255 dedans ; 203.0.113.10, 104.32.0.1, 8.8.8.8 dehors"

(
  source "$DOCTOR"
  # Réponse réelle de cloudflare-dns.com (format JSON), lue sans jq ; dig absent : repli DoH
  dig() { return 127; }
  command() { [[ "$1 $2" == "-v dig" ]] && return 1; builtin command "$@"; }
  curl() {
    case "$*" in
      *type=TXT*) printf '%s' '{"Status":0,"Answer":[{"name":"send.mail.wisal.ma","type":5,"TTL":300,"data":"send.forge.rmta.net."},{"name":"send.forge.rmta.net","type":16,"TTL":300,"data":"\"v=spf1 include:amazonses.com ~all\""}]}' ;;
      *type=A*) printf '%s' '{"Status":0,"Answer":[{"name":"wisal.ma","type":1,"TTL":300,"data":"203.0.113.10"},{"name":"wisal.ma","type":1,"TTL":300,"data":"203.0.113.11"}]}' ;;
      *type=CAA*) printf '%s' '{"Status":0,"Answer":[{"name":"wisal.ma","type":257,"TTL":300,"data":"0 issue \"letsencrypt.org\""}]}' ;;
    esac
  }
  [[ "$(p_dns TXT send.mail.wisal.ma)" == "v=spf1 include:amazonses.com ~all" ]] || exit 1
  [[ "$(p_dns A wisal.ma | tr '\n' ' ')" == "203.0.113.10 203.0.113.11 " ]] || exit 2
  [[ "$(p_dns CAA wisal.ma | sed 's/[\\"]//g')" == "0 issue letsencrypt.org" ]] || exit 3
); verifier $? "DNS sur HTTPS (sans dig ni jq) : TXT derrière un CNAME, plusieurs A, CAA"

(
  source "$DOCTOR"
  r=0
  [[ "$(printf '1.2.3.4\nalias.example.\n' | filtre_dns A)" == 1.2.3.4 ]] || r=1
  [[ "$(printf '"v=DKIM1; k=rsa; " "p=MIG"\n' | filtre_dns TXT)" == "v=DKIM1; k=rsa; p=MIG" ]] || r=2
  [[ "$(printf '10 feedback-smtp.eu-west-1.amazonses.com.\n' | filtre_dns MX)" == "10 feedback-smtp.eu-west-1.amazonses.com" ]] || r=3
  exit $r
); verifier $? "lecture des réponses de dig (A, TXT en plusieurs morceaux, MX)"

# Serveur HTTP local réel : en-têtes et code lus par p_http
PORT_HTTP=$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1])')
cat >"$TMP/serveur.py" <<'PY'
import http.server, sys
class H(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def do_GET(self):
        if self.path == "/redir":
            self.send_response(308); self.send_header("Location", "https://wisal.ma/"); self.end_headers(); return
        self.send_response(200); self.send_header("Strict-Transport-Security", "max-age=63072000"); self.send_header("X-Robots-Tag", "noindex, nofollow")
        self.end_headers(); self.wfile.write(b'{"status":"ok"}')
    def do_POST(self):
        n = int(self.headers.get("Content-Length", 0)); self.rfile.read(n)
        self.send_response(401); self.end_headers()
http.server.HTTPServer(("127.0.0.1", int(sys.argv[1])), H).serve_forever()
PY
python3 "$TMP/serveur.py" "$PORT_HTTP" & PID_HTTP=$!
for _ in 1 2 3 4 5 6 7 8 9 10; do (exec 3<>"/dev/tcp/127.0.0.1/$PORT_HTTP") 2>/dev/null && break; sleep 0.3; done
(
  source "$DOCTOR"
  unset HTTPS_PROXY HTTP_PROXY https_proxy http_proxy
  rep=$(p_http GET "http://127.0.0.1:$PORT_HTTP/")
  [[ "$(http_code "$rep")" == 200 ]] || exit 1
  [[ "$(http_entete "$rep" strict-transport-security)" == "max-age=63072000" ]] || exit 2
  [[ "$(http_entete "$rep" x-robots-tag)" == "noindex, nofollow" ]] || exit 3
  [[ "$(http_corps "$rep")" == '{"status":"ok"}' ]] || exit 4
  rep=$(p_http GET "http://127.0.0.1:$PORT_HTTP/redir")
  [[ "$(http_code "$rep")" == 308 && "$(http_entete "$rep" location)" == "https://wisal.ma/" ]] || exit 5
  [[ "$(http_code "$(p_http POST "http://127.0.0.1:$PORT_HTTP/x" "" '{}')")" == 401 ]] || exit 6
  [[ "$(p_port 127.0.0.1 "$PORT_HTTP")" == ouvert ]] || exit 7
  kill "$PID_HTTP"; wait "$PID_HTTP" 2>/dev/null
  [[ "$(p_port 127.0.0.1 "$PORT_HTTP")" == ferme ]] || exit 8
); verifier $? "HTTP réel : code, en-têtes (minuscules), corps, redirection, POST ; port ouvert puis fermé"
PID_HTTP=""

# Certificats réels (openssl s_server) : autosigné (invalide) et expirant dans 3 jours
if command -v openssl >/dev/null; then
  openssl req -x509 -newkey rsa:2048 -nodes -keyout "$TMP/k.pem" -out "$TMP/c.pem" -days 3 -subj "/CN=localhost" >/dev/null 2>&1
  PORT_TLS=$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1])')
  openssl s_server -quiet -accept "$PORT_TLS" -cert "$TMP/c.pem" -key "$TMP/k.pem" -www >/dev/null 2>&1 & PID_TLS=$!
  for _ in 1 2 3 4 5 6 7 8 9 10; do (exec 3<>"/dev/tcp/127.0.0.1/$PORT_TLS") 2>/dev/null && break; sleep 0.3; done
  (
    source "$DOCTOR"
    unset HTTPS_PROXY HTTP_PROXY https_proxy http_proxy
    t=$(p_tls "localhost:$PORT_TLS")
    [[ "$t" == *verify=1* ]] || exit 1          # autosigné : invalide
    [[ "$t" == *expire=critique* ]] || exit 2   # expire dans 3 jours
    [[ "$t" == *emetteur=*localhost* ]] || exit 3
  ); verifier $? "certificat réel : autosigné détecté invalide, expiration à 3 jours détectée (< 7 jours)"
  kill "$PID_TLS" 2>/dev/null; PID_TLS=""
fi

# ------------------------------------------------------------------ 2. Installation simulée
IP=203.0.113.10; CF=104.16.1.1; MAINTENANT=1800000000
SECRETS=(JWTsecretValeur0123456789abcdef0123456789abcdef PEPPERvaleur0123456789abcdef0123456789abcdef
         INTERNEvaleur0123456789abcdef0123456789abcdef0 REVALvaleur0123456789abcdef0123456789abcdef01
         FGAvaleur0123456789abcdef0123456789abcdef0123 re_ResendCleSecrete0123456789 whsec_U2VjcmV0V2ViaG9va1Jlc2VuZDAxMjM0NTY3
         ResticMotDePasse0123456789abcdefghij AIzaSyCleServeurGoogle0123456789abcdefgh CmiStoreKeySecrete987
         PostgresMdp0123456789abcdef RedisMdp0123456789abcdef)

rep() { local f; f="$D/http/$(cle "$1")"; shift; printf '%s\n' "$@" >"$f"; }
fixtures() {  # fixtures DOSSIER production|recette
  D="$1"; local inst="$2" d=wisal.ma
  mkdir -p "$D"/{dns,http,tls,ports,sys,docker}
  local site api admin media noms_gris noms_orange
  if [[ $inst == recette ]]; then site=test.$d; api=api-test.$d; admin=admin-test.$d; media=media-test.$d
    noms_gris="$api $media"; noms_orange="$site $admin deploy.$d"
  else site=$d; api=api.$d; admin=admin.$d; media=media.$d
    noms_gris="$d www.$d $api $admin $media tiles.$d"; noms_orange="deploy.$d"; fi
  for n in $noms_gris; do echo "$IP" >"$D/dns/A_$n"; done
  for n in $noms_orange; do echo "$CF" >"$D/dns/A_$n"; done
  echo '0 issue "letsencrypt.org"' >"$D/dns/CAA_$d"
  echo 'v=DKIM1; k=rsa; p=MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQC' >"$D/dns/TXT_resend._domainkey.mail.$d"
  echo 'v=spf1 include:amazonses.com ~all' >"$D/dns/TXT_send.mail.$d"
  echo '10 feedback-smtp.eu-west-1.amazonses.com' >"$D/dns/MX_send.mail.$d"
  echo 'v=DMARC1; p=none;' >"$D/dns/TXT__dmarc.$d"
  for h in $noms_gris $noms_orange; do echo "verify=0 expire=ok emetteur=C_=_US,_O_=_Let's_Encrypt,_CN_=_R11" >"$D/tls/$h"; done
  echo ouvert >"$D/ports/${IP}_443"
  rep "POST https://$api/api/webhooks/resend" 401 "content-type: application/json" "" '{"error":"INVALID_SIGNATURE"}'
  local secu=("strict-transport-security: max-age=31536000; includeSubDomains" "x-content-type-options: nosniff" "referrer-policy: strict-origin-when-cross-origin" "x-frame-options: DENY")
  rep "GET https://$site/" 200 "${secu[@]}" "content-security-policy: default-src 'self'; frame-ancestors 'none'" "" "<html>"
  rep "GET http://$site/" 308 "location: https://$site/" ""
  rep "GET https://www.$d/immo" 301 "location: https://$d/immo" ""
  rep "GET https://$d/api/revalidate" 403 ""
  rep "GET https://$admin/connexion" 200 "x-robots-tag: noindex, nofollow" ""
  rep "GET https://$api/health" 200 "" '{"status":"ok","checks":{"database":"ok","redis":"ok"}}'
  rep "GET https://$api/health/live" 200 "${secu[@]}" "$([[ $inst == recette ]] && echo 'x-robots-tag: noindex, nofollow')" "" '{"status":"ok"}'
  rep "GET https://$media/" 404 "x-robots-tag: noindex, nofollow" ""
  rep "GET https://tiles.$d/current.pmtiles" 206 "content-range: bytes 0-6/1000" "" "PMTiles"
  for h in $noms_orange; do
    rep "GET https://$h/" 302 "location: https://wisal.cloudflareaccess.com/cdn-cgi/access/login/$h" ""
    rep "GET https://$h/ via $IP" 403 ""
    rep "GET http://$h/.well-known/acme-challenge/wisal-doctor" 404 ""
  done
  printf '%s\n' "$IP" >"$D/sys/ip_publique"; echo "$MAINTENANT" >"$D/sys/maintenant"; echo 28.4 >"$D/sys/docker"
  printf '0.0.0.0:22\n[::]:22\n0.0.0.0:80\n0.0.0.0:443\n127.0.0.1:5432\n127.0.0.53:53\n' >"$D/sys/ecoute"
  : >"$D/sys/port_panneau"; echo 42 >"$D/sys/disque"; echo 12 >"$D/sys/disque_externe"; echo monte >"$D/sys/nfs"
  echo 0 >"$D/sys/maj_securite"; echo enabled >"$D/sys/unattended"; echo non >"$D/sys/reboot"; echo active >"$D/sys/ufw"; echo active >"$D/sys/fail2ban"
  echo "wisal-$inst-k2x9" >"$D/docker/projet"
  for s in postgres redis openfga clamav api worker statique sauvegarde; do echo healthy >"$D/docker/etat_$s"; done
  local suf=""; [[ $inst == recette ]] && suf=-test
  echo 1/1 >"$D/docker/repliques_wisal-front$suf"; echo 1/1 >"$D/docker/repliques_wisal-admin$suf"
  {
    echo "NODE_ENV=production"; echo "JWT_SECRET=${SECRETS[0]}"; echo "TOKEN_PEPPER=${SECRETS[1]}"; echo "API_INTERNAL_TOKEN=${SECRETS[2]}"
    echo "REVALIDATE_TOKEN=${SECRETS[3]}"; echo "OPENFGA_API_TOKEN=${SECRETS[4]}"; echo "RESEND_API_KEY=${SECRETS[5]}"; echo "RESEND_WEBHOOK_SECRET=${SECRETS[6]}"
    echo "DATABASE_URL=postgres://wisal:${SECRETS[10]}@postgres:5432/wisal"; echo "REDIS_URL=redis://:${SECRETS[11]}@redis:6379"
    echo "CLAMAV_HOST=clamav"; echo "EMAIL_FROM=Wisal <noreply@mail.wisal.ma>"; echo "WEB_URL=https://$site"; echo "API_PUBLIC_URL=https://$api"; echo "MEDIA_PUBLIC_URL=https://$media"
    echo "GOOGLE_PLACES_API_KEY=${SECRETS[8]}"; echo "GOOGLE_MAPS_BROWSER_KEY=AIzaNavigateur"
    echo "CMI_CLIENT_ID=600000001"; echo "CMI_STORE_KEY=${SECRETS[9]}"; echo "CMI_TEST_MODE=true"; echo "CMI_GATEWAY_URL=https://testpayment.cmi.co.ma/fim/est3Dgate"; echo "CMI_CALLBACK_RESPONSE=POSTAUTH"
    if [[ $inst == recette ]]; then echo "EMAIL_REDIRECT_TO=recette@wisal.ma"; echo "DEMO_DATA_ALLOWED=true"; echo "GOOGLE_CLIENT_ID="
    else echo "EMAIL_REDIRECT_TO="; echo "GOOGLE_CLIENT_ID=123-abc.apps.googleusercontent.com"; fi
  } >"$D/docker/env_api"
  printf 'PGPASSWORD=%s\nBACKUP_RESTIC_PASSWORD=%s\nBACKUP_ALERT_EMAIL=marouane@wisal.ma\n' "${SECRETS[10]}" "${SECRETS[7]}" >"$D/docker/env_sauvegarde"
  printf 'API_INTERNAL_URL=http://wisal-api%s:4000\nAPI_INTERNAL_TOKEN=%s\nREVALIDATE_TOKEN=%s\n' "$suf" "${SECRETS[2]}" "${SECRETS[3]}" >"$D/docker/swarm_env_wisal-front$suf"
  echo "statut=204" >"$D/docker/exec_webhook_signe"
  echo PONG >"$D/docker/exec_redis_ping"; echo "/var/run/postgresql:5432 - accepting connections" >"$D/docker/exec_pg_isready"
  echo "status: SERVING" >"$D/docker/exec_openfga_probe"; echo CLAMD_OK >"$D/docker/exec_clamav_ping"
  echo "statut=200 " >"$D/docker/exec_google_places"; echo $((MAINTENANT - 5 * 3600)) >"$D/docker/exec_temoin"
  printf 'using temporary cache\ncheck snapshots, trees and blobs\nno errors were found\n' >"$D/docker/exec_restic_check"
  printf -- '- login_code : accepté, identifiant `abc`\n- notification : accepté, identifiant `def`\n' >"$D/docker/exec_email_test"
}

FUITES=0
lancer() {  # lancer DOSSIER ARGS… → $SORTIE, $CODE
  SORTIE=$(NO_COLOR=1 bash "$DOCTOR" --simulation "$1" "${@:2}" 2>&1 </dev/null); CODE=$?
  local s; for s in "${SECRETS[@]}"; do grep -qF "$s" <<<"$SORTIE" && { FUITES=1; echo "    FUITE : une valeur secrète apparaît dans la sortie"; }; done
  return 0
}

echo "Installation tout verte"
fixtures "$TMP/vert" production
lancer "$TMP/vert" --email-test marouane@exemple.ma
[[ $CODE == 0 ]] && grep -q 'WISAL PRÊT' <<<"$SORTIE" && grep -q ' 0 ✘ ' <<<"$SORTIE" && ! grep -q '^✘' <<<"$SORTIE"; verifier $? "production, serveur : WISAL PRÊT, aucun ✘ (code $CODE)"
[[ $CODE == 0 ]] || printf '%s\n' "$SORTIE" | grep -A1 '✘'
n_ok=$(grep -c '✔' <<<"$SORTIE"); [[ $n_ok -ge 60 ]]; verifier $? "production, serveur : au moins 60 contrôles ✔ (mesuré : $n_ok)"
grep -q 'E-mail de test : 2 e-mails acceptés' <<<"$SORTIE"; verifier $? "--email-test : envoi contrôlé"
lancer "$TMP/vert" --depuis-mon-poste https://wisal.ma
[[ $CODE == 0 ]] && grep -q 'WISAL PRÊT' <<<"$SORTIE" && grep -q 'vérifiés sur le serveur' <<<"$SORTIE" && ! grep -q 'Services (projet' <<<"$SORTIE"; verifier $? "production, depuis le poste : WISAL PRÊT sans les contrôles serveur"
grep -q 'Aucun port interne joignable depuis Internet' <<<"$SORTIE"; verifier $? "depuis le poste : ports testés sur l'IP du serveur (déduite du DNS)"
fixtures "$TMP/recette" recette
lancer "$TMP/recette" --recette
[[ $CODE == 0 ]] && grep -q 'WISAL PRÊT' <<<"$SORTIE" && grep -q 'test.wisal.ma (recette)' <<<"$SORTIE"; verifier $? "recette, serveur : WISAL PRÊT (code $CODE)"
[[ $CODE == 0 ]] || printf '%s\n' "$SORTIE" | grep -A1 '✘'
grep -q 'Cloudflare Access protège test.wisal.ma' <<<"$SORTIE" && grep -q 'Cloudflare Access protège admin-test.wisal.ma' <<<"$SORTIE" && grep -q 'Recette non indexée' <<<"$SORTIE"; verifier $? "recette : Access sur le site et l'admin, noindex"
lancer "$TMP/recette" --depuis-mon-poste https://test.wisal.ma
[[ $CODE == 0 ]] && grep -q 'test.wisal.ma (recette)' <<<"$SORTIE"; verifier $? "recette, depuis le poste (instance déduite de l'adresse) : WISAL PRÊT"
cp -R "$TMP/recette" "$TMP/rec2"; sed -i 's/^RESEND_WEBHOOK_SECRET=.*/RESEND_WEBHOOK_SECRET=/' "$TMP/rec2/docker/env_api"; echo statut=sans-secret >"$TMP/rec2/docker/exec_webhook_signe"
echo 503 >"$TMP/rec2/http/$(cle 'POST https://api-test.wisal.ma/api/webhooks/resend')"
lancer "$TMP/rec2" --recette
[[ $CODE == 0 ]] && grep -q 'Webhook Resend de la recette non configuré' <<<"$SORTIE"; verifier $? "recette sans webhook Resend : conseil ⚠, toujours prêt"
lancer "$TMP/vert" --seulement dns
[[ $CODE == 0 ]] && grep -q 'DNS (Cloudflare)' <<<"$SORTIE" && ! grep -q 'Certificats HTTPS' <<<"$SORTIE"; verifier $? "--seulement dns : un seul groupe"

mkdir -p "$TMP/nu/sys" "$TMP/nu/docker"; cp "$TMP/vert/sys/"* "$TMP/nu/sys/"
lancer "$TMP/nu" --seulement systeme,sauvegarde
[[ $CODE == 1 ]] && grep -q 'Storage Space monté' <<<"$SORTIE" && grep -q 'Aucun Compose Dokploy' <<<"$SORTIE" && grep -q 'Pare-feu ufw actif' <<<"$SORTIE"; verifier $? "serveur neuf (étape 5) : système et Storage Space vérifiés avant tout déploiement"
lancer "$TMP/nu" --seulement systeme
[[ $CODE == 0 ]] && ! grep -q 'Aucun Compose' <<<"$SORTIE"; verifier $? "--seulement systeme sans Dokploy : pas d'erreur de Compose"

echo "Avertissements non bloquants"
cp -R "$TMP/vert" "$TMP/av"; echo oui >"$TMP/av/sys/reboot"; echo 85 >"$TMP/av/sys/disque"; echo 3 >"$TMP/av/sys/maj_securite"
lancer "$TMP/av"
[[ $CODE == 0 ]] && grep -q 'WISAL PRÊT' <<<"$SORTIE" && [[ $(grep -c '⚠' <<<"$SORTIE") -ge 3 ]]; verifier $? "redémarrage, disque à 85 %, mises à jour en attente : ⚠ sans bloquer"

echo "Pannes (une à la fois)"
# cas NOM ATTENDU [--options] -- COMMANDES (exécutées dans la copie des fixtures)
cas() {
  local nom="$1" attendu="$2"; shift 2
  local opts=() base=vert
  while [[ $# -gt 0 && "$1" != -- ]]; do opts+=("$1"); shift; done; shift
  [[ " ${opts[*]-} " == *" --recette "* || " ${opts[*]-} " == *"test.wisal.ma"* ]] && base=recette
  local dir="$TMP/cas$total"; rm -rf "$dir"; cp -R "$TMP/$base" "$dir"
  ( cd "$dir" && eval "$*" )
  lancer "$dir" "${opts[@]+"${opts[@]}"}"
  local ligne; ligne=$(grep -F -- "$attendu" <<<"$SORTIE" | head -n 1)
  [[ $CODE == 1 && "$ligne" == *✘* ]] && grep -q 'Correction' <<<"$(grep -A1 -F -- "$attendu" <<<"$SORTIE")" && grep -q 'WISAL PAS ENCORE PRÊT' <<<"$SORTIE"
  verifier $? "$nom"
  rm -rf "$dir"
}
H() { printf '%s' "http/$(cle "$1")"; }
cas "DNS : A manquant" "aucun enregistrement A pour api.wisal.ma" -- rm dns/A_api.wisal.ma
cas "DNS : admin en nuage orange" "admin.wisal.ma passe par le proxy Cloudflare" -- "echo 104.16.1.2 > dns/A_admin.wisal.ma"
cas "DNS : mauvaise IP" "media.wisal.ma pointe vers 198.51.100.7" -- "echo 198.51.100.7 > dns/A_media.wisal.ma"
cas "DNS : panneau non proxifié" "deploy.wisal.ma n'est pas « Proxied »" -- "echo 203.0.113.10 > dns/A_deploy.wisal.ma"
cas "DNS : CAA absent" "aucun enregistrement CAA" -- rm dns/CAA_wisal.ma
cas "DNS : CAA sans Let's Encrypt" "n'autorise pas Let's Encrypt" -- "echo '0 issue \"digicert.com\"' > dns/CAA_wisal.ma"
cas "Mail : DKIM absent" "DKIM absent" -- rm dns/TXT_resend._domainkey.mail.wisal.ma
cas "Mail : SPF absent" "SPF absent" -- rm dns/TXT_send.mail.wisal.ma
cas "Mail : DMARC absent" "DMARC absent" -- rm dns/TXT__dmarc.wisal.ma
cas "Webhook : secret absent" "secret absent (RESEND_WEBHOOK_SECRET vide)" -- "echo 503 > $(H 'POST https://api.wisal.ma/api/webhooks/resend')"
cas "Webhook : injoignable" "Webhook Resend injoignable" -- "echo 404 > $(H 'POST https://api.wisal.ma/api/webhooks/resend')"
cas "Webhook : mauvais secret" "la signature calculée avec RESEND_WEBHOOK_SECRET est refusée" -- "echo statut=401 > docker/exec_webhook_signe"
cas "E-mail test refusé" "E-mail de test refusé" --email-test a@b.ma -- "printf -- '- login_code : REFUSÉ (validation_error : domaine non vérifié)\n' > docker/exec_email_test.echec; rm docker/exec_email_test"
cas "TLS : certificat invalide" "certificat invalide pour api.wisal.ma" -- "echo 'verify=1 expire=ok emetteur=inconnu' > tls/api.wisal.ma"
cas "TLS : expire sous 7 jours" "certificat de media.wisal.ma expire dans moins de 7 jours" -- "echo 'verify=0 expire=critique emetteur=Let_s_Encrypt' > tls/media.wisal.ma"
cas "TLS : 443 muet" "tiles.wisal.ma ne répond pas sur le port 443" -- rm tls/tiles.wisal.ma
cas "En-têtes : HSTS absent" "HSTS absent" -- "grep -v strict-transport $(H 'GET https://wisal.ma/') > x && mv x $(H 'GET https://wisal.ma/')"
cas "En-têtes : nosniff absent" "X-Content-Type-Options absent" -- "grep -v x-content-type $(H 'GET https://wisal.ma/') > x && mv x $(H 'GET https://wisal.ma/')"
cas "En-têtes : cadres non protégés" "Ni X-Frame-Options ni frame-ancestors" -- "grep -v -e x-frame -e content-security $(H 'GET https://wisal.ma/') > x && mv x $(H 'GET https://wisal.ma/')"
cas "En-têtes : CSP absente" "Content-Security-Policy absente du site" -- "grep -v content-security $(H 'GET https://wisal.ma/') > x && mv x $(H 'GET https://wisal.ma/')"
cas "Site public en noindex" "est marqué « noindex »" -- "sed -i '2i x-robots-tag: noindex' $(H 'GET https://wisal.ma/')"
cas "Site en panne" "https://wisal.ma/ répond 502" -- "echo 502 > $(H 'GET https://wisal.ma/')"
cas "HTTP sans redirection" "http://wisal.ma ne redirige pas" -- "echo 200 > $(H 'GET http://wisal.ma/')"
cas "www sans redirection" "www.wisal.ma ne redirige pas" -- "echo 200 > $(H 'GET https://www.wisal.ma/immo')"
cas "Revalidation ouverte" "api/revalidate répond 200 au lieu de 403" -- "echo 200 > $(H 'GET https://wisal.ma/api/revalidate')"
cas "Admin indexable" "n'envoie pas X-Robots-Tag: noindex" -- "echo 200 > $(H 'GET https://admin.wisal.ma/connexion')"
cas "Poste : port 3000 ouvert" "Ports ouverts depuis Internet : 3000" --depuis-mon-poste https://wisal.ma -- "echo ouvert > ports/203.0.113.10_3000"
cas "Poste : PostgreSQL ouvert" "Ports ouverts depuis Internet : 5432" --depuis-mon-poste https://wisal.ma -- "echo ouvert > ports/203.0.113.10_5432"
cas "Serveur : Redis en écoute publique" "Ports en écoute sur une adresse publique : 6379" -- "echo '0.0.0.0:6379' >> sys/ecoute"
cas "Serveur : port 3000 du panneau publié" "encore publié sur le port 3000" -- "echo '3000 ' > sys/port_panneau"
cas "Access absent sur le panneau" "Cloudflare Access n'est pas actif sur deploy.wisal.ma" -- "echo 200 > $(H 'GET https://deploy.wisal.ma/')"
cas "Access contournable par l'IP" "deploy.wisal.ma est joignable directement par l'IP" -- "echo 200 > $(H 'GET https://deploy.wisal.ma/ via 203.0.113.10')"
cas "ACME bloqué par Access" "renouvellement du certificat de deploy.wisal.ma sera bloqué" -- "printf '302\nlocation: https://wisal.cloudflareaccess.com/cdn-cgi/access/login\n\n' > $(H 'GET http://deploy.wisal.ma/.well-known/acme-challenge/wisal-doctor')"
cas "API dégradée" "API en mauvaise santé" -- "printf '503\n\n{\"status\":\"degraded\",\"checks\":{\"database\":\"ko\",\"redis\":\"ok\"}}\n' > $(H 'GET https://api.wisal.ma/health')"
cas "Worker arrêté" "Service worker : unhealthy" -- "echo unhealthy > docker/etat_worker"
cas "ClamAV absent" "Service clamav : absent" -- "rm docker/etat_clamav"
cas "Photon en échec" "Service photon : unhealthy" -- "echo unhealthy > docker/etat_photon"
cas "Redis muet" "Redis ne répond pas" -- "rm docker/exec_redis_ping"
cas "PostgreSQL refuse" "PostgreSQL n'accepte pas" -- "echo 'no response' > docker/exec_pg_isready"
cas "OpenFGA muet" "OpenFGA ne répond pas" -- "rm docker/exec_openfga_probe"
cas "ClamAV muet" "ClamAV ne répond pas" -- "rm docker/exec_clamav_ping"
cas "Site non créé dans Dokploy" "Application wisal-front introuvable" -- "rm docker/repliques_wisal-front"
cas "Admin à 0 réplique" "Application wisal-admin : 0/1" -- "echo 0/1 > docker/repliques_wisal-admin"
cas "Compose absent" "Aucun Compose Dokploy dont le site est https://wisal.ma" -- "rm docker/projet"
cas "Variable manquante" "Variables manquantes dans le Compose : JWT_SECRET" -- "sed -i '/^JWT_SECRET=/d' docker/env_api"
cas "Production : webhook sans secret dans l'environnement" "Variables manquantes dans le Compose : RESEND_WEBHOOK_SECRET" -- "sed -i 's/^RESEND_WEBHOOK_SECRET=.*/RESEND_WEBHOOK_SECRET=/' docker/env_api"
cas "Valeur d'exemple" "Valeurs d'exemple encore en place : RESEND_API_KEY" -- "sed -i 's/^RESEND_API_KEY=.*/RESEND_API_KEY=re_FACTICE_remplacer/' docker/env_api"
cas "Secret trop court" "Secrets trop courts (32 caractères au moins) : TOKEN_PEPPER" -- "sed -i 's/^TOKEN_PEPPER=.*/TOKEN_PEPPER=court123/' docker/env_api"
cas "Secret réutilisé" "Même valeur réutilisée pour : JWT_SECRET=TOKEN_PEPPER" -- "sed -i \"s/^TOKEN_PEPPER=.*/TOKEN_PEPPER=${SECRETS[0]}/\" docker/env_api"
cas "Mot de passe restic absent" "BACKUP_RESTIC_PASSWORD absent" -- "sed -i '/^BACKUP_RESTIC_PASSWORD=/d' docker/env_sauvegarde"
cas "Mot de passe restic factice" "BACKUP_RESTIC_PASSWORD factice ou trop court" -- "sed -i 's/^BACKUP_RESTIC_PASSWORD=.*/BACKUP_RESTIC_PASSWORD=FACTICE_remplacer_par_openssl_rand/' docker/env_sauvegarde"
cas "Jeton interne différent dans le site" "API_INTERNAL_TOKEN différent entre le Compose et wisal-front" -- "sed -i 's/^API_INTERNAL_TOKEN=.*/API_INTERNAL_TOKEN=autre0123456789abcdef0123456789abcdef/' docker/swarm_env_wisal-front"
cas "Jeton de revalidation absent du site" "REVALIDATE_TOKEN absent de l'application wisal-front" -- "sed -i '/^REVALIDATE_TOKEN=/d' docker/swarm_env_wisal-front"
cas "Production : e-mails redirigés" "EMAIL_REDIRECT_TO est renseigné en production" -- "sed -i 's/^EMAIL_REDIRECT_TO=.*/EMAIL_REDIRECT_TO=moi@wisal.ma/' docker/env_api"
cas "Production : données d'exemple autorisées" "DEMO_DATA_ALLOWED=true en production" -- "echo DEMO_DATA_ALLOWED=true >> docker/env_api"
cas "CMI à moitié" "CMI à moitié configuré" -- "sed -i 's/^CMI_STORE_KEY=.*/CMI_STORE_KEY=/' docker/env_api"
cas "CMI incohérent" "CMI incohérent" -- "sed -i 's/^CMI_TEST_MODE=.*/CMI_TEST_MODE=false/' docker/env_api"
cas "CMI réponse invalide" "CMI_CALLBACK_RESPONSE invalide" -- "sed -i 's/^CMI_CALLBACK_RESPONSE=.*/CMI_CALLBACK_RESPONSE=OK/' docker/env_api"
cas "Google : IP non autorisée" "Clé serveur Google refusée pour l'IP" -- "echo 'statut=403 PERMISSION_DENIED API_KEY_IP_ADDRESS_BLOCKED' > docker/exec_google_places"
cas "Google : API non activée" "API Places (New) non autorisée" -- "echo 'statut=403 PERMISSION_DENIED API_KEY_SERVICE_BLOCKED' > docker/exec_google_places"
cas "Storage Space non monté" "Storage Space non monté" -- "echo absent > sys/nfs"
cas "Storage Space sans témoin" "Storage Space monté mais sans fichier témoin" -- "echo sans-temoin > sys/nfs"
cas "Sauvegarde trop ancienne" "il y a 30 h (plus de 26 h)" -- "echo $((MAINTENANT - 30 * 3600)) > docker/exec_temoin"
cas "Jamais sauvegardé" "Aucune sauvegarde réussie" -- "rm docker/exec_temoin"
cas "restic : mauvais mot de passe" "mot de passe refusé par le dépôt" -- "echo 'Fatal: wrong password or no key found' > docker/exec_restic_check"
cas "restic : dépôt abîmé" "restic check : erreur" -- "echo 'error: pack 1a2b damaged' > docker/exec_restic_check"
cas "Disque plein" "Disque plein à 93 %" -- "echo 93 > sys/disque"
cas "Mises à jour auto coupées" "Mises à jour de sécurité automatiques désactivées" -- "echo disabled > sys/unattended"
cas "ufw coupé" "Pare-feu ufw inactif" -- "echo inactive > sys/ufw"
cas "fail2ban coupé" "fail2ban inactif" -- "echo inactive > sys/fail2ban"
cas "Recette : e-mails non redirigés" "Recette : EMAIL_REDIRECT_TO vide" --recette -- "sed -i 's/^EMAIL_REDIRECT_TO=.*/EMAIL_REDIRECT_TO=/' docker/env_api"
cas "Recette : adresse de redirection d'exemple" "EMAIL_REDIRECT_TO contient encore l'adresse d'exemple" --recette -- "sed -i 's/^EMAIL_REDIRECT_TO=.*/EMAIL_REDIRECT_TO=recette@exemple.ma/' docker/env_api"
cas "Recette : CMI en production" "La recette est en mode PRODUCTION CMI" --recette -- "sed -i 's/^CMI_TEST_MODE=.*/CMI_TEST_MODE=false/; s#^CMI_GATEWAY_URL=.*#CMI_GATEWAY_URL=https://attijari-payment.cmi.co.ma/fim/est3Dgate#' docker/env_api"
cas "Recette indexable" "Recette indexable : https://api-test.wisal.ma/health/live" --recette -- "grep -v x-robots $(H 'GET https://api-test.wisal.ma/health/live') > x && mv x $(H 'GET https://api-test.wisal.ma/health/live')"
cas "Recette sans Access" "Cloudflare Access n'est pas actif sur test.wisal.ma" --depuis-mon-poste https://test.wisal.ma -- "echo 200 > $(H 'GET https://test.wisal.ma/')"
cas "Recette : site en DNS only" "test.wisal.ma n'est pas « Proxied »" --recette -- "echo 203.0.113.10 > dns/A_test.wisal.ma"
cas "Recette : site absent de Dokploy" "Application wisal-front-test introuvable" --recette -- "rm docker/repliques_wisal-front-test"

echo "Garde-fous"
NO_COLOR=1 bash "$DOCTOR" --depuis-mon-poste 'pas une adresse' >/dev/null 2>&1; [[ $? == 2 ]]; verifier $? "adresse invalide refusée (code 2)"
NO_COLOR=1 bash "$DOCTOR" --email-test 'pas-une-adresse' >/dev/null 2>&1; [[ $? == 2 ]]; verifier $? "--email-test invalide refusé (code 2)"
NO_COLOR=1 bash "$DOCTOR" --inconnu >/dev/null 2>&1; [[ $? == 2 ]]; verifier $? "option inconnue refusée (code 2)"
[[ $FUITES == 0 ]]; verifier $? "aucune valeur secrète affichée dans les $total exécutions"

echo "$((total - echecs))/$total contrôles réussis"
if [[ $echecs -gt 0 ]]; then echo "$echecs échec(s)"; exit 1; fi
echo DOCTOR_TEST_OK
