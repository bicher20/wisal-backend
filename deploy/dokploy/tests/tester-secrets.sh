#!/usr/bin/env bash
# Tests de deploy/generer-secrets.sh : fichier complet en droits 600, secrets forts et tous différents, mêmes jetons
# dans les blocs Compose et site, aucun secret affiché, jamais d'écrasement, aucun appel réseau, repli sans openssl.
# Usage : bash deploy/dokploy/tests/tester-secrets.sh   → SECRETS_TEST_OK
# « [[ condition ]]; verifier $? … » : le code de la condition est voulu (SC2319) ; noms de fichiers générés maîtrisés (SC2012).
# shellcheck disable=SC2319,SC2012
set -uo pipefail
ICI="$(cd "$(dirname "$0")" && pwd)"
SCRIPT="$ICI/../../generer-secrets.sh"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
echecs=0; total=0
verifier() { total=$((total + 1)); if [[ "$1" == 0 ]]; then printf '  ok  %s\n' "$2"; else printf '  KO  %s\n' "$2"; echecs=$((echecs + 1)); fi; }

# Faux outils réseau : tout appel est consigné (le script ne doit en faire aucun)
mkdir -p "$TMP/espions"
for outil in curl wget nc ssh scp ncat socat; do
  printf '#!/bin/sh\necho "%s $*" >> "%s/appels-reseau"\nexit 1\n' "$outil" "$TMP" >"$TMP/espions/$outil"; chmod +x "$TMP/espions/$outil"
done

mkdir "$TMP/prod"
sortie=$(cd "$TMP/prod" && PATH="$TMP/espions:$PATH" bash "$SCRIPT" 2>&1); code=$?
f=$(ls "$TMP/prod"/wisal-secrets-*.env 2>/dev/null | head -n 1)
[[ $code == 0 && -f "$f" ]]; verifier $? "fichier créé : $(basename "${f:-aucun}")"
[[ "$(basename "$f")" =~ ^wisal-secrets-[0-9]{4}-[0-9]{2}-[0-9]{2}\.env$ ]]; verifier $? "nom wisal-secrets-<date>.env"
droits=$(stat -c %a "$f" 2>/dev/null || stat -f %Lp "$f"); [[ "$droits" == 600 ]]; verifier $? "droits 600 (mesuré : $droits)"
v() { awk -F= -v n="$2" '$1 == n { print substr($0, length(n) + 2) }' "$1"; }
ok_hex=0; valeurs=""
for n in POSTGRES_PASSWORD REDIS_PASSWORD OPENFGA_PRESHARED_KEY JWT_SECRET TOKEN_PEPPER API_INTERNAL_TOKEN REVALIDATE_TOKEN; do
  x=$(v "$f" "$n" | head -n 1); [[ "$x" =~ ^[0-9a-f]{64}$ ]] || { ok_hex=1; echo "    $n invalide"; }
  valeurs="$valeurs$x"$'\n'
done
verifier $ok_hex "7 secrets internes de 64 caractères hexadécimaux (256 bits)"
r=$(v "$f" BACKUP_RESTIC_PASSWORD); [[ "$r" =~ ^[A-Za-z0-9]{48}$ ]]; verifier $? "mot de passe restic : 48 lettres/chiffres (≥ 24 exigés par la sauvegarde)"
valeurs="$valeurs$r"
[[ $(printf '%s\n' "$valeurs" | grep -c .) == 8 && $(printf '%s\n' "$valeurs" | sort -u | grep -c .) == 8 ]]; verifier $? "8 valeurs toutes différentes"
[[ $(v "$f" API_INTERNAL_TOKEN | sort -u | wc -l | tr -d ' ') == 1 && $(v "$f" API_INTERNAL_TOKEN | wc -l | tr -d ' ') == 2 ]]; verifier $? "API_INTERNAL_TOKEN identique dans le bloc Compose et le bloc wisal-front"
[[ $(v "$f" REVALIDATE_TOKEN | sort -u | wc -l | tr -d ' ') == 1 && $(v "$f" REVALIDATE_TOKEN | wc -l | tr -d ' ') == 2 ]]; verifier $? "REVALIDATE_TOKEN identique dans les deux blocs"
fuite=0; while read -r x; do [[ -n "$x" ]] && grep -qF "$x" <<<"$sortie" && fuite=1; done <<<"$valeurs"
[[ $fuite == 0 ]]; verifier $? "aucun secret affiché à l'écran"
grep -q '2 copies HORS LIGNE' <<<"$sortie" && grep -q '2 copies HORS LIGNE' "$f"; verifier $? "rappel des 2 copies hors ligne (écran et fichier)"
for n in RESEND_API_KEY RESEND_WEBHOOK_SECRET GOOGLE_PLACES_API_KEY GOOGLE_MAPS_BROWSER_KEY CMI_CLIENT_ID CMI_STORE_KEY; do grep -q "^# $n " "$f" || { echo "    $n non documentée"; false; }; done; verifier $? "clés tierces listées avec l'endroit où les obtenir (commentaires, sans valeur)"
! grep -qE '^(RESEND_API_KEY|RESEND_WEBHOOK_SECRET|GOOGLE_[A-Z_]+|CMI_[A-Z_]+)=' "$f"; verifier $? "aucune clé tierce inventée dans le fichier"
[[ ! -s "$TMP/appels-reseau" ]]; verifier $? "aucun appel réseau (curl, wget, nc, ssh… espionnés)"
reseau=$(grep -nE '\b(curl|wget|nc|ssh|scp|mail|sendmail)\b' "$SCRIPT" | grep -v '^[0-9]*:#'); [[ -z "$reseau" ]]; verifier $? "le script ne contient aucune commande réseau"

# Le bloc 1 est accepté tel quel par docker compose (format .env) avec le compose de production
if command -v docker >/dev/null && docker compose version >/dev/null 2>&1; then
  cp "$ICI/../env.exemple" "$TMP/env"; sed -n '/^# BLOC 1/,/^# BLOC 2/p' "$f" | grep -E '^[A-Z_]+=' >>"$TMP/env"
  docker compose -f "$ICI/../docker-compose.yml" --env-file "$TMP/env" config --format json >"$TMP/rendu.json" 2>"$TMP/err"
  python3 -c "
import json,sys; c=json.load(open('$TMP/rendu.json'))
assert c['services']['api']['environment']['JWT_SECRET']=='$(v "$f" JWT_SECRET | head -n1)'
assert c['services']['sauvegarde']['environment']['BACKUP_RESTIC_PASSWORD']=='$r'
"; verifier $? "bloc 1 lu par docker compose (le dernier collé l'emporte sur les valeurs d'exemple)"
fi

avant=$(cksum <"$f")
(cd "$TMP/prod" && bash "$SCRIPT" >/dev/null 2>&1); code=$?
[[ $code == 1 && "$(cksum <"$f")" == "$avant" ]]; verifier $? "second lancement le même jour : refusé (code 1), fichier intact"

mkdir "$TMP/rec"
(cd "$TMP/rec" && bash "$SCRIPT" --recette >/dev/null 2>&1)
g=$(ls "$TMP/rec"/wisal-recette-secrets-*.env 2>/dev/null | head -n 1)
[[ -f "$g" ]] && grep -q 'Compose « wisal-recette »' "$g" && grep -q 'wisal-front-test' "$g" && grep -q '^# EMAIL_REDIRECT_TO' "$g"; verifier $? "--recette : fichier dédié, Compose wisal-recette, wisal-front-test, rappel EMAIL_REDIRECT_TO"
[[ "$(v "$g" JWT_SECRET | head -n1)" != "$(v "$f" JWT_SECRET | head -n1)" ]]; verifier $? "recette et production : secrets différents"

# Sans openssl : repli sur /dev/urandom (PATH réduit à un dossier sans openssl)
mkdir -p "$TMP/bin" "$TMP/sans"
for o in bash date tr head od awk sed chmod cat dirname basename; do p=$(command -v "$o") && ln -sf "$p" "$TMP/bin/$o"; done
(cd "$TMP/sans" && PATH="$TMP/bin" bash "$SCRIPT" >/dev/null 2>&1)
h=$(ls "$TMP/sans"/wisal-secrets-*.env 2>/dev/null | head -n 1)
[[ -f "$h" && "$(v "$h" JWT_SECRET | head -n1)" =~ ^[0-9a-f]{64}$ ]]; verifier $? "sans openssl : secrets produits par /dev/urandom"

bash "$SCRIPT" --dossier "$TMP/inexistant" >/dev/null 2>&1; [[ $? == 2 ]]; verifier $? "dossier inexistant refusé (code 2)"

echo "$((total - echecs))/$total contrôles réussis"
[[ $echecs == 0 ]] || { echo "$echecs échec(s)"; exit 1; }
echo SECRETS_TEST_OK
