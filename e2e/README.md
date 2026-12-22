# Parcours e2e Wisal (navigateur)

Scripts Puppeteer qui parcourent le site, l'espace connecté et l'admin contre un environnement complet
(API + worker, site, admin, PostgreSQL, Redis, OpenFGA). Ils étaient dans `/home/claude/tools` ; ce dossier
est désormais la source (`/home/claude/tools` est un lien symbolique vers lui sur la machine de développement).

## Installation

```bash
cd e2e && npm ci          # puppeteer-core, otplib, axe-core (Chrome système : /usr/bin/google-chrome)
cp e2e.env.example e2e.env  # puis adapter (aucun secret : les comptes de test sont créés par les scripts)
```

## Environnement isolé

Chaque variable de `e2e.env.example` décrit l'environnement visé (adresses, base, journal du worker, clone de l'API,
Redis). Par défaut (sans variables) les scripts visent l'environnement d'intégration (:3000/:4000, base `wisal_dev`)
mais ne touchent jamais à Redis : `REDIS_DB` est requis pour remettre à zéro les compteurs de limite `rl:*`
(et obligatoire, différent de 0, pour `e2e-backlog-final`).

Prérequis côté services : l'API en `NODE_ENV=development` (emails journalisés par le worker : les codes OTP sont lus
dans `WORKER_LOG`), le faux CMI (`fake-cmi.mjs`) pour Supply, Academy et « À la une » payants, et le serveur de
tuiles de démonstration sur :8099 pour `e2e-maps`.

## Lancer

```bash
set -a; . ./e2e.env; set +a
node seed-e2e.mjs        # données de démo (idempotent)
node e2e-register.mjs    # un parcours ; jeton E2E_<NOM>_OK en fin de sortie, code de sortie 0
./run-all.sh             # tous les parcours dans l'ordre (seed compris) ; ./run-all.sh career lab pour une sélection
```

## Conventions

- Attente d'une page : `gotoReady(page, url)` / `reloadReady(page)` de `e2e-env.mjs` (évènement load, puis
  hydratation React, puis court calme réseau facultatif). Ne pas utiliser `networkidle2` : le build de production
  précharge les liens et le réseau n'est parfois jamais calme.
- Chemins : relatifs à ce dossier (`E2E_DIR`), jamais `/home/claude/tools/…`.
- Données de démo inventées ; jamais de secret dans un script ni dans `e2e.env.example`. Les sessions équipe
  (`.staff-*.json`) et captures restent locales (voir `.gitignore`).

## Scripts

| Script | Parcours |
|---|---|
| `seed-e2e.mjs` (+ `seed-transfer`, `seed-equip`, `seed-equip-resales`, `seed-supply.mts`) | données de démo de tous les parcours |
| `e2e-register`, `e2e-guest`, `e2e-espace` | inscription, demande sans compte, espace personnel |
| `e2e-publish`, `e2e-transfer`, `e2e-finance`, `e2e-equip`, `e2e-featured`, `e2e-maps` | Immo (publication), Transfer, Finance, Equip, « À la une », cartes |
| `e2e-career`, `e2e-academy`, `e2e-media`, `e2e-lab`, `e2e-design-build`, `e2e-supply`, `e2e-legal` | rubriques de la phase 2 et 3, pages légales |
| `e2e-admin`, `e2e-admin-rubriques` | back-office (connexion équipe TOTP) |
| `e2e-backlog`, `e2e-backlog-final`, `e2e-ux-simple`, `e2e-ux-2` | lots de corrections (paiements CMI, simplifications UX, connexion par code, libellés français) |
| `e2e-reliquats-4`, `e2e-reliquats-4-admin` | reliquats 4 : pages catégories, correspondance CV ↔ offres, suppression d'annonce et de formation, `?promouvoir=`, acceptation des CGU, épingle non confirmée (admin) |
| `fake-cmi.mjs` | faux CMI de test (`FAKE_CMI_PORT`, `FAKE_CMI_STORE_KEY` de test) |
| `e2e-statistiques`, `lcp-statistiques`, `fake-umami.mjs` | mesure d'audience : événements sans donnée personnelle (DNT, refus, exemples), écran Statistiques de l'admin (axe-core, captures), LCP avec/sans mesure ; faux Umami + faux Google Search Console (`FAKE_UMAMI_PORT`, API lancée avec `UMAMI_URL`, `UMAMI_API_KEY=umami_e2e`) |
| `staff-session.mjs`, `make-staff-at.mts`, `totp.mjs` | comptes et sessions équipe de test |
| `shot.mjs`, `audit-*.mjs`, `lib-audit.mjs` | captures et audits (axe, clavier, SEO, performances) |
