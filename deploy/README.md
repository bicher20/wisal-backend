# Déploiement Wisal (VPS)

**Production : Dokploy** (décision du 18/12/2026) — dossier [`dokploy/`](dokploy/README.md), guide complet de la commande du serveur netcup à la mise en ligne : **[docs/09-deploiement.md](../docs/09-deploiement.md)**.

Fichiers de ce dossier :
- `dokploy/` : configuration de production (Compose Dokploy, routage Traefik, sauvegardes chiffrées, tests).
- `bootstrap-ubuntu.sh` : durcissement du VPS Ubuntu 24.04 (SSH par clé, ufw, fail2ban, mises à jour automatiques, Docker) et, avec `--dokploy`, installation officielle de Dokploy ; `--nfs-sauvegardes` monte netcup Storage Space.
- `maps/` : construction et mise à jour de la carte de secours PMTiles (sur l'hôte, servie par le service `statique`).
- `photon/` : image du géocodeur de secours.
- **Voie de secours sans Dokploy** (annexe A du guide, non utilisée en production) : `docker-compose.yml` + `Caddyfile` + `backup.sh` + `postgres-init.sql`. Ne jamais faire tourner les deux voies sur le même serveur.
