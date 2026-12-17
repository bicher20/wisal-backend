# Déploiement Wisal (VPS)

Docker Compose : PostgreSQL (bases `wisal` et `openfga`), Redis, OpenFGA (non exposé, clé partagée), API, worker, Caddy (HTTPS automatique, domaine `media.` sans cookies pour les fichiers publics).

## Première installation
1. VPS Ubuntu LTS (4 vCPU, 8 Go RAM recommandés), Docker et le plugin Compose installés, ports 80/443 ouverts, DNS `api.` et `media.` pointant sur le VPS (Cloudflare).
2. Cloner le dépôt, copier `.env.example` en `.env` à la racine et remplir **tous** les secrets (`openssl rand -hex 32` pour chacun). `OPENFGA_API_TOKEN` = `OPENFGA_PRESHARED_KEY`.
3. `docker compose -f deploy/docker-compose.yml --env-file .env up -d postgres redis openfga-migrate openfga`
4. Créer le store et le modèle d'autorisation, puis reporter les deux identifiants affichés dans `.env` :
   `docker compose -f deploy/docker-compose.yml --env-file .env run --rm --no-deps api node dist/scripts/authz-bootstrap.js`
5. `docker compose -f deploy/docker-compose.yml --env-file .env up -d` (les migrations de la base s'appliquent au démarrage de l'API).
6. Créer le premier super admin (le mot de passe est demandé dans le terminal) :
   `docker compose -f deploy/docker-compose.yml --env-file .env run --rm api node dist/scripts/create-super-admin.js --email vous@wisal.ma --first Prénom --last Nom --phone 06XXXXXXXX`

## Mise à jour
`WISAL_VERSION=<sha> docker compose -f deploy/docker-compose.yml --env-file .env up -d api worker` — retour arrière : relancer avec le sha précédent.

## Sauvegardes
Quotidiennes et chiffrées, hors du VPS : `pg_dump` des bases `wisal` et `openfga` + volume `storage` (voir docs/00-decisions.md). Test de restauration mensuel.

> À faire avant la mise en production : script de sauvegarde automatisé et supervision (Uptime Kuma, Sentry).
