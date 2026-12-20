#!/bin/bash
# Sauvegarde de Wisal (service « sauvegarde » du compose Dokploy) :
#   1. bases PostgreSQL « wisal » et « openfga » (pg_dump, format personnalisé) et fichiers (volume storage, sans les
#      vignettes régénérables, les fichiers temporaires ni la quarantaine) ;
#   2. vérification de chaque archive EN CLAIR (pg_restore --list, gzip -t) ;
#   3. chiffrement avec age vers BACKUP_AGE_RECIPIENTS (clé(s) publique(s)) puis suppression de la version en clair :
#      la clé privée n'est jamais sur le serveur, un vol du serveur ou du stockage externe ne révèle rien ;
#   4. empreintes SHA-256 (SHA256SUMS) ;
#   5. copie hors du serveur : S3 compatible (BACKUP_S3_*) et/ou netcup Storage Space (NFS monté sur /externe) ;
#   6. rotation : BACKUP_RETENTION_DAYS jours en local, BACKUP_REMOTE_RETENTION_DAYS jours à l'extérieur.
# Codes de sortie : 0 réussite complète ; 1 échec ; 3 sauvegarde locale faite mais AUCUNE copie externe configurée.
# Lancement manuel (Dokploy → service « sauvegarde » → Terminal) : wisal-sauvegarde
set -Eeuo pipefail
umask 077

RACINE="${SAUVEGARDE_RACINE:-/sauvegardes}"
STOCKAGE="${SAUVEGARDE_STOCKAGE:-/donnees/storage}"
EXTERNE="${SAUVEGARDE_EXTERNE:-/externe}"
GARDE_LOCALE="${BACKUP_RETENTION_DAYS:-14}"
GARDE_EXTERNE="${BACKUP_REMOTE_RETENTION_DAYS:-60}"
PREFIXE="${BACKUP_S3_PREFIX:-wisal}"
STAMP="$(date -u +%Y%m%d-%H%M%S)"
DOSSIER="$RACINE/$STAMP"
VERROU="$RACINE/.verrou"

log() { printf '%s sauvegarde %s\n' "$(date -u +%FT%TZ)" "$*"; }

alerte() {
  # Alerte e-mail facultative (Resend), sans jamais inclure de secret ni de donnée
  [ -n "${BACKUP_ALERT_EMAIL:-}" ] && [ -n "${RESEND_API_KEY:-}" ] || return 0
  local corps
  corps=$(printf '{"from":"%s","to":["%s"],"subject":"[Wisal] Sauvegarde %s : %s","text":"La sauvegarde %s du serveur Wisal a rencontré un problème : %s.\\nConsulter les journaux du service « sauvegarde » dans Dokploy."}' \
    "${EMAIL_FROM:-Wisal <noreply@mail.wisal.ma>}" "$BACKUP_ALERT_EMAIL" "$STAMP" "$1" "$STAMP" "$1")
  curl -sS -m 20 -o /dev/null -X POST https://api.resend.com/emails \
    -H "Authorization: Bearer $RESEND_API_KEY" -H 'Content-Type: application/json' -d "$corps" \
    || log "alerte e-mail non envoyée"
}

echec() {
  local ligne="$1"
  log "ÉCHEC (ligne $ligne)"
  rm -f "$DOSSIER"/*.dump "$DOSSIER"/*.tar.gz 2>/dev/null || true
  alerte "échec"
  rmdir "$VERROU" 2>/dev/null || true
  exit 1
}
trap 'echec $LINENO' ERR

# --- Contrôles préalables
if [ -z "${BACKUP_AGE_RECIPIENTS:-}" ]; then
  log "BACKUP_AGE_RECIPIENTS vide : sauvegarde refusée (jamais d'archive en clair)"; alerte "clé publique absente"; exit 1
fi
DESTINATAIRES=()
for r in $BACKUP_AGE_RECIPIENTS; do
  case "$r" in
    age1*) DESTINATAIRES+=(-r "$r") ;;
    *) log "BACKUP_AGE_RECIPIENTS : « ${r:0:12}… » n'est pas une clé publique age (age1…). Ne JAMAIS mettre la clé privée ici."; alerte "clé publique invalide"; exit 1 ;;
  esac
done
mkdir -p "$RACINE"
if ! mkdir "$VERROU" 2>/dev/null; then
  log "une sauvegarde est déjà en cours ($VERROU) ; abandon"; exit 1
fi
mkdir -p "$DOSSIER"

# --- 1-3. Bases de données : vidage, vérification, chiffrement
for base in ${SAUVEGARDE_BASES:-wisal openfga}; do
  log "vidage de la base $base"
  pg_dump -d "$base" -Fc -f "$DOSSIER/$base-$STAMP.dump"
  pg_restore --list "$DOSSIER/$base-$STAMP.dump" > /dev/null
  [ -s "$DOSSIER/$base-$STAMP.dump" ]
  age "${DESTINATAIRES[@]}" -o "$DOSSIER/$base-$STAMP.dump.age" "$DOSSIER/$base-$STAMP.dump"
  rm -f "$DOSSIER/$base-$STAMP.dump"
done

# --- Fichiers (photos publiques et documents privés)
# Stockage léger (docs/rubriques/stockage.md) : on ne sauvegarde pas ce qui se régénère ou ne sert plus —
# vignettes *-sm.webp (recréées depuis la grande taille par scripts/stockage-reprise.ts après restauration),
# écritures interrompues *.tmp-*, quarantaine (fichiers orphelins en attente d'effacement).
# Compression gzip rapide (-1) : photos WebP, vidéos, PDF optimisés et empreintes 3D Brotli sont déjà compressés.
log "archivage des fichiers"
tar -C "$(dirname "$STOCKAGE")" -I 'gzip -1' \
  --exclude='*-sm.webp' --exclude='*.tmp-*' --exclude="$(basename "$STOCKAGE")/quarantaine" \
  -cf "$DOSSIER/storage-$STAMP.tar.gz" "$(basename "$STOCKAGE")"
gzip -t "$DOSSIER/storage-$STAMP.tar.gz"
age "${DESTINATAIRES[@]}" -o "$DOSSIER/storage-$STAMP.tar.gz.age" "$DOSSIER/storage-$STAMP.tar.gz"
rm -f "$DOSSIER/storage-$STAMP.tar.gz"

# --- 4. Empreintes et contrôle : aucun fichier en clair ne doit rester
( cd "$DOSSIER" && sha256sum ./*.age > SHA256SUMS )
for f in "$DOSSIER"/*; do
  case "$f" in *.age|*/SHA256SUMS) ;; *) log "fichier inattendu en clair : $f"; false ;; esac
  [ -s "$f" ]
done
log "archives chiffrées : $(du -sh "$DOSSIER" | cut -f1) dans $DOSSIER"

# --- 5. Copies hors du serveur
COPIES=0
if [ -n "${BACKUP_S3_BUCKET:-}" ]; then
  : "${BACKUP_S3_ENDPOINT:?BACKUP_S3_ENDPOINT manquant}" "${BACKUP_S3_ACCESS_KEY:?BACKUP_S3_ACCESS_KEY manquant}" "${BACKUP_S3_SECRET_KEY:?BACKUP_S3_SECRET_KEY manquant}"
  # Destination rclone décrite entièrement par variables (aucun fichier de configuration, aucun secret sur disque)
  export RCLONE_CONFIG_EXTERNE_TYPE=s3
  export RCLONE_CONFIG_EXTERNE_PROVIDER=Other
  export RCLONE_CONFIG_EXTERNE_ENDPOINT="$BACKUP_S3_ENDPOINT"
  export RCLONE_CONFIG_EXTERNE_REGION="${BACKUP_S3_REGION:-}"
  export RCLONE_CONFIG_EXTERNE_ACCESS_KEY_ID="$BACKUP_S3_ACCESS_KEY"
  export RCLONE_CONFIG_EXTERNE_SECRET_ACCESS_KEY="$BACKUP_S3_SECRET_KEY"
  export RCLONE_CONFIG_EXTERNE_NO_CHECK_BUCKET=true
  CIBLE="externe:$BACKUP_S3_BUCKET/$PREFIXE"
  log "copie vers le stockage S3 ($BACKUP_S3_BUCKET/$PREFIXE/$STAMP)"
  rclone copy "$DOSSIER" "$CIBLE/$STAMP" --config /dev/null --retries 5 --low-level-retries 10 --stats 0
  rclone check "$DOSSIER" "$CIBLE/$STAMP" --config /dev/null --one-way --size-only
  rclone delete "$CIBLE" --config /dev/null --min-age "${GARDE_EXTERNE}d" --rmdirs
  COPIES=$((COPIES + 1))
fi
if [ -f "$EXTERNE/.wisal-externe" ]; then
  log "copie vers netcup Storage Space ($EXTERNE/wisal/$STAMP)"
  mkdir -p "$EXTERNE/wisal"
  cp -R "$DOSSIER" "$EXTERNE/wisal/$STAMP.part"
  ( cd "$EXTERNE/wisal/$STAMP.part" && sha256sum -c SHA256SUMS > /dev/null )
  mv "$EXTERNE/wisal/$STAMP.part" "$EXTERNE/wisal/$STAMP"
  find "$EXTERNE/wisal" -mindepth 1 -maxdepth 1 -type d -name '20*' -mtime +"$GARDE_EXTERNE" -exec rm -rf {} +
  COPIES=$((COPIES + 1))
fi

# --- 6. Rotation locale (dossiers horodatés seulement)
find "$RACINE" -mindepth 1 -maxdepth 1 -type d -name '20*' -mtime +"$GARDE_LOCALE" -exec rm -rf {} +

rmdir "$VERROU"
trap - ERR
if [ "$COPIES" -eq 0 ]; then
  log "ATTENTION : aucune copie hors du serveur (ni BACKUP_S3_BUCKET ni netcup Storage Space) ; sauvegarde locale seulement"
  alerte "aucune copie externe"
  exit 3
fi
date -u +%s > "$RACINE/.derniere-reussite"
log "terminée : $STAMP ($COPIES copie(s) externe(s))"
