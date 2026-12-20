#!/bin/bash
# Parcours e2e complets dans l'ordre (seed idempotent d'abord). Usage : set -a; . ./e2e.env; set +a; ./run-all.sh [nom…]
# Sans argument : tous les parcours. Code de sortie non nul si un parcours échoue (les suivants sont quand même lancés).
cd "$(dirname "$0")" || exit 2
: "${SITE:?SITE manquant (voir e2e.env.example)}" "${API:?API manquant}" "${DB:?DB manquant}" "${REDIS_DB:?REDIS_DB manquant}"
ALL="register guest espace publish finance transfer equip career academy media lab legal featured design-build supply admin admin-rubriques maps backlog backlog-final ux-simple ux-2 reliquats-4 reliquats-4-admin"
LIST="${*:-$ALL}"
node seed-e2e.mjs || exit 1
fail=0
for n in $LIST; do
  start=$(date +%s)
  case $n in
    legal) timeout 1200 node e2e-legal.mjs "$SITE" provisional ;; # textes publiés en version provisoire (seed-legal, J0)
    *) timeout 1200 node "e2e-$n.mjs" ;;
  esac
  rc=$?
  echo "== e2e-$n : $([ $rc = 0 ] && echo OK || echo "ÉCHEC ($rc)") en $(( $(date +%s) - start )) s"
  [ $rc = 0 ] || fail=1
done
exit $fail
