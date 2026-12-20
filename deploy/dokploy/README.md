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
| `recette/` | Environnement de recette test.wisal.ma (même compose, autre instance) : `env.exemple`, `README.md`. Routage : `traefik/wisal-recette.yml`. |
| `tests/` | `verifier-config.py` (compose prod + recette, simulation du routage Traefik, doc et guide J0), `tester-statique.sh` (vrai Caddy), `tester-sauvegarde.sh` (sauvegarde + restauration réelles), `tester-doctor.sh`, `tester-secrets.sh`, `tester-runner.sh` (kit de déploiement). |

Le site (`wisal-front`) et l'admin (`wisal-admin`) sont des **Applications** Dokploy construites depuis leurs propres dépôts (App Names exacts `wisal-front` et `wisal-admin`).

Kit de déploiement (dans `deploy/`) : `wisal-doctor.sh` (vérification ✔/✘ → « WISAL PRÊT »), `generer-secrets.sh` (secrets sur le poste de Marouane), `installer-runner-github.sh` (CI sur le serveur). Guide J0 en 10 étapes : haut de `docs/09-deploiement.md`.

Contrôles locaux :

```bash
python3 deploy/dokploy/tests/verifier-config.py            # CONFIG_DOKPLOY_OK
CADDY=caddy deploy/dokploy/tests/tester-statique.sh        # STATIQUE_TEST_OK
PGHOST=/tmp RESTIC_BIN=/chemin/restic deploy/dokploy/tests/tester-sauvegarde.sh   # SAUVEGARDE_TEST_OK (PostgreSQL 16 + restic ≥ 0.17)
bash deploy/dokploy/tests/tester-doctor.sh                 # DOCTOR_TEST_OK
bash deploy/dokploy/tests/tester-secrets.sh                # SECRETS_TEST_OK
bash deploy/dokploy/tests/tester-runner.sh                 # RUNNER_TEST_OK
shellcheck -x deploy/*.sh deploy/dokploy/*/*.sh
```
