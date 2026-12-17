#!/usr/bin/env bash
# Sauvegarde quotidienne Wisal : bases PostgreSQL (wisal + openfga) et fichiers (volume storage).
# À lancer depuis la racine du dépôt, par cron (voir docs/09-deploiement.md) :
#   30 3 * * * cd /opt/wisal/wisal-backend && ./deploy/backup.sh >> /var/log/wisal-backup.log 2>&1
# Copie hors du VPS : si RCLONE_REMOTE est défini dans .env (ex. « b2:wisal-backups »), les archives y sont envoyées.
set -euo pipefail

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
"${DC[@]}" exec -T api tar -C /app -czf - storage > "$DIR/storage-$STAMP.tar.gz"

# Vérification minimale : archives non vides et lisibles
for f in "$DIR/wisal-$STAMP.dump" "$DIR/openfga-$STAMP.dump" "$DIR/storage-$STAMP.tar.gz"; do
  [ -s "$f" ] || { echo "Sauvegarde vide : $f" >&2; exit 1; }
done
gzip -t "$DIR/storage-$STAMP.tar.gz"

if [ -n "${RCLONE_REMOTE:-}" ]; then
  rclone copy "$DIR" "$RCLONE_REMOTE" --include "*-$STAMP.*"
fi

# Rotation locale
find "$DIR" -type f \( -name '*.dump' -o -name '*.tar.gz' \) -mtime +"$KEEP" -delete

echo "$(date -u +%FT%TZ) sauvegarde $STAMP terminée"
