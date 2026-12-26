#!/usr/bin/env bash
# PostgreSQL, Redis et OpenFGA des mesures, sur une machine GitHub jetable : mêmes images, options et limites de mémoire que la
# production (wisal-deploy, dokploy/docker-compose.yml). En plus : pg_stat_statements, pour relever les requêtes coûteuses.
# En moins : OpenFGA garde ses droits en mémoire au lieu de PostgreSQL ; ni antivirus, ni sauvegarde, ni mesure d'audience à côté.
set -euo pipefail
[ "${GITHUB_ACTIONS:-}" = true ] || { echo "Prévu pour une machine GitHub seulement (voir README.md pour un poste)" >&2; exit 1; }

# Réseau de l'hôte, écoute sur 127.0.0.1 seulement : pas de relais Docker entre l'API et la base
docker run -d --name mesures-postgres --network host --memory 1536m --shm-size 256m \
  -e POSTGRES_USER=postgres -e POSTGRES_HOST_AUTH_METHOD=trust -e POSTGRES_DB=wisal_mesures postgis/postgis:16-3.5-alpine \
  postgres -c listen_addresses=127.0.0.1 -c autovacuum_vacuum_scale_factor=0.05 -c autovacuum_analyze_scale_factor=0.02 \
  -c autovacuum_vacuum_insert_scale_factor=0.05 -c autovacuum_naptime=30s -c shared_preload_libraries=pg_stat_statements
docker run -d --name mesures-redis --network host --memory 384m redis:7.4-alpine \
  redis-server --bind 127.0.0.1 --appendonly yes --maxmemory 256mb --maxmemory-policy noeviction
docker run -d --name mesures-openfga --network host --memory 512m -e OPENFGA_HTTP_ADDR=127.0.0.1:8080 -e OPENFGA_GRPC_ADDR=127.0.0.1:8081 \
  -e OPENFGA_PLAYGROUND_ENABLED=false -e OPENFGA_LOG_LEVEL=error openfga/openfga:v1.18.1 run

attendre() {
  for _ in $(seq 90); do "${@:2}" > /dev/null 2>&1 && return 0; sleep 1; done
  echo "::error::$1 ne démarre pas"; docker logs --tail 30 "mesures-$1"; exit 1
}
# Par le réseau : pendant sa première préparation, PostgreSQL ne répond que par son socket
attendre postgres docker exec mesures-postgres pg_isready -h 127.0.0.1 -U postgres -d wisal_mesures
attendre redis docker exec mesures-redis redis-cli ping
attendre openfga curl -fsS http://127.0.0.1:8080/healthz
