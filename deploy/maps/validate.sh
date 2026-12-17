#!/usr/bin/env bash
# « test && ok || ko » est volontaire : ok renvoie toujours 0, donc ko ne s'exécute qu'en cas d'échec du test.
# shellcheck disable=SC2015
# Phase 6 — Vérifie le service public de la carte avec de vraies requêtes HTTP (à lancer depuis n'importe quel poste).
#   ./validate.sh [--base https://tiles.wisal.ma] [--origin https://wisal.ma]
# Affiche PASS/ÉCHEC par contrôle ; code de sortie = nombre d'échecs (0 = tout est bon).
set -uo pipefail

BASE="https://tiles.${WISAL_DOMAIN:-wisal.ma}"
ORIGIN="https://${WISAL_DOMAIN:-wisal.ma}"
while [[ $# -gt 0 ]]; do
  case "$1" in
    --base) BASE="$2"; shift 2 ;;
    --origin) ORIGIN="$2"; shift 2 ;;
    *) echo "Paramètre inconnu : $1" >&2; exit 2 ;;
  esac
done

FAILS=0
ok() { printf 'PASS   %s\n' "$1"; }
ko() { printf 'ÉCHEC  %s\n' "$1"; FAILS=$((FAILS + 1)); }
hdr() { printf '%s\n' "$1" | tr -d '\r' | awk -v k="$(echo "$2" | tr '[:upper:]' '[:lower:]')" -F': ' 'tolower($1)==k {print $2; exit}'; }

# Fichier servi (versionné) d'après provenance.json
PROV="$(curl -fsS --max-time 15 "$BASE/provenance.json" 2>/dev/null || true)"
FILE="$(printf '%s' "$PROV" | sed -n 's/.*"fichier": *"\([^"]*\)".*/\1/p')"
if [[ "$FILE" =~ ^morocco-[0-9]{8}\.pmtiles$ ]]; then ok "provenance.json lisible → $FILE"; else ko "provenance.json absent ou illisible"; FILE="current.pmtiles"; fi
URL="$BASE/$FILE"

# 1. HEAD
H="$(curl -sS -I --max-time 15 "$URL" 2>/dev/null)"
[[ "$(printf '%s' "$H" | head -1)" =~ \ 200 ]] && ok "HEAD 200" || ko "HEAD ne répond pas 200"
[[ "$(hdr "$H" Accept-Ranges)" == "bytes" ]] && ok "Accept-Ranges: bytes" || ko "Accept-Ranges absent"
SIZE="$(hdr "$H" Content-Length)"
ETAG="$(hdr "$H" ETag)"
[[ -n "$ETAG" ]] && ok "ETag présent" || ko "ETag absent"
[[ "$(hdr "$H" Cache-Control)" == *immutable* || "$FILE" == current.pmtiles ]] && ok "Cache-Control adapté ($(hdr "$H" Cache-Control))" || ko "Cache-Control inattendu : $(hdr "$H" Cache-Control)"

# 2. Range sur l'en-tête PMTiles (127 octets)
R="$(curl -sS -D - -o /tmp/wisal-pmtiles-head.bin --max-time 15 -H "Range: bytes=0-126" -H "Accept-Encoding: gzip, br, zstd" -H "Origin: $ORIGIN" "$URL" 2>/dev/null)"
[[ "$(printf '%s' "$R" | head -1)" =~ \ 206 ]] && ok "Range → 206 Partial Content" || ko "Range ne renvoie pas 206"
CR="$(hdr "$R" Content-Range)"
[[ "$CR" =~ ^bytes\ 0-126/[0-9]+$ ]] && ok "Content-Range valide ($CR)" || ko "Content-Range invalide : '$CR'"
[[ -z "$(hdr "$R" Content-Encoding)" ]] && ok "Aucune compression appliquée" || ko "Compression appliquée ($(hdr "$R" Content-Encoding)) : casse les Range"
[[ "$(stat -c %s /tmp/wisal-pmtiles-head.bin 2>/dev/null)" == 127 ]] && ok "127 octets reçus" || ko "Taille reçue incorrecte"
MAGIC="$(head -c 7 /tmp/wisal-pmtiles-head.bin 2>/dev/null)"
VER="$(od -An -tu1 -j7 -N1 /tmp/wisal-pmtiles-head.bin 2>/dev/null | tr -d ' ')"
[[ "$MAGIC" == "PMTiles" && "$VER" == 3 ]] && ok "En-tête PMTiles v3 valide" || ko "En-tête PMTiles invalide (magique '$MAGIC', version '$VER')"
[[ "$(hdr "$R" Access-Control-Allow-Origin)" == "$ORIGIN" ]] && ok "CORS autorisé pour $ORIGIN" || ko "CORS absent pour $ORIGIN"
[[ "$(hdr "$R" Access-Control-Expose-Headers)" == *Content-Range* ]] && ok "Content-Range exposé au navigateur" || ko "Content-Range non exposé"

# 3. Range en fin de fichier
if [[ "$SIZE" =~ ^[0-9]+$ && "$SIZE" -gt 1024 ]]; then
  S2=$((SIZE - 1024)); E2=$((SIZE - 1))
  R2="$(curl -sS -D - -o /dev/null --max-time 15 -H "Range: bytes=$S2-$E2" "$URL" 2>/dev/null)"
  [[ "$(hdr "$R2" Content-Range)" == "bytes $S2-$E2/$SIZE" ]] && ok "Range en fin de fichier" || ko "Range en fin de fichier incorrect"
fi

# 4. Revalidation
if [[ -n "$ETAG" ]]; then
  C="$(curl -sS -o /dev/null -w '%{http_code}' --max-time 15 -H "If-None-Match: $ETAG" "$URL")"
  [[ "$C" == 304 ]] && ok "If-None-Match → 304" || ko "If-None-Match ne renvoie pas 304 ($C)"
fi

# 5. Pré-vérification CORS et origine étrangère
P="$(curl -sS -D - -o /dev/null --max-time 15 -X OPTIONS -H "Origin: $ORIGIN" -H "Access-Control-Request-Method: GET" -H "Access-Control-Request-Headers: range" "$URL")"
[[ "$(printf '%s' "$P" | head -1)" =~ \ 20[04] && "$(hdr "$P" Access-Control-Allow-Headers)" == *Range* ]] && ok "Pré-vérification OPTIONS acceptée" || ko "Pré-vérification OPTIONS refusée"
X="$(curl -sS -D - -o /dev/null --max-time 15 -H "Origin: https://exemple-non-autorise.test" -H "Range: bytes=0-6" "$URL")"
[[ -z "$(hdr "$X" Access-Control-Allow-Origin)" ]] && ok "Origine non autorisée refusée (pas d'en-tête CORS)" || ko "CORS trop permissif"

# 6. Style et ressources
S="$(curl -fsS --max-time 15 "$BASE/style.json" 2>/dev/null || true)"
[[ "$S" == *"pmtiles://$BASE/morocco-"* ]] && ok "style.json pointe vers une archive versionnée" || ko "style.json absent ou mal configuré"
G="$(curl -sS -o /dev/null -w '%{http_code}' --max-time 15 "$BASE/assets/fonts/Noto%20Sans%20Regular/1536-1791.pbf")"
[[ "$G" == 200 ]] && ok "Glyphes arabes servis" || ko "Glyphes arabes absents ($G)"
SP="$(curl -sS -o /dev/null -w '%{http_code}' --max-time 15 "$BASE/assets/sprites/v4/light.json")"
[[ "$SP" == 200 ]] && ok "Icônes (sprite) servies" || ko "Sprite absent ($SP)"

# 7. Latence (10 requêtes Range)
T="$(for _ in $(seq 10); do curl -sS -o /dev/null -w '%{time_total}\n' -H "Range: bytes=0-16383" "$URL"; done | sort -n | awk '{a[NR]=$1} END {printf "médiane %.0f ms, max %.0f ms", a[int((NR+1)/2)]*1000, a[NR]*1000}')"
echo "INFO   Latence Range 16 Ko : $T"

echo "Résultat : $FAILS échec(s)."
exit "$FAILS"
