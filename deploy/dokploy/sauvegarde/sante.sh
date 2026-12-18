#!/bin/sh
# Santé du service de sauvegarde (healthcheck Docker, visible dans Dokploy) :
# - avant la première sauvegarde : sain pendant 30 h après le démarrage du conteneur ;
# - ensuite : la dernière sauvegarde RÉUSSIE doit dater de moins de 26 h.
set -u
TEMOIN=/sauvegardes/.derniere-reussite
DEMARRAGE=/tmp/.demarrage
MAINTENANT=$(date -u +%s)
[ -f "$DEMARRAGE" ] || echo "$MAINTENANT" > "$DEMARRAGE"
if [ -f "$TEMOIN" ]; then
  DERNIERE=$(cat "$TEMOIN")
  [ $(( MAINTENANT - DERNIERE )) -lt 93600 ] && exit 0
  echo "Dernière sauvegarde réussie il y a plus de 26 h" >&2
  exit 1
fi
[ $(( MAINTENANT - $(cat "$DEMARRAGE") )) -lt 108000 ] && exit 0
echo "Aucune sauvegarde réussie depuis le démarrage" >&2
exit 1
