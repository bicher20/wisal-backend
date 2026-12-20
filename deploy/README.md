# Déploiement Wisal (VPS)

**Production : Dokploy** (décision du 18/12/2026) — dossier [`dokploy/`](dokploy/README.md), guide complet de la commande du serveur netcup à la mise en ligne : **[docs/09-deploiement.md](../docs/09-deploiement.md)**.

Fichiers de ce dossier :
- `dokploy/` : configuration de production (Compose Dokploy, routage Traefik, sauvegardes chiffrées, tests).
- `bootstrap-ubuntu.sh` : durcissement du VPS Ubuntu 24.04 (SSH par clé, ufw, fail2ban, mises à jour automatiques, Docker) et, avec `--dokploy`, installation officielle de Dokploy ; `--nfs-sauvegardes` monte netcup Storage Space.
- `wisal-doctor.sh` : vérifie l'installation (DNS, certificats, en-têtes, ports, Cloudflare Access, services, variables, CMI, Google, sauvegardes, système) et affiche « WISAL PRÊT » ou les corrections ; sur le serveur ou `--depuis-mon-poste https://wisal.ma` (docs/09 § 20).
- `generer-secrets.sh` : génère sur le poste de Marouane tous les secrets internes dans un fichier local (droits 600), rien n'est envoyé (docs/09 § 21).
- `installer-runner-github.sh` : runner GitHub Actions auto-hébergé sur le serveur (utilisateur dédié, Docker rootless), activé par la variable de dépôt `RUNNER=self-hosted` (docs/09 § 19).
- `maps/` : construction et mise à jour de la carte de secours PMTiles (sur l'hôte, servie par le service `statique`).
- `photon/` : image du géocodeur de secours.
- **Voie de secours sans Dokploy** (annexe A du guide, non utilisée en production) : `docker-compose.yml` + `Caddyfile` + `backup.sh` + `postgres-init.sql`. Ne jamais faire tourner les deux voies sur le même serveur.
