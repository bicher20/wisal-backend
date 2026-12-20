# Déploiement Dokploy de Wisal (production)

Guide pas à pas : **[docs/09-deploiement.md](../../docs/09-deploiement.md)**.

| Fichier | Rôle |
|---|---|
| `docker-compose.yml` | Compose Dokploy « wisal » : api, worker, postgres (PostGIS), redis, openfga, clamav, statique (media + tuiles), sauvegarde, photon (profil `secours`). Aucun port publié ; bases sur réseau interne ; api/worker/statique/sauvegarde en lecture seule, sans capacités Linux. L'API publie le modèle OpenFGA puis applique les migrations à chaque démarrage. |
| `traefik/wisal.yml` | Routage public par le Traefik de Dokploy (à copier dans *Traefik File System* → `dynamic/wisal.yml`) : HTTPS Let's Encrypt, www → domaine nu, en-têtes de sécurité, limite de débit du site, liste d'IP facultative (admin.* et /api/admin/*), /api/revalidate refusé, envois API ≤ 110 Mo, middleware Cloudflare pour le panneau. |
| `env.exemple` | Variables à saisir dans Dokploy (valeurs factices). |
| `postgres/` | Image PostGIS + création de la base `openfga` (aucun fichier du dépôt monté : Dokploy reclone à chaque déploiement). |
| `statique/` | Caddy interne HTTP : media (:8080, zone publique seulement) et tuiles PMTiles (:8081, Range, CORS Wisal). |
| `sauvegarde/` | Sauvegarde nocturne incrémentale et dédupliquée (restic, binaire officiel épinglé par empreinte) des bases et fichiers, chiffrée, vers netcup Storage Space (NFS) et/ou S3 ; rotation GFS 7/4/6, vérification hebdomadaire avec restauration test, journal, alerte e-mail, healthcheck. |
| `tests/` | `verifier-config.py` (compose + simulation du routage Traefik + doc), `tester-statique.sh` (vrai Caddy), `tester-sauvegarde.sh` (sauvegarde + restauration réelles). |

Le site (`wisal-front`) et l'admin (`wisal-admin`) sont des **Applications** Dokploy construites depuis leurs propres dépôts (App Names exacts `wisal-front` et `wisal-admin`).

Contrôles locaux :

```bash
python3 deploy/dokploy/tests/verifier-config.py            # CONFIG_DOKPLOY_OK
CADDY=caddy deploy/dokploy/tests/tester-statique.sh        # STATIQUE_TEST_OK
PGHOST=/tmp RESTIC_BIN=/chemin/restic deploy/dokploy/tests/tester-sauvegarde.sh   # SAUVEGARDE_TEST_OK (PostgreSQL 16 + restic ≥ 0.17)
shellcheck -x deploy/*.sh deploy/dokploy/*/*.sh
```
