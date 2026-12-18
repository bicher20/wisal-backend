#!/usr/bin/env bash
# Phases 2 et 3 — Construit l'archive PMTiles du Maroc et la publie dans /srv/wisal/maps (hors du dépôt Git).
#
# - Outil officiel go-pmtiles précompilé (version figée, empreinte vérifiée) : pas besoin de Go.
# - Extraction depuis le build quotidien Protomaps par requêtes Range : seule l'emprise du Maroc est téléchargée,
#   jamais la planète entière.
# - Fichier versionné morocco-AAAAMMJJ.pmtiles + provenance JSON, vérification `pmtiles verify`,
#   bascule atomique (lien symbolique + style.json), conservation des N versions précédentes pour retour arrière.
# - S'exécute avec un compte dédié non root (ex. « wisal ») ; refuse root sauf --allow-root.
#
# Usage :
#   ./build-morocco.sh [--date AAAAMMJJ] [--root /srv/wisal/maps] [--base https://tiles.wisal.ma] [--keep 3] [--demo] [--dry-run]
#   --demo installe la page de validation des 4 villes sous <base>/demo/ (non indexée ; à retirer après validation).
# Codes de sortie : 0 succès ; 1 erreur ; 2 paramètre invalide. Journal : <root>/logs/build-AAAAMMJJ-HHMMSS.log
set -euo pipefail
umask 022

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=SCRIPTDIR/versions.env
source "$SCRIPT_DIR/versions.env"

ROOT="/srv/wisal/maps"
BASE="${TILES_BASE:-https://tiles.${WISAL_DOMAIN:-wisal.ma}}"
DATE=""
KEEP=3
DRY_RUN=0
ALLOW_ROOT=0
DEMO=0

usage() { sed -n '2,15p' "$0"; exit 2; }
while [[ $# -gt 0 ]]; do
  case "$1" in
    --date) DATE="${2:-}"; shift 2 ;;
    --root) ROOT="${2:-}"; shift 2 ;;
    --base) BASE="${2:-}"; shift 2 ;;
    --keep) KEEP="${2:-}"; shift 2 ;;
    --dry-run) DRY_RUN=1; shift ;;
    --demo) DEMO=1; shift ;;
    --allow-root) ALLOW_ROOT=1; shift ;;
    -h|--help) usage ;;
    *) echo "Paramètre inconnu : $1" >&2; usage ;;
  esac
done

[[ -z "$DATE" || "$DATE" =~ ^[0-9]{8}$ ]] || { echo "--date attend AAAAMMJJ" >&2; exit 2; }
[[ "$KEEP" =~ ^[1-9][0-9]*$ ]] || { echo "--keep attend un entier ≥ 1" >&2; exit 2; }
[[ "$BASE" =~ ^https?://[A-Za-z0-9.:-]+$ ]] || { echo "--base invalide (ex. https://tiles.wisal.ma, sans / final)" >&2; exit 2; }
if [[ $(id -u) -eq 0 && $ALLOW_ROOT -eq 0 ]]; then
  echo "Refus d'exécuter en root : utilisez le compte dédié (ex. sudo -u wisal $0 …) ou --allow-root en connaissance de cause." >&2
  exit 1
fi

log() { printf '%s %s\n' "$(date -u +%FT%TZ)" "$*"; }
run() { if [[ $DRY_RUN -eq 1 ]]; then log "[simulation] $*"; else "$@"; fi; }

BIN="$ROOT/bin"; PUBLIC="$ROOT/public"; PROV="$ROOT/public/provenance"; LOGS="$ROOT/logs"; TMP="$ROOT/tmp"

if [[ $DRY_RUN -eq 0 ]]; then
  mkdir -p "$BIN" "$PUBLIC" "$PROV" "$LOGS" "$TMP"
  exec > >(tee -a "$LOGS/build-$(date -u +%Y%m%d-%H%M%S).log") 2>&1
fi
log "Construction de la carte du Maroc — racine $ROOT, base publique $BASE, simulation=$DRY_RUN"

# Un seul build à la fois
if [[ $DRY_RUN -eq 0 ]]; then
  exec 9>"$ROOT/.build.lock"
  flock -n 9 || { log "Un autre build est en cours : abandon."; exit 1; }
fi

# --- 1. Outil pmtiles ----------------------------------------------------------------------------
case "$(uname -m)" in
  x86_64|amd64) ARCH=x86_64; WANT_SHA="$PMTILES_SHA256_X86_64" ;;
  aarch64|arm64) ARCH=arm64; WANT_SHA="$PMTILES_SHA256_ARM64" ;;
  *) log "Architecture non prise en charge : $(uname -m)"; exit 1 ;;
esac
PMTILES="$BIN/pmtiles-$PMTILES_VERSION"
if [[ -x "$PMTILES" ]]; then
  log "pmtiles $PMTILES_VERSION déjà installé"
else
  ARCHIVE="go-pmtiles_${PMTILES_VERSION}_Linux_${ARCH}.tar.gz"
  URL="https://github.com/protomaps/go-pmtiles/releases/download/v${PMTILES_VERSION}/${ARCHIVE}"
  log "Téléchargement de $URL"
  run curl -fsSL --retry 3 -o "$TMP/$ARCHIVE" "$URL"
  if [[ $DRY_RUN -eq 0 ]]; then
    GOT_SHA="$(sha256sum "$TMP/$ARCHIVE" | cut -d' ' -f1)"
    [[ "$GOT_SHA" == "$WANT_SHA" ]] || { log "Empreinte de l'outil pmtiles incorrecte ($GOT_SHA) : abandon."; rm -f "$TMP/$ARCHIVE"; exit 1; }
    tar -xzf "$TMP/$ARCHIVE" -C "$TMP" pmtiles
    install -m 0755 "$TMP/pmtiles" "$PMTILES"
    rm -f "$TMP/$ARCHIVE" "$TMP/pmtiles"
  fi
  if [[ $DRY_RUN -eq 1 ]]; then log "[simulation] vérification d'empreinte puis installation de pmtiles $PMTILES_VERSION"; else log "pmtiles $PMTILES_VERSION installé (empreinte vérifiée)"; fi
fi

# --- 2. Build Protomaps à utiliser -----------------------------------------------------------------
if [[ -z "$DATE" ]]; then
  for back in 1 2 3 4 5; do
    d="$(date -u -d "-$back day" +%Y%m%d)"
    if curl -fsI --max-time 20 "$PROTOMAPS_BUILDS_URL/$d.pmtiles" >/dev/null 2>&1; then DATE="$d"; break; fi
  done
  [[ -n "$DATE" ]] || { log "Aucun build Protomaps disponible sur les 5 derniers jours (accès réseau ?)."; exit 1; }
fi
SRC="$PROTOMAPS_BUILDS_URL/$DATE.pmtiles"
NAME="morocco-$DATE.pmtiles"
OUT="$PUBLIC/$NAME"
log "Source : $SRC → $NAME (emprise $MOROCCO_BBOX, zoom max $MAXZOOM)"

if [[ -f "$OUT" ]]; then
  log "$NAME existe déjà : pas de nouvelle extraction (rebascule seulement)."
else
  PART="$TMP/$NAME.part"
  run rm -f "$PART"
  run "$PMTILES" extract "$SRC" "$PART" --bbox="$MOROCCO_BBOX" --maxzoom="$MAXZOOM" --download-threads=4
  run "$PMTILES" verify "$PART"
  if [[ $DRY_RUN -eq 0 ]]; then
    "$PMTILES" show "$PART" | tee "$TMP/$NAME.show.txt"
    mv -f "$PART" "$OUT"   # même système de fichiers : renommage atomique
  fi
fi

# --- 3. Provenance -------------------------------------------------------------------------------
if [[ $DRY_RUN -eq 0 ]]; then
  SHA="$(sha256sum "$OUT" | cut -d' ' -f1)"
  SIZE="$(stat -c %s "$OUT")"
  SHOW="$("$PMTILES" show "$OUT" 2>/dev/null || true)"
  MINZ="$(printf '%s\n' "$SHOW" | awk -F': *' 'tolower($1) ~ /min zoom/ {print $2; exit}')"
  MAXZ="$(printf '%s\n' "$SHOW" | awk -F': *' 'tolower($1) ~ /max zoom/ {print $2; exit}')"
  cat > "$PROV/$NAME.json" <<JSON
{
  "fichier": "$NAME",
  "source": "$SRC",
  "date_build_source": "$DATE",
  "genere_le": "$(date -u +%FT%TZ)",
  "outil": "go-pmtiles $PMTILES_VERSION",
  "emprise": "$MOROCCO_BBOX",
  "zoom_min": "${MINZ:-?}",
  "zoom_max": "${MAXZ:-$MAXZOOM}",
  "octets": $SIZE,
  "sha256": "$SHA",
  "licence": "Données © les contributeurs d'OpenStreetMap (ODbL) ; tuiles Protomaps"
}
JSON
  log "Provenance écrite ($SIZE octets, sha256 $SHA)"
fi

# --- 4. Polices, icônes et bibliothèques (servies par le même domaine : aucun tiers au chargement) --
ASSETS="$PUBLIC/assets"
if [[ ! -f "$ASSETS/.commit-$BASEMAPS_ASSETS_COMMIT" ]]; then
  log "Installation des polices et icônes (basemaps-assets $BASEMAPS_ASSETS_COMMIT)"
  if [[ $DRY_RUN -eq 0 ]]; then
    rm -rf "$TMP/basemaps-assets"
    git clone -q --filter=blob:none "$BASEMAPS_ASSETS_REPO" "$TMP/basemaps-assets"
    git -C "$TMP/basemaps-assets" -c advice.detachedHead=false checkout -q "$BASEMAPS_ASSETS_COMMIT"
    mkdir -p "$ASSETS.new"
    cp -R "$TMP/basemaps-assets/fonts" "$TMP/basemaps-assets/sprites" "$ASSETS.new/"
    [[ -d "$ASSETS/vendor" ]] && cp -R "$ASSETS/vendor" "$ASSETS.new/"
    touch "$ASSETS.new/.commit-$BASEMAPS_ASSETS_COMMIT"
    rm -rf "$ASSETS.old"; [[ -d "$ASSETS" ]] && mv "$ASSETS" "$ASSETS.old"
    mv "$ASSETS.new" "$ASSETS"; rm -rf "$ASSETS.old" "$TMP/basemaps-assets"
  fi
fi

npm_file() { # npm_file <paquet> <version> <intégrité sha512> <chemin dans le paquet> <destination>
  local pkg="$1" ver="$2" integrity="$3" inner="$4" dest="$5" short tgz got
  short="${pkg##*/}"
  tgz="$TMP/$short-$ver.tgz"
  curl -fsSL --retry 3 -o "$tgz" "https://registry.npmjs.org/$pkg/-/$short-$ver.tgz"
  got="sha512-$(openssl dgst -sha512 -binary "$tgz" | openssl base64 -A)"
  [[ "$got" == "$integrity" ]] || { log "Intégrité npm incorrecte pour $pkg@$ver : abandon."; exit 1; }
  tar -xzf "$tgz" -C "$TMP" "package/$inner"
  install -D -m 0644 "$TMP/package/$inner" "$dest"
  rm -rf "$TMP/package" "$tgz"
}
VENDOR="$ASSETS/vendor"
if [[ ! -f "$VENDOR/.v-$MAPLIBRE_VERSION-$PMTILES_JS_VERSION-$RTL_TEXT_VERSION" ]]; then
  log "Installation des bibliothèques navigateur (MapLibre $MAPLIBRE_VERSION, pmtiles $PMTILES_JS_VERSION, RTL $RTL_TEXT_VERSION)"
  if [[ $DRY_RUN -eq 0 ]]; then
    npm_file maplibre-gl "$MAPLIBRE_VERSION" "$MAPLIBRE_INTEGRITY" dist/maplibre-gl.js "$VENDOR/maplibre-gl.js"
    npm_file maplibre-gl "$MAPLIBRE_VERSION" "$MAPLIBRE_INTEGRITY" dist/maplibre-gl.css "$VENDOR/maplibre-gl.css"
    npm_file pmtiles "$PMTILES_JS_VERSION" "$PMTILES_JS_INTEGRITY" dist/pmtiles.js "$VENDOR/pmtiles.js"
    npm_file @mapbox/mapbox-gl-rtl-text "$RTL_TEXT_VERSION" "$RTL_TEXT_INTEGRITY" dist/mapbox-gl-rtl-text.js "$VENDOR/mapbox-gl-rtl-text.js"
    touch "$VENDOR/.v-$MAPLIBRE_VERSION-$PMTILES_JS_VERSION-$RTL_TEXT_VERSION"
  fi
fi

# --- 5. Style et bascule atomique --------------------------------------------------------------
STYLE_V="$PUBLIC/style-$DATE.json"
if [[ $DRY_RUN -eq 0 ]]; then
  sed -e "s#__TILES_BASE__#$BASE#g" -e "s#__PMTILES_FILE__#$NAME#g" "$SCRIPT_DIR/style/wisal-light.template.json" > "$STYLE_V.tmp"
  mv -f "$STYLE_V.tmp" "$STYLE_V"
  ln -sfn "$NAME" "$PUBLIC/.current.tmp" && mv -Tf "$PUBLIC/.current.tmp" "$PUBLIC/current.pmtiles"
  cp -f "$STYLE_V" "$PUBLIC/.style.tmp" && mv -f "$PUBLIC/.style.tmp" "$PUBLIC/style.json"
  cp -f "$PROV/$NAME.json" "$PUBLIC/.prov.tmp" && mv -f "$PUBLIC/.prov.tmp" "$PUBLIC/provenance.json"
  log "Version servie : $NAME (style.json et provenance.json mis à jour)"
else
  log "[simulation] style-$DATE.json généré depuis le modèle, current.pmtiles → $NAME, style.json et provenance.json basculés"
fi

# --- 5 bis. Page de validation (optionnelle) ----------------------------------------------------
if [[ $DEMO -eq 1 ]]; then
  run install -D -m 0644 "$SCRIPT_DIR/demo/index.html" "$PUBLIC/demo/index.html"
  log "Page de validation : $BASE/demo/ (retirer avec : rm -r $PUBLIC/demo)"
fi

# --- 6. Rotation : garder les KEEP versions les plus récentes ------------------------------------
mapfile -t ALL < <(find "$PUBLIC" -maxdepth 1 -name 'morocco-[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9].pmtiles' 2>/dev/null | sort -r)
if (( ${#ALL[@]} > KEEP )); then
  for f in "${ALL[@]:KEEP}"; do
    d="$(basename "$f" .pmtiles)"; d="${d#morocco-}"
    [[ "$(readlink "$PUBLIC/current.pmtiles" 2>/dev/null)" == "$(basename "$f")" ]] && continue
    log "Suppression de l'ancienne version $(basename "$f")"
    run rm -f "$f" "$PROV/$(basename "$f").json" "$PUBLIC/style-$d.json"
  done
fi

log "Terminé."
