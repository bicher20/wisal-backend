#!/usr/bin/env bash
# Phase 1 — Audit du serveur AVANT toute installation de la carte.
# Lecture seule : ne modifie rien, n'installe rien, n'affiche aucun secret (pas de variables d'environnement,
# pas de contenu de .env, pas de clés). Utilisable par un compte non administrateur ; certaines lignes
# (pare-feu) demandent sudo et sont simplement signalées si l'accès manque.
#   Usage : ./audit-server.sh [--skip-network]  > audit-$(date +%F).txt
set -euo pipefail

SKIP_NETWORK=0
[[ "${1:-}" == "--skip-network" ]] && SKIP_NETWORK=1

section() { printf '\n== %s ==\n' "$1"; }
have() { command -v "$1" >/dev/null 2>&1; }

section "Système"
if [[ -r /etc/os-release ]]; then . /etc/os-release; echo "OS : ${PRETTY_NAME:-inconnu}"; fi
echo "Noyau : $(uname -r) ($(uname -m))"
echo "Utilisateur courant : $(id -un) (root : $([[ $(id -u) -eq 0 ]] && echo oui || echo non))"
uptime -p 2>/dev/null || true

section "Processeur et mémoire"
echo "Cœurs : $(nproc)"
grep -m1 'model name' /proc/cpuinfo 2>/dev/null | sed 's/^model name\s*:\s*/Modèle : /' || true
free -h 2>/dev/null || true
echo "Charge : $(cut -d' ' -f1-3 /proc/loadavg)"

section "Disque"
df -h -x tmpfs -x devtmpfs 2>/dev/null || df -h
for d in /srv /srv/wisal /var/lib/docker; do
  [[ -d "$d" ]] && echo "Espace libre sous $d : $(df -h --output=avail "$d" | tail -1 | tr -d ' ')"
done
echo "Besoin estimé carte : extrait Maroc (à mesurer, ordre de grandeur quelques centaines de Mo à ~1 Go) × versions conservées (3 par défaut) + polices (~15 Mo)"

section "Docker"
if have docker; then
  docker --version 2>/dev/null || true
  docker compose version 2>/dev/null || echo "docker compose : absent"
  echo "Conteneurs en cours (noms et images uniquement) :"
  docker ps --format '  {{.Names}}  {{.Image}}  {{.Status}}' 2>/dev/null || echo "  (accès refusé : utilisateur hors du groupe docker)"
else
  echo "Docker absent"
fi

section "Serveur web"
for s in caddy nginx apache2 httpd; do
  if have "$s" || pgrep -x "$s" >/dev/null 2>&1; then echo "$s : présent sur l'hôte"; fi
done
if have docker && grep -q '^caddy' < <(docker ps --format '{{.Image}}' 2>/dev/null); then echo "caddy : présent en conteneur (pile Wisal)"; fi

section "Ports en écoute"
if have ss; then ss -ltnH 2>/dev/null | awk '{print "  " $4}' | sort -u; else echo "ss absent"; fi

section "Pare-feu"
if have ufw; then sudo -n ufw status 2>/dev/null || echo "ufw présent (statut : sudo requis)"; else echo "ufw absent"; fi

section "Arborescence carte"
if [[ -d /srv/wisal/maps ]]; then
  ls -la /srv/wisal/maps 2>/dev/null
  [[ -L /srv/wisal/maps/public/current.pmtiles ]] && echo "Version servie : $(readlink /srv/wisal/maps/public/current.pmtiles)"
else
  echo "/srv/wisal/maps absent (normal avant la première construction)"
fi

if [[ $SKIP_NETWORK -eq 0 ]]; then
  section "Réseau sortant (sources de données)"
  for u in "https://build.protomaps.com/" "https://download.geofabrik.de/africa/morocco.html" "https://github.com/protomaps/go-pmtiles/releases" "https://registry.npmjs.org/"; do
    code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 15 "$u" || echo "échec")
    echo "  $u → $code"
  done
  echo "Débit descendant (fichier test Geofabrik, 20 s max, rien n'est conservé) :"
  curl -s -o /dev/null --max-time 20 -w '  %{speed_download} octets/s sur %{size_download} octets\n' \
    "https://download.geofabrik.de/africa/morocco-latest.osm.pbf" || echo "  mesure impossible"
fi

section "Conclusion à rédiger"
echo "Comparer avec docs/10-cartes.md §1 : RAM libre ≥ 1 Go pendant la construction, disque libre ≥ 5 Go, accès build.protomaps.com."
