#!/bin/bash
# shellcheck disable=SC2015  # assertions « A && ok || ko » voulues : ko arrête le script
# Test de bout en bout de la sauvegarde ET de la restauration (deploy/dokploy/sauvegarde/), hors Docker :
# vraie base PostgreSQL locale, vrai age, rclone remplacé par un faux qui copie dans un dossier (simule S3).
# Prérequis : PostgreSQL 16 joignable (PGHOST, défaut /tmp ; utilisateur postgres), age, age-keygen, pg_dump 16.
# Usage : deploy/dokploy/tests/tester-sauvegarde.sh   → affiche SAUVEGARDE_TEST_OK si tout passe
set -euo pipefail
ICI="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SCRIPT="$ICI/../sauvegarde/sauvegarde.sh"
SANTE="$ICI/../sauvegarde/sante.sh"
PLANIF="$ICI/../sauvegarde/planificateur.sh"
export PGHOST="${PGHOST:-/tmp}" PGUSER="${PGUSER:-postgres}"
T="$(mktemp -d)"; trap 'rm -rf "$T"; dropdb --if-exists dokt_wisal >/dev/null 2>&1; dropdb --if-exists dokt_openfga >/dev/null 2>&1; dropdb --if-exists dokt_restaure >/dev/null 2>&1' EXIT
ok() { printf '  ok  %s\n' "$*"; }
ko() { printf '  KO  %s\n' "$*" >&2; exit 1; }

# --- Jeu de données
for b in dokt_wisal dokt_openfga dokt_restaure; do dropdb --if-exists "$b" >/dev/null 2>&1 || true; done
createdb dokt_wisal; createdb dokt_openfga
psql -q -d dokt_wisal -c "create table annonces(id int primary key, titre text); insert into annonces select g, 'annonce '||g from generate_series(1,500) g;"
psql -q -d dokt_openfga -c "create table tuple(o text, r text, u text); insert into tuple select 'doc:'||g,'viewer','user:'||g from generate_series(1,50) g;"
mkdir -p "$T/donnees/storage/public/immo" "$T/donnees/storage/private/finance" "$T/sauvegardes" "$T/externe" "$T/s3" "$T/bin"
head -c 200000 /dev/urandom > "$T/donnees/storage/public/immo/photo.webp"
# Stockage léger : vignette régénérable, écriture interrompue et quarantaine ne sont pas sauvegardées
head -c 20000 /dev/urandom > "$T/donnees/storage/public/immo/photo-sm.webp"
echo "partiel" > "$T/donnees/storage/public/immo/photo-lg.webp.tmp-12-1700000000000"
mkdir -p "$T/donnees/storage/quarantaine/2026-12-01/private/finance"
echo "orphelin" > "$T/donnees/storage/quarantaine/2026-12-01/private/finance/vieux.pdf"
echo "bilan confidentiel" > "$T/donnees/storage/private/finance/bilan.pdf"
chmod 640 "$T/donnees/storage/private/finance/bilan.pdf"
touch "$T/externe/.wisal-externe"
age-keygen -o "$T/cle.txt" 2>/dev/null
PUB="$(age-keygen -y "$T/cle.txt")"

# Faux rclone : copy/check/delete sur un dossier local (simule le bucket S3) ; refuse toute config fichier
cat > "$T/bin/rclone" <<EOF
#!/bin/bash
set -euo pipefail
echo "rclone \$*" >> "$T/rclone.log"
[ "\${RCLONE_CONFIG_EXTERNE_TYPE:-}" = s3 ] || { echo "config S3 absente" >&2; exit 1; }
chemin() { echo "$T/s3/\${1#externe:}"; }
case "\$1" in
  copy) mkdir -p "\$(chemin "\$3")"; cp -r "\$2"/. "\$(chemin "\$3")/" ;;
  check) diff -rq "\$2" "\$(chemin "\$3")" >/dev/null ;;
  delete) : ;;
  *) exit 1 ;;
esac
EOF
chmod +x "$T/bin/rclone"
COMMUN=(env PATH="$T/bin:$PATH" SAUVEGARDE_RACINE="$T/sauvegardes" SAUVEGARDE_STOCKAGE="$T/donnees/storage"
  SAUVEGARDE_EXTERNE="$T/externe" SAUVEGARDE_BASES="dokt_wisal dokt_openfga")

echo "1. Sauvegarde complète (S3 simulé + Storage Space simulé)"
"${COMMUN[@]}" BACKUP_AGE_RECIPIENTS="$PUB" BACKUP_S3_BUCKET=seau BACKUP_S3_ENDPOINT=https://s3.exemple.test \
  BACKUP_S3_ACCESS_KEY=FAUX BACKUP_S3_SECRET_KEY=FAUX "$SCRIPT" > "$T/sortie1.log" 2>&1 || { cat "$T/sortie1.log"; ko "sauvegarde en échec"; }
D="$(find "$T/sauvegardes" -mindepth 1 -maxdepth 1 -type d -name '20*' | head -1)"; S="$(basename "$D")"
[ "$(find "$D" -name '*.age' | wc -l)" -eq 3 ] && ok "3 archives chiffrées" || ko "archives manquantes"
[ -z "$(find "$T/sauvegardes" -type f \( -name '*.dump' -o -name '*.tar.gz' \))" ] && ok "aucune archive en clair" || ko "archive en clair restante"
grep -q 'bilan confidentiel' -r "$D" && ko "contenu lisible en clair" || ok "contenu illisible sans la clé"
(cd "$D" && sha256sum -c SHA256SUMS >/dev/null) && ok "empreintes SHA256SUMS valides"
diff -rq "$D" "$T/s3/seau/wisal/$S" >/dev/null && ok "copie S3 identique" || ko "copie S3"
diff -rq "$D" "$T/externe/wisal/$S" >/dev/null && ok "copie Storage Space identique" || ko "copie NFS"
[ -s "$T/sauvegardes/.derniere-reussite" ] && ok "témoin de réussite écrit"
[ "$(stat -c %a "$D")" = 700 ] && ok "dossier en 700"
grep -q -- '--config /dev/null' "$T/rclone.log" && ok "rclone sans fichier de configuration"

echo "2. Restauration (procédure de docs/09, clé privée hors serveur)"
createdb dokt_restaure
age -d -i "$T/cle.txt" "$D/dokt_wisal-$S.dump.age" | pg_restore -d dokt_restaure --no-owner
[ "$(psql -Atd dokt_restaure -c 'select count(*) from annonces')" = 500 ] && ok "base restaurée : 500 annonces" || ko "restauration base"
mkdir -p "$T/restaure"
age -d -i "$T/cle.txt" "$D/storage-$S.tar.gz.age" | tar -C "$T/restaure" -xzf -
diff -r -x '*-sm.webp' -x '*.tmp-*' -x quarantaine "$T/donnees/storage" "$T/restaure/storage" && ok "fichiers restaurés à l'identique" || ko "restauration fichiers"
[ ! -e "$T/restaure/storage/public/immo/photo-sm.webp" ] && [ ! -e "$T/restaure/storage/quarantaine" ] \
  && [ -z "$(find "$T/restaure" -name '*.tmp-*')" ] && ok "vignettes, temporaires et quarantaine exclus" || ko "fichiers régénérables sauvegardés"
age -d -i "$T/cle.txt" "$D/dokt_openfga-$S.dump.age" | pg_restore --list >/dev/null && ok "archive OpenFGA lisible"

echo "3. Refus et cas d'erreur"
set +e
"${COMMUN[@]}" BACKUP_AGE_RECIPIENTS= "$SCRIPT" >/dev/null 2>&1; [ $? -eq 1 ] && ok "refus sans clé publique" || ko "devait refuser sans clé"
"${COMMUN[@]}" BACKUP_AGE_RECIPIENTS="$(grep AGE-SECRET "$T/cle.txt")" "$SCRIPT" > "$T/sortie3.log" 2>&1; R=$?
[ $R -eq 1 ] && ! grep -q 'AGE-SECRET-KEY-1[A-Z0-9]\{20\}' "$T/sortie3.log" && ok "clé privée refusée sans être affichée" || ko "clé privée acceptée ou affichée"
rm -f "$T/externe/.wisal-externe" "$T/sauvegardes/.derniere-reussite"
"${COMMUN[@]}" BACKUP_AGE_RECIPIENTS="$PUB" "$SCRIPT" >/dev/null 2>&1; [ $? -eq 3 ] && ok "code 3 sans copie externe" || ko "devait signaler l'absence de copie externe"
[ ! -e "$T/sauvegardes/.derniere-reussite" ] && ok "pas de témoin de réussite sans copie externe"
"${COMMUN[@]}" BACKUP_AGE_RECIPIENTS="$PUB" SAUVEGARDE_BASES="dokt_inexistante" "$SCRIPT" >/dev/null 2>&1; [ $? -eq 1 ] && ok "échec si la base est introuvable" || ko "échec non détecté"
[ ! -d "$T/sauvegardes/.verrou" ] && ok "verrou libéré après échec" || ko "verrou resté"
BACKUP_TIME_UTC=25h "$PLANIF" >/dev/null 2>&1; [ $? -eq 2 ] && ok "heure de planification invalide refusée" || ko "heure invalide acceptée"
set -e

echo "4. Santé (healthcheck)"
mkdir -p "$T/sante"
sed -e "s#/sauvegardes/#$T/sante/#" -e "s#/tmp/.demarrage#$T/sante/.demarrage#" "$SANTE" > "$T/sante.sh"
date -u +%s > "$T/sante/.derniere-reussite"; bash "$T/sante.sh" && ok "sain après une réussite récente"
echo $(( $(date -u +%s) - 100000 )) > "$T/sante/.derniere-reussite"
if bash "$T/sante.sh" 2>/dev/null; then ko "aurait dû être malade (> 26 h)"; else ok "malade si dernière réussite > 26 h"; fi

echo SAUVEGARDE_TEST_OK
