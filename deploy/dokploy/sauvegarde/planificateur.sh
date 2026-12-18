#!/bin/sh
# Lance wisal-sauvegarde chaque jour à BACKUP_TIME_UTC (HH:MM, heure UTC ; défaut 03:30).
# Tourne en continu dans le conteneur « sauvegarde » ; un échec n'arrête pas la boucle (alerte e-mail, nuit suivante).
set -u
HEURE="${BACKUP_TIME_UTC:-03:30}"
case "$HEURE" in
  [0-2][0-9]:[0-5][0-9]) ;;
  *) echo "BACKUP_TIME_UTC invalide : « $HEURE » (format HH:MM)" >&2; exit 2 ;;
esac
# Zéro initial retiré (« 08 » serait lu en octal)
H=${HEURE%:*}; M=${HEURE#*:}; H=${H#0}; M=${M#0}
CIBLE_S=$(( ${H:-0} * 3600 + ${M:-0} * 60 ))
[ "$CIBLE_S" -lt 86400 ] || { echo "BACKUP_TIME_UTC hors limites : $HEURE" >&2; exit 2; }
echo "$(date -u +%FT%TZ) planificateur : sauvegarde quotidienne à $HEURE UTC"
while :; do
  MAINTENANT=$(date -u +%s)
  DANS_JOUR=$(( MAINTENANT % 86400 ))
  ATTENTE=$(( CIBLE_S - DANS_JOUR ))
  [ "$ATTENTE" -le 0 ] && ATTENTE=$(( ATTENTE + 86400 ))
  sleep "$ATTENTE"
  wisal-sauvegarde || echo "$(date -u +%FT%TZ) planificateur : la sauvegarde a échoué (voir ci-dessus)" >&2
  # Évite un double lancement dans la même minute
  sleep 61
done
