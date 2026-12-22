# Déploiement — déplacé dans le dépôt wisal-deploy

Depuis le 21/12/2026, tout ce qui concerne le serveur et la mise en ligne vit dans le dépôt séparé
**[bicher20/wisal-deploy](https://github.com/bicher20/wisal-deploy)** (historique Git conservé) :

- guide de mise en ligne « 10 étapes » et annexes : `docs/09-deploiement.md` de wisal-deploy (mêmes numéros de sections) ;
- Compose Dokploy (production et recette), routage Traefik, images PostGIS / statique / sauvegarde : `dokploy/` ;
- scripts : `scripts/` (bootstrap-ubuntu, wisal-doctor, generer-secrets, installer-runner-github, versions) ;
- carte de secours et Photon : `maps/`, `photon/` ; ancienne voie Caddy : `secours-caddy/` ;
- **versions déployées** de l'API, du site et de l'admin : `versions.env` (publication et retour arrière : `scripts/versions.sh`).

Ce qui reste ici : le code de l'API, son `Dockerfile` (l'image est construite depuis ce dépôt, branche d'environnement
`production` ou `recette` placée par `versions.sh`), ses scripts applicatifs (`seed-legal`, `stockage-reprise`,
`create-super-admin`, migrations…) et le contrat des variables d'environnement **`env.schema.json`** (généré par
`npx tsx scripts/env-schema.ts --write`, vérifié par `tests/env-schema.test.ts` ; lu par la CI de wisal-deploy).

Ne jamais pousser de commit sur les branches `production` et `recette` de ce dépôt : elles sont déplacées par
`wisal-deploy/scripts/versions.sh publier`.
