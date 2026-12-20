#!/bin/bash
# shellcheck disable=SC2015  # assertions « A && ok || ko » voulues : ko arrête le script
# Test de bout en bout des sauvegardes incrémentales (deploy/dokploy/sauvegarde/, restic) et de la restauration, hors
# Docker : vraie base PostgreSQL locale, vrai restic (même version que l'image : RESTIC_BIN ou restic du PATH),
# netcup Storage Space simulé par un dossier.
# Couvre : sauvegarde, incrémental (la 2e sauvegarde ne stocke que la différence), restauration exacte sur base vierge,
# exclusions, mauvais mot de passe refusé, rotation GFS, vérification hebdomadaire (dont corruption détectée), refus de
# configuration, santé.
# Prérequis : PostgreSQL 16 joignable (PGHOST, défaut /tmp ; utilisateur postgres), pg_dump 16, restic ≥ 0.17.
# Usage : deploy/dokploy/tests/tester-sauvegarde.sh   → affiche SAUVEGARDE_TEST_OK si tout passe
set -euo pipefail
ICI="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SCRIPT="$ICI/../sauvegarde/sauvegarde.sh"
SANTE="$ICI/../sauvegarde/sante.sh"
PLANIF="$ICI/../sauvegarde/planificateur.sh"
export PGHOST="${PGHOST:-/tmp}" PGUSER="${PGUSER:-postgres}"
T="$(mktemp -d)"
trap 'rm -rf "$T"; for b in dokt_wisal dokt_openfga dokt_restaure; do dropdb --if-exists "$b" >/dev/null 2>&1; done' EXIT
ok() { printf '  ok  %s\n' "$*"; }
ko() { printf '  KO  %s\n' "$*" >&2; exit 1; }
mkdir -p "$T/bin"
if [ -n "${RESTIC_BIN:-}" ]; then ln -s "$RESTIC_BIN" "$T/bin/restic"; fi
export PATH="$T/bin:$PATH"
command -v restic >/dev/null || ko "restic introuvable (RESTIC_BIN ou PATH)"
echo "restic : $(restic version | cut -d' ' -f1-2)"

# --- Jeu de données : 2 bases, des photos (3 Mo), un document privé, et ce qui ne doit PAS être sauvegardé
for b in dokt_wisal dokt_openfga dokt_restaure; do dropdb --if-exists "$b" >/dev/null 2>&1 || true; done
createdb dokt_wisal; createdb dokt_openfga
psql -q -d dokt_wisal -c "create table annonces(id int primary key, titre text, cree timestamptz default now()); insert into annonces(id, titre) select g, 'annonce '||g from generate_series(1,5000) g;"
psql -q -d dokt_openfga -c "create table tuple(o text, r text, u text); insert into tuple select 'doc:'||g,'viewer','user:'||g from generate_series(1,50) g;"
S="$T/donnees/storage"
mkdir -p "$S/public/immo" "$S/private/finance" "$T/sauvegardes" "$T/externe"
for i in $(seq 1 15); do head -c 200000 /dev/urandom > "$S/public/immo/photo-$i-lg.webp"; done
head -c 20000 /dev/urandom > "$S/public/immo/photo-1-sm.webp"
echo "partiel" > "$S/public/immo/photo-2-lg.webp.tmp-12-1700000000000"
mkdir -p "$S/quarantaine/2026-12-01/private/finance"
echo "orphelin" > "$S/quarantaine/2026-12-01/private/finance/vieux.pdf"
echo "bilan confidentiel du cabinet" > "$S/private/finance/bilan.pdf"
chmod 640 "$S/private/finance/bilan.pdf"
touch "$T/externe/.wisal-externe"
MDP="$(head -c 32 /dev/urandom | base64 | tr -d '/+=' | head -c 40)"
# Contrôle hebdomadaire réglé sur un autre jour qu'aujourd'hui : il n'est lancé qu'à la demande (--verifier)
AUTRE_JOUR=$(( $(date -u +%u) % 7 + 1 ))
COMMUN=(env SAUVEGARDE_RACINE="$T/sauvegardes" SAUVEGARDE_STOCKAGE="$S" SAUVEGARDE_EXTERNE="$T/externe"
  SAUVEGARDE_BASES="dokt_wisal dokt_openfga" BACKUP_CHECK_WEEKDAY="$AUTRE_JOUR")
DEPOT="$T/externe/wisal-restic"
taille() { du -sb "$1" | cut -f1; }
r() { RESTIC_PASSWORD="$MDP" restic -r "$DEPOT" "$@"; }

echo "1. Première sauvegarde (netcup Storage Space simulé)"
"${COMMUN[@]}" BACKUP_RESTIC_PASSWORD="$MDP" "$SCRIPT" > "$T/sortie1.log" 2>&1 || { cat "$T/sortie1.log"; ko "sauvegarde en échec"; }
[ -f "$DEPOT/config" ] && ok "dépôt restic créé sur le stockage externe" || ko "dépôt absent"
[ "$(r snapshots --json | grep -o '"short_id"' | wc -l)" -eq 1 ] && ok "1 photographie" || ko "nombre de photographies"
grep -rq 'bilan confidentiel' "$DEPOT" && ko "contenu lisible en clair dans le dépôt" || ok "contenu illisible sans le mot de passe (chiffré)"
grep -q "$MDP" "$T/sortie1.log" "$T/sauvegardes/journal.log" && ko "mot de passe affiché" || ok "mot de passe jamais affiché"
[ -z "$(find "$T/sauvegardes" -name '*.dump')" ] && ok "aucun vidage en clair laissé sur le serveur" || ko "vidage en clair restant"
[ -s "$T/sauvegardes/.derniere-reussite" ] && ok "témoin de réussite écrit"
grep -q "relecture des bases depuis le dépôt : OK" "$T/sauvegardes/journal.log" && ok "journal clair (relecture quotidienne des bases)" || ko "journal"
[ -z "$(find "$DEPOT" -perm /077 -type f)" ] && ok "fichiers du dépôt en 600" || ko "droits du dépôt trop ouverts"
r ls latest > "$T/liste1"
grep -q 'photo-1-sm.webp\|\.tmp-\|quarantaine' "$T/liste1" && ko "fichiers régénérables sauvegardés" || ok "vignettes, temporaires et quarantaine exclus"
grep -q '/private/finance/bilan.pdf$' "$T/liste1" && grep -q '/bases/dokt_wisal.dump$' "$T/liste1" && ok "documents et vidages présents"
T1=$(taille "$DEPOT")

echo "2. Incrémental : 2e sauvegarde après modification"
head -c 150000 /dev/urandom > "$S/public/immo/photo-nouvelle-lg.webp"
psql -q -d dokt_wisal -c "update annonces set titre = titre || ' (modifiée)' where id <= 20; insert into annonces(id, titre) values (5001, 'nouvelle');"
"${COMMUN[@]}" BACKUP_RESTIC_PASSWORD="$MDP" "$SCRIPT" > "$T/sortie2.log" 2>&1 || { cat "$T/sortie2.log"; ko "2e sauvegarde"; }
T2=$(taille "$DEPOT"); AJOUT=$((T2 - T1))
echo "      dépôt : $T1 o puis $T2 o (+$AJOUT o ; données sources ≈ $(taille "$S") o)"
[ "$AJOUT" -lt $((150000 + 300000)) ] && ok "seule la différence est stockée (+$AJOUT o pour 150 ko de photo nouvelle)" || ko "2e sauvegarde trop grosse : $AJOUT o"
[ "$AJOUT" -gt 140000 ] && ok "la nouvelle photo est bien stockée" || ko "nouvelle photo absente"
grep -q 'Added to the repository' "$T/sauvegardes/journal.log" && ok "volume ajouté consigné au journal"

echo "3. Restauration sur base vierge (procédure de docs/09)"
createdb dokt_restaure
r dump latest "$T/sauvegardes/bases/dokt_wisal.dump" | pg_restore -d dokt_restaure --no-owner
diff <(psql -Atd dokt_wisal -c 'select * from annonces order by id') <(psql -Atd dokt_restaure -c 'select * from annonces order by id') >/dev/null \
  && ok "base restaurée à l'identique (5 001 annonces, modifications comprises)" || ko "restauration base"
mkdir -p "$T/restaure"
r restore latest --target "$T/restaure" --include "$S" >/dev/null
diff -r -x '*-sm.webp' -x '*.tmp-*' -x quarantaine "$S" "$T/restaure$S" && ok "fichiers restaurés à l'identique" || ko "restauration fichiers"
[ "$(stat -c %a "$T/restaure$S/private/finance/bilan.pdf")" = 640 ] && ok "droits des fichiers conservés"
r dump latest "$T/sauvegardes/bases/dokt_openfga.dump" | pg_restore -f /dev/null && ok "vidage OpenFGA lisible"
PREMIER=$(r snapshots --json | grep -o '"short_id":"[0-9a-f]*"' | head -1 | cut -d'"' -f4)
grep -q 'annonce 1	' < <(r dump "$PREMIER" "$T/sauvegardes/bases/dokt_wisal.dump" | pg_restore -f -) && ok "photographie précédente restaurable (état d'avant modification)"

echo "4. Mauvais mot de passe"
set +e
RESTIC_PASSWORD="mauvais-mot-de-passe-de-test-123456" restic -r "$DEPOT" snapshots >/dev/null 2>&1; [ $? -eq 12 ] && ok "lecture refusée avec un mauvais mot de passe" || ko "mauvais mot de passe accepté"
"${COMMUN[@]}" BACKUP_RESTIC_PASSWORD="mauvais-mot-de-passe-de-test-123456" "$SCRIPT" > "$T/sortie4.log" 2>&1; R=$?
[ $R -eq 1 ] && grep -q 'mot de passe refusé' "$T/sortie4.log" && ok "sauvegarde refusée (pas de nouveau dépôt écrasant l'ancien)" || ko "mauvais mot de passe : code $R"
[ "$(r snapshots --json | grep -o '"short_id"' | wc -l)" -eq 2 ] && ok "dépôt intact"
set -e

echo "5. Rotation GFS"
# 70 jours d'historique simulé (une photographie par jour, la plus récente hier)
for j in $(seq 70 -1 1); do
  r backup --host wisal --tag nocturne --time "$(date -u -d "-$j day" '+%Y-%m-%d 03:30:00')" "$S/private" >/dev/null
done
"${COMMUN[@]}" BACKUP_RESTIC_PASSWORD="$MDP" "$SCRIPT" > "$T/sortie5.log" 2>&1 || { cat "$T/sortie5.log"; ko "sauvegarde avec rotation"; }
DATES=$(r snapshots --json | grep -o '"time":"[0-9-]*' | cut -d'"' -f4 | sort -u)
N=$(echo "$DATES" | wc -l)
[ "$N" -le 17 ] && [ "$N" -ge 11 ] && ok "rotation 7/4/6 : $N photographies gardées sur 72" || ko "rotation : $N"
[ "$(echo "$DATES" | tail -7 | head -1)" = "$(date -u -d '-6 day' +%F)" ] && ok "7 quotidiennes consécutives" || ko "quotidiennes"
[ "$(echo "$DATES" | head -1)" \< "$(date -u -d '-45 day' +%F)" ] && ok "mensuelles conservées (plus ancienne : $(echo "$DATES" | head -1))" || ko "mensuelles"
"${COMMUN[@]}" BACKUP_RESTIC_PASSWORD="$MDP" BACKUP_KEEP_DAILY=2 BACKUP_KEEP_WEEKLY=0 BACKUP_KEEP_MONTHLY=0 "$SCRIPT" > "$T/sortie5b.log" 2>&1 || ko "rotation réglée"
[ "$(r snapshots --json | grep -o '"short_id"' | wc -l)" -eq 2 ] && ok "rotation réglable par variables (2/0/0 → 2)" || ko "rotation réglable"
r check >/dev/null 2>&1 && ok "dépôt cohérent après prune"

echo "6. Vérification hebdomadaire"
grep -q "vérification d'intégrité" "$T/sortie5.log" && ko "contrôle lancé un autre jour que BACKUP_CHECK_WEEKDAY" || ok "pas de contrôle complet les autres jours"
"${COMMUN[@]}" BACKUP_RESTIC_PASSWORD="$MDP" BACKUP_CHECK_SUBSET=100% "$SCRIPT" --verifier > "$T/sortie6.log" 2>&1 || { cat "$T/sortie6.log"; ko "vérification"; }
grep -q "vérification d'intégrité : OK ([1-9][0-9]* fichier(s) restauré(s) à l'identique)" "$T/sortie6.log" && ok "check + restauration test d'un échantillon" || ko "échantillon"
[ -s "$T/sauvegardes/.derniere-verification" ] && ok "témoin de vérification écrit"
# Corruption d'un fichier de données du dépôt : la vérification doit échouer
PACK=$(find "$DEPOT/data" -type f -size +100k | head -1)
printf 'X' | dd of="$PACK" bs=1 seek=5000 conv=notrunc status=none
rm -f "$T/sauvegardes/.derniere-reussite"
set +e
"${COMMUN[@]}" BACKUP_RESTIC_PASSWORD="$MDP" BACKUP_CHECK_SUBSET=100% "$SCRIPT" --verifier > "$T/sortie6b.log" 2>&1; R=$?
set -e
[ $R -eq 1 ] && ok "corruption du dépôt détectée (code 1)" || ko "corruption non détectée (code $R)"
[ ! -e "$T/sauvegardes/.derniere-reussite" ] && ok "pas de témoin de réussite si la vérification échoue"
rm -rf "$DEPOT"

echo "7. Refus et cas d'erreur"
set +e
"${COMMUN[@]}" BACKUP_RESTIC_PASSWORD= "$SCRIPT" >/dev/null 2>&1; [ $? -eq 1 ] && ok "refus sans mot de passe" || ko "devait refuser sans mot de passe"
"${COMMUN[@]}" BACKUP_RESTIC_PASSWORD=court "$SCRIPT" >/dev/null 2>&1; [ $? -eq 1 ] && ok "refus d'un mot de passe court" || ko "mot de passe court accepté"
"${COMMUN[@]}" BACKUP_RESTIC_PASSWORD=FACTICE_mot_de_passe_de_depot_restic "$SCRIPT" >/dev/null 2>&1; [ $? -eq 1 ] && ok "refus de la valeur d'exemple" || ko "valeur d'exemple acceptée"
"${COMMUN[@]}" BACKUP_RESTIC_PASSWORD="$MDP" BACKUP_KEEP_DAILY=sept "$SCRIPT" >/dev/null 2>&1; [ $? -eq 1 ] && ok "rotation invalide refusée" || ko "rotation invalide acceptée"
[ ! -d "$DEPOT" ] && ok "rien d'écrit après un refus"
rm -f "$T/externe/.wisal-externe" "$T/sauvegardes/.derniere-reussite"
"${COMMUN[@]}" BACKUP_RESTIC_PASSWORD="$MDP" "$SCRIPT" >/dev/null 2>&1; [ $? -eq 3 ] && ok "code 3 sans destination externe" || ko "devait signaler l'absence de copie externe"
[ -f "$T/sauvegardes/depot-local/config" ] && [ ! -e "$T/sauvegardes/.derniere-reussite" ] && ok "dépôt de secours local, pas de témoin de réussite"
"${COMMUN[@]}" BACKUP_RESTIC_PASSWORD="$MDP" SAUVEGARDE_BASES="dokt_inexistante" "$SCRIPT" >/dev/null 2>&1; [ $? -eq 1 ] && ok "échec si la base est introuvable" || ko "échec non détecté"
[ ! -d "$T/sauvegardes/.verrou" ] && [ ! -d "$T/sauvegardes/bases" ] && ok "verrou libéré et vidages effacés après échec" || ko "verrou ou vidage resté"
BACKUP_TIME_UTC=25h "$PLANIF" >/dev/null 2>&1; [ $? -eq 2 ] && ok "heure de planification invalide refusée" || ko "heure invalide acceptée"
set -e

echo "8. Santé (healthcheck)"
mkdir -p "$T/sante"
sed -e "s#/sauvegardes/#$T/sante/#" -e "s#/tmp/.demarrage#$T/sante/.demarrage#" "$SANTE" > "$T/sante.sh"
date -u +%s > "$T/sante/.derniere-reussite"; bash "$T/sante.sh" && ok "sain après une réussite récente"
echo $(( $(date -u +%s) - 100000 )) > "$T/sante/.derniere-reussite"
if bash "$T/sante.sh" 2>/dev/null; then ko "aurait dû être malade (> 26 h)"; else ok "malade si dernière réussite > 26 h"; fi

echo SAUVEGARDE_TEST_OK
