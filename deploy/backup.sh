#!/usr/bin/env bash
# VOIE DE SECOURS SANS DOKPLOY (en production : service « sauvegarde » de deploy/dokploy/).
# Sauvegarde quotidienne Wisal : bases PostgreSQL (wisal + openfga) et fichiers (volume storage).
# À lancer depuis la racine du dépôt, par cron (voir docs/09-deploiement.md) :
#   30 3 * * * cd /opt/wisal/wisal-backend && ./deploy/backup.sh >> /var/log/wisal-backup.log 2>&1
# Copie hors du VPS : si RCLONE_REMOTE est défini dans .env (ex. « b2:wisal-backups »), les archives y sont envoyées.
set -euo pipefail
# Archives lisibles par le seul propriétaire (données personnelles)
umask 077

cd "$(dirname "$0")/.."
set -a
# shellcheck disable=SC1091
. ./.env
set +a

DIR="${BACKUP_DIR:-/var/backups/wisal}"
KEEP="${BACKUP_RETENTION_DAYS:-14}"
STAMP="$(date -u +%Y%m%d-%H%M%S)"
DC=(docker compose -f deploy/docker-compose.yml --env-file .env)

mkdir -p "$DIR"
chmod 700 "$DIR"

for db in wisal openfga; do
  # Format personnalisé compressé : restauration sélective possible avec pg_restore
  "${DC[@]}" exec -T postgres pg_dump -U wisal -d "$db" -Fc > "$DIR/$db-$STAMP.dump"
done

# Fichiers (photos publiques et documents privés), lus depuis le conteneur API
"${DC[@]}" exec -T api tar -C /app --exclude='*-sm.webp' --exclude='*.tmp-*' --exclude=storage/quarantaine -czf - storage > "$DIR/storage-$STAMP.tar.gz"  # vignettes régénérables, temporaires et quarantaine exclus (docs/rubriques/stockage.md)

# Vérification minimale : archives non vides et lisibles
for f in "$DIR/wisal-$STAMP.dump" "$DIR/openfga-$STAMP.dump" "$DIR/storage-$STAMP.tar.gz"; do
  [ -s "$f" ] || { echo "Sauvegarde vide : $f" >&2; exit 1; }
done
gzip -t "$DIR/storage-$STAMP.tar.gz"

# Chiffrement (audit sécurité 18/12) : avec BACKUP_AGE_RECIPIENTS (clé(s) publique(s) « age1… », séparées par des espaces),
# chaque archive est chiffrée avec age puis la version en clair est supprimée. La clé privée ne doit JAMAIS être sur le VPS
# (la garder hors ligne, chez Marouane et chez le client) : un vol du serveur ou du stockage distant ne révèle rien.
if [ -n "${BACKUP_AGE_RECIPIENTS:-}" ]; then
  command -v age >/dev/null || { echo "age introuvable : sudo apt-get install -y age" >&2; exit 1; }
  RECIPIENTS=()
  for r in $BACKUP_AGE_RECIPIENTS; do RECIPIENTS+=(-r "$r"); done
  for f in "$DIR/wisal-$STAMP.dump" "$DIR/openfga-$STAMP.dump" "$DIR/storage-$STAMP.tar.gz"; do
    age "${RECIPIENTS[@]}" -o "$f.age" "$f"
    [ -s "$f.age" ] || { echo "Chiffrement vide : $f" >&2; exit 1; }
    rm -f "$f"
  done
fi

if [ -n "${RCLONE_REMOTE:-}" ]; then
  # Jamais de copie en clair hors du VPS (données de santé indirectes, CV, pièces de financement)
  if [ -z "${BACKUP_AGE_RECIPIENTS:-}" ]; then
    echo "RCLONE_REMOTE défini sans BACKUP_AGE_RECIPIENTS : copie distante refusée (sauvegardes non chiffrées)." >&2
    exit 1
  fi
  rclone copy "$DIR" "$RCLONE_REMOTE" --include "*-$STAMP.*.age"
fi

# Rotation locale
find "$DIR" -type f \( -name '*.dump' -o -name '*.tar.gz' -o -name '*.age' \) -mtime +"$KEEP" -delete

echo "$(date -u +%FT%TZ) sauvegarde $STAMP terminée"
