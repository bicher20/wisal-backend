#!/bin/bash
# Sauvegarde de Wisal (service « sauvegarde » du compose Dokploy) — sauvegardes INCRÉMENTALES et DÉDUPLIQUÉES (restic).
#
# Chaque nuit :
#  1. vidage cohérent des bases PostgreSQL « wisal » et « openfga » (pg_dump, format personnalisé, sans compression :
#    restic compresse et déduplique mieux un flux non compressé), vérifié par pg_restore --list ;
#  2. UNE photographie (« snapshot ») restic contenant ces vidages et les fichiers (volume storage) SANS ce qui se
#    régénère ou ne sert plus : vignettes *-sm.webp, écritures interrompues *.tmp-*, dossier quarantaine/.
#    Seuls les morceaux nouveaux sont envoyés : une photo déjà sauvegardée n'est jamais recopiée ;
#  3. contrôle quotidien : la base sauvegardée est relue DEPUIS le dépôt (déchiffrement + lecture complète par pg_restore) ;
#  4. rotation GFS : BACKUP_KEEP_DAILY quotidiennes, BACKUP_KEEP_WEEKLY hebdomadaires, BACKUP_KEEP_MONTHLY mensuelles
#    (7 / 4 / 6 par défaut), puis récupération de la place (prune) ;
#  5. le jour BACKUP_CHECK_WEEKDAY (7 = dimanche) ou avec --verifier : restic check + relecture d'une part des données
#    (BACKUP_CHECK_SUBSET, 5 % par défaut) + restauration test d'un échantillon de fichiers comparés à l'original ;
#  6. fichier témoin .derniere-reussite (lu par l'automatisation « Contrôle des sauvegardes » et le healthcheck),
#    journal /sauvegardes/journal.log, alerte e-mail en cas d'échec.
#
# Destinations (dépôts restic, chiffrés AES-256 + authentifiés, mot de passe BACKUP_RESTIC_PASSWORD) :
#  - netcup Storage Space (NFS monté sur /externe, fichier témoin .wisal-externe) → /externe/wisal-restic ;
#  - S3 compatible si BACKUP_S3_BUCKET est renseigné → s3:<endpoint>/<bucket>/<préfixe>-restic ;
#  - aucune destination externe : dépôt de secours sur le serveur (/sauvegardes/depot-local), code 3 et alerte.
# Codes de sortie : 0 réussite complète ; 1 échec ; 3 sauvegarde locale seulement (AUCUNE destination externe).
# Lancement manuel (Dokploy → service « sauvegarde » → Terminal) : wisal-sauvegarde [--verifier]
set -Eeuo pipefail
umask 077

RACINE="${SAUVEGARDE_RACINE:-/sauvegardes}"
STOCKAGE="${SAUVEGARDE_STOCKAGE:-/donnees/storage}"
EXTERNE="${SAUVEGARDE_EXTERNE:-/externe}"
BASES="${SAUVEGARDE_BASES:-wisal openfga}"
GARDE_J="${BACKUP_KEEP_DAILY:-7}"
GARDE_S="${BACKUP_KEEP_WEEKLY:-4}"
GARDE_M="${BACKUP_KEEP_MONTHLY:-6}"
JOUR_CONTROLE="${BACKUP_CHECK_WEEKDAY:-7}"
PART_CONTROLE="${BACKUP_CHECK_SUBSET:-5%}"
ECHANTILLON="${BACKUP_SAMPLE_FILES:-20}"
PREFIXE="${BACKUP_S3_PREFIX:-wisal}"
STAMP="$(date -u +%Y%m%d-%H%M%S)"
TRAVAIL="$RACINE/bases"
VERROU="$RACINE/.verrou"
JOURNAL="$RACINE/journal.log"
HOTE=wisal
ETIQUETTE=nocturne
FORCER_CONTROLE=0
[ "${1:-}" = "--verifier" ] && FORCER_CONTROLE=1

mkdir -p "$RACINE"
log() { printf '%s sauvegarde %s\n' "$(date -u +%FT%TZ)" "$*" | tee -a "$JOURNAL"; }

alerte() {
  # Alerte e-mail facultative (Resend), sans jamais inclure de secret ni de donnée
  [ -n "${BACKUP_ALERT_EMAIL:-}" ] && [ -n "${RESEND_API_KEY:-}" ] || return 0
  local corps
  corps=$(printf '{"from":"%s","to":["%s"],"subject":"[Wisal] Sauvegarde %s : %s","text":"La sauvegarde %s du serveur Wisal a rencontré un problème : %s.\\nConsulter /sauvegardes/journal.log ou les journaux du service « sauvegarde » dans Dokploy."}' \
    "${EMAIL_FROM:-Wisal <noreply@mail.wisal.ma>}" "$BACKUP_ALERT_EMAIL" "$STAMP" "$1" "$STAMP" "$1")
  curl -sS -m 20 -o /dev/null -X POST https://api.resend.com/emails \
    -H "Authorization: Bearer $RESEND_API_KEY" -H 'Content-Type: application/json' -d "$corps" \
    || log "alerte e-mail non envoyée"
}

nettoyer() { rm -rf "$TRAVAIL" "$RACINE/.echantillon" 2>/dev/null || true; }

echec() {
  local ligne="$1"
  log "ÉCHEC (ligne $ligne)"
  nettoyer
  alerte "échec"
  rmdir "$VERROU" 2>/dev/null || true
  exit 1
}
trap 'echec $LINENO' ERR

entier() { [[ "$2" =~ ^[0-9]+$ ]] && [ "$2" -le "$3" ] || { log "$1 invalide : « $2 » (entier de 0 à $3)"; alerte "réglage invalide"; exit 1; }; }

# --- Contrôles préalables (rien n'est écrit tant qu'un réglage est faux)
if [ -z "${BACKUP_RESTIC_PASSWORD:-}" ]; then
  log "BACKUP_RESTIC_PASSWORD vide : sauvegarde refusée (jamais de dépôt sans chiffrement)"; alerte "mot de passe du dépôt absent"; exit 1
fi
if [ "${#BACKUP_RESTIC_PASSWORD}" -lt 24 ] || [[ "$BACKUP_RESTIC_PASSWORD" == *[Ff][Aa][Cc][Tt][Ii][Cc][Ee]* ]]; then
  log "BACKUP_RESTIC_PASSWORD trop court (24 caractères au moins) ou valeur d'exemple : sauvegarde refusée"; alerte "mot de passe du dépôt trop faible"; exit 1
fi
entier BACKUP_KEEP_DAILY "$GARDE_J" 365; entier BACKUP_KEEP_WEEKLY "$GARDE_S" 520; entier BACKUP_KEEP_MONTHLY "$GARDE_M" 240
[ $((GARDE_J + GARDE_S + GARDE_M)) -gt 0 ] || { log "rotation : au moins une sauvegarde doit être gardée"; exit 1; }
[[ "$JOUR_CONTROLE" =~ ^[1-7]$ ]] || { log "BACKUP_CHECK_WEEKDAY invalide : « $JOUR_CONTROLE » (1 = lundi … 7 = dimanche)"; exit 1; }
[[ "$PART_CONTROLE" =~ ^([0-9]{1,2}(\.[0-9]+)?%|100%|[0-9]+/[0-9]+)$ ]] || { log "BACKUP_CHECK_SUBSET invalide : « $PART_CONTROLE » (ex. 5% ou 1/10)"; exit 1; }
entier BACKUP_SAMPLE_FILES "$ECHANTILLON" 1000
# Le mot de passe passe à restic par l'environnement de ce processus seulement (jamais affiché, jamais sur disque)
export RESTIC_PASSWORD="$BACKUP_RESTIC_PASSWORD"
unset BACKUP_RESTIC_PASSWORD
export RESTIC_CACHE_DIR="$RACINE/.cache-restic" RESTIC_PROGRESS_FPS=0.016 GOMAXPROCS="${GOMAXPROCS:-2}"

if ! mkdir "$VERROU" 2>/dev/null; then
  log "une sauvegarde est déjà en cours ($VERROU) ; abandon"; exit 1
fi

# --- Destinations
DEPOTS=()
EXTERNES=0
if [ -f "$EXTERNE/.wisal-externe" ]; then DEPOTS+=("$EXTERNE/wisal-restic"); EXTERNES=$((EXTERNES + 1)); fi
if [ -n "${BACKUP_S3_BUCKET:-}" ]; then
  : "${BACKUP_S3_ENDPOINT:?BACKUP_S3_ENDPOINT manquant}" "${BACKUP_S3_ACCESS_KEY:?BACKUP_S3_ACCESS_KEY manquant}" "${BACKUP_S3_SECRET_KEY:?BACKUP_S3_SECRET_KEY manquant}"
  export AWS_ACCESS_KEY_ID="$BACKUP_S3_ACCESS_KEY" AWS_SECRET_ACCESS_KEY="$BACKUP_S3_SECRET_KEY" AWS_DEFAULT_REGION="${BACKUP_S3_REGION:-}"
  DEPOTS+=("s3:${BACKUP_S3_ENDPOINT%/}/$BACKUP_S3_BUCKET/$PREFIXE-restic"); EXTERNES=$((EXTERNES + 1))
fi
[ "$EXTERNES" -eq 0 ] && DEPOTS+=("$RACINE/depot-local")

# Ouvre le dépôt, ou le crée s'il n'existe pas encore (jamais si le mot de passe est faux : code 12 de restic)
ouvrir_depot() {
  local depot="$1" code=0
  restic -r "$depot" cat config > /dev/null 2>&1 || code=$?
  case "$code" in
    0) ;;
    10) log "création du dépôt $depot (format 2, compression)"; restic -r "$depot" init --repository-version 2 > /dev/null ;;
    12) log "mot de passe refusé par le dépôt $depot (BACKUP_RESTIC_PASSWORD différent de celui du dépôt)"; alerte "mot de passe refusé par le dépôt"; return 1 ;;
    *) log "dépôt $depot injoignable (code restic $code)"; return 1 ;;
  esac
  # Verrous laissés par une sauvegarde interrompue (seuls les verrous périmés sont retirés)
  restic -r "$depot" unlock > /dev/null 2>&1 || true
}

# --- 1. Bases de données : vidage cohérent (instantané transactionnel de pg_dump) et vérification
rm -rf "$TRAVAIL"; mkdir -p "$TRAVAIL"
for base in $BASES; do
  log "vidage de la base $base"
  pg_dump -d "$base" -Fc -Z0 -f "$TRAVAIL/$base.dump"
  [ -s "$TRAVAIL/$base.dump" ]
  pg_restore --list "$TRAVAIL/$base.dump" > /dev/null
done

# --- 2-4. Pour chaque destination : photographie incrémentale, relecture, rotation
EXCLUSIONS=(--exclude '*-sm.webp' --exclude '*.tmp-*' --exclude "$STOCKAGE/quarantaine")
CONTROLE=0
{ [ "$FORCER_CONTROLE" -eq 1 ] || [ "$(date -u +%u)" = "$JOUR_CONTROLE" ]; } && CONTROLE=1
for depot in "${DEPOTS[@]}"; do
  ouvrir_depot "$depot"
  log "sauvegarde incrémentale vers $depot"
  DEBUT=$(date -u +%s)
  restic -r "$depot" backup --host "$HOTE" --tag "$ETIQUETTE" --no-scan "${EXCLUSIONS[@]}" "$TRAVAIL" "$STOCKAGE" > "$RACINE/.restic.log" 2>&1 \
    || { tail -n 20 "$RACINE/.restic.log" | tee -a "$JOURNAL"; false; }
  grep -E '^(Files:|Dirs:|Added to the repository:|processed|snapshot [0-9a-f]+ saved)' "$RACINE/.restic.log" | sed 's/^/    /' | tee -a "$JOURNAL"
  # Relecture quotidienne : la base sauvegardée est déchiffrée depuis le dépôt et relue EN ENTIER (pg_restore vers
  # /dev/null : structure et données), ce qui vérifie aussi les morceaux du dépôt qui la composent
  for base in $BASES; do
    restic -r "$depot" dump --host "$HOTE" --tag "$ETIQUETTE" latest "$TRAVAIL/$base.dump" | pg_restore -f /dev/null
  done
  log "relecture des bases depuis le dépôt : OK"
  log "rotation : $GARDE_J quotidiennes, $GARDE_S hebdomadaires, $GARDE_M mensuelles"
  restic -r "$depot" forget --host "$HOTE" --tag "$ETIQUETTE" --group-by host,tags \
    --keep-daily "$GARDE_J" --keep-weekly "$GARDE_S" --keep-monthly "$GARDE_M" --prune > "$RACINE/.restic.log" 2>&1 \
    || { tail -n 20 "$RACINE/.restic.log" | tee -a "$JOURNAL"; false; }
  log "photographies conservées : $(restic -r "$depot" snapshots --host "$HOTE" --tag "$ETIQUETTE" --compact | grep -c '^[0-9a-f]\{8\} ')"

  # --- 5. Vérification d'intégrité hebdomadaire
  if [ "$CONTROLE" -eq 1 ]; then
    log "vérification d'intégrité (structure + relecture de $PART_CONTROLE des données)"
    restic -r "$depot" check --read-data-subset="$PART_CONTROLE" > "$RACINE/.restic.log" 2>&1 \
      || { tail -n 20 "$RACINE/.restic.log" | tee -a "$JOURNAL"; false; }
    # Restauration test : un échantillon de fichiers est extrait du dépôt et comparé au fichier d'origine
    # (un fichier modifié ou supprimé depuis la sauvegarde est ignoré, il n'est pas comparable)
    ECH="$RACINE/.echantillon"; rm -rf "$ECH"; mkdir -p "$ECH"
    restic -r "$depot" ls --host "$HOTE" --tag "$ETIQUETTE" --long --recursive latest "$STOCKAGE" 2>/dev/null \
      | awk '$1 ~ /^-/ {print $NF}' | shuf -n "$ECHANTILLON" > "$ECH/liste" || true
    COMPARES=0
    while IFS= read -r f; do
      [ -n "$f" ] && [ -f "$f" ] || continue
      restic -r "$depot" dump --host "$HOTE" --tag "$ETIQUETTE" latest "$f" > "$ECH/fichier"
      if cmp -s "$ECH/fichier" "$f"; then COMPARES=$((COMPARES + 1));
      elif [ "$(stat -c %Y "$f")" -lt "$DEBUT" ]; then
        log "restauration test : contenu différent pour $f"; false
      fi
    done < "$ECH/liste"
    rm -rf "$ECH"
    log "vérification d'intégrité : OK ($COMPARES fichier(s) restauré(s) à l'identique)"
    date -u +%s > "$RACINE/.derniere-verification"
  fi
done
rm -f "$RACINE/.restic.log"
nettoyer

# --- Ancien format (archives .age complètes d'avant le 20/12/2026) : expirent selon l'ancienne règle puis disparaissent
find "$RACINE" -mindepth 1 -maxdepth 1 -type d -name '20*' -mtime +"${BACKUP_RETENTION_DAYS:-14}" -exec rm -rf {} + 2>/dev/null || true
[ -d "$EXTERNE/wisal" ] && find "$EXTERNE/wisal" -mindepth 1 -maxdepth 1 -type d -name '20*' -mtime +"${BACKUP_REMOTE_RETENTION_DAYS:-60}" -exec rm -rf {} + 2>/dev/null || true

# Journal : les 5 000 dernières lignes
tail -n 5000 "$JOURNAL" > "$JOURNAL.tmp" && mv "$JOURNAL.tmp" "$JOURNAL"
rmdir "$VERROU"
trap - ERR
if [ "$EXTERNES" -eq 0 ]; then
  log "ATTENTION : aucune destination hors du serveur (ni netcup Storage Space ni BACKUP_S3_BUCKET) ; dépôt local seulement"
  alerte "aucune copie externe"
  exit 3
fi
date -u +%s > "$RACINE/.derniere-reussite"
log "terminée : $STAMP ($EXTERNES destination(s) externe(s))"
