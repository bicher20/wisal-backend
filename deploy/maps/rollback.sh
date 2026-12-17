#!/usr/bin/env bash
# Retour arrière de la carte : resert une version précédente déjà présente sur le serveur (aucun téléchargement).
#   ./rollback.sh                 → version précédant celle servie
#   ./rollback.sh --date AAAAMMJJ → version précise
#   ./rollback.sh --list          → versions disponibles
set -euo pipefail
ROOT="${MAPS_ROOT:-/srv/wisal/maps}"
PUBLIC="$ROOT/public"
cur="$(readlink "$PUBLIC/current.pmtiles" 2>/dev/null || true)"
mapfile -t ALL < <(find "$PUBLIC" -maxdepth 1 -name 'morocco-[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9].pmtiles' -printf '%f\n' 2>/dev/null | sort -r)

if [[ "${1:-}" == "--list" ]]; then
  for f in "${ALL[@]}"; do [[ "$f" == "$cur" ]] && echo "* $f (servie)" || echo "  $f"; done
  exit 0
fi

target=""
if [[ "${1:-}" == "--date" ]]; then
  [[ "${2:-}" =~ ^[0-9]{8}$ ]] || { echo "--date attend AAAAMMJJ" >&2; exit 2; }
  target="morocco-$2.pmtiles"
else
  for i in "${!ALL[@]}"; do [[ "${ALL[$i]}" == "$cur" ]] && target="${ALL[$((i + 1))]:-}"; done
fi
[[ -n "$target" && -f "$PUBLIC/$target" ]] || { echo "Version cible introuvable (voir --list)." >&2; exit 1; }
d="${target#morocco-}"; d="${d%.pmtiles}"
[[ -f "$PUBLIC/style-$d.json" && -f "$PUBLIC/provenance/$target.json" ]] || { echo "Style ou provenance manquant pour $target." >&2; exit 1; }

ln -sfn "$target" "$PUBLIC/.current.tmp" && mv -Tf "$PUBLIC/.current.tmp" "$PUBLIC/current.pmtiles"
cp -f "$PUBLIC/style-$d.json" "$PUBLIC/.style.tmp" && mv -f "$PUBLIC/.style.tmp" "$PUBLIC/style.json"
cp -f "$PUBLIC/provenance/$target.json" "$PUBLIC/.prov.tmp" && mv -f "$PUBLIC/.prov.tmp" "$PUBLIC/provenance.json"
echo "Version servie : $target (précédente : ${cur:-aucune}). Les navigateurs reprennent le nouveau style sous 5 minutes."
