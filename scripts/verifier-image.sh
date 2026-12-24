#!/usr/bin/env bash
# Contrôle d'une image Wisal construite en CI (A12-10), identique pour le site, l'admin et l'API :
#   verifier-image.sh IMAGE COMMIT
# - /app/VERSION doit contenir exactement le commit construit (lu ensuite par wisal-doctor) ;
# - /app ne doit contenir aucun dépôt Git ni configuration Git (un jeton peut s'y trouver).
# Le point d'entrée de l'image est remplacé : l'application ne démarre pas.
set -euo pipefail

image=${1:?image manquante}
attendu=${2:?commit manquant}

[[ "$attendu" =~ ^[0-9a-f]{40}$ ]] || { echo "::error::Commit attendu invalide : « $attendu »"; exit 1; }

lu=$(docker run --rm --entrypoint cat "$image" /app/VERSION)
if [ "$lu" != "$attendu" ]; then
  echo "::error::/app/VERSION contient « $lu » au lieu de « $attendu »"
  exit 1
fi

restes=$(docker run --rm --entrypoint find "$image" /app \( -name .git -o -name .gitconfig -o -name .git-credentials \) -print)
if [ -n "$restes" ]; then
  echo "::error::Restes de Git dans l'image : $(echo "$restes" | tr '\n' ' ')"
  exit 1
fi

echo "Image vérifiée : version $lu, aucun reste de Git dans /app."
