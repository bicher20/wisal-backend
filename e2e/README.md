# Parcours e2e Wisal (navigateur)

Scripts Puppeteer qui parcourent le site, l'espace connecté et l'admin contre un environnement complet
(API + worker, site, admin, PostgreSQL, Redis, OpenFGA). Ils étaient dans `/home/claude/tools` ; ce dossier
est désormais la source (`/home/claude/tools` est un lien symbolique vers lui sur la machine de développement).

## Parcours de la CI

`parcours/` contient les parcours essentiels joués par le job « parcours » de `.github/workflows/ci.yml`, sur une base vide. Les
autres scripts de ce dossier restent lancés à la main.

| Fichier | Rôle |
|---|---|
| `lancer.mjs` | démarre tout, joue les parcours dans l'ordre, arrête tout ; code de sortie 1 au moindre échec |
| `pile.mjs` | base migrée, droits OpenFGA, API, worker, site, admin ; secrets tirés au hasard ; journaux masqués |
| `donnees.mjs` | comptes et annonces créés par l'API ; seul le premier membre de l'équipe vient de `admin:create` |
| `navigateur.mjs` | gestes communs : attendre un état, jamais un délai fixe |
| `1-compte.mjs`, `2-demande.mjs`… | un parcours par fichier, joué dans l'ordre des numéros : exporter `nom` et `parcours()` |

### Ce que les parcours prouvent, rubrique par rubrique

| Rubrique | Parcours | Prouvé dans Chrome | Pas prouvé |
|---|---|---|---|
| Comptes | 1 | inscription par code, connexion, déconnexion, espace fermé ensuite | envoi réel de l'e-mail, connexion Google, mot de passe oublié |
| Demandes et CRM | 2 | demande sans compte, avec et sans accord ; transmission notée avec accord, refusée sans | envoi réel au partenaire, retrait de l'accord, relances |
| Immobilier | 2, 3 | formulaire en six étapes, photo, modération, espace, recherche, fiche, contact | position sur la carte, refus motivé, « À la une » payante |
| Cession | 4 | demande avec confidentialité, pré-qualification, accord, pièce visible, accès fermé | création de la cession à l'écran (faite par l'API), contenu de la pièce, refus |
| Fournitures | 5 | panier, commande à la livraison, confirmation par l'équipe, annulation, stock rendu | paiement réel par carte, expédition, remboursement |
| Emploi | 6, candidat sur téléphone (390 px) | offre trouvée, candidature avec CV, CV lu par le recruteur, présélection vue par le candidat | création de l'offre à l'écran, CVthèque, crédits |
| Financement | 7 | simulateur vers dossier, pièce envoyée, pièce visible par l'équipe | justesse des taux, réponse d'une banque |
| Équipement | 7 | matériel au catalogue, devis demandé sans compte, demande au CRM | revente par un praticien, comparateur |
| Laboratoire | 8 | fiche publique, bon avec pièce, réception, étape suivie, bon fermé aux autres praticiens | empreintes 3D, messages, livraison |
| Actualités et équipe | 9 | connexion avec code de l'application, article publié puis corrigé, visible sans attendre | programmation à une date, images, codes de secours |
| Formation | 10 | information sur les coordonnées, inscription gratuite, inscrit vu par l'organisme, annulation, coordonnées retirées | paiement, liste d'attente, création à l'écran |
| Campus | 10, sur téléphone (390 px) | stage et événement ouverts depuis la page | création de l'événement à l'écran |
| Aménagement | 11 | fiche, projet avec accord, transmission par l'équipe, devis avec PDF lu par le praticien | plans joints, clôture |
| Travaux | 11 | demande sans compte et sans accord : ni coordonnées ni message chez le professionnel | devis de travaux, retrait de l'accord |

Jamais prouvé ici, par choix : un vrai paiement, un vrai e-mail, l'antivirus, les cartes Google. Le téléphone
n'est vérifié que dans les parcours 6 et 10 : largeur de 390 px simulée dans Chrome, rien ne dépasse de l'écran ; ni Safari, ni un vrai appareil.

Un parcours s'arrête aussitôt, en citant le message, si un champ est signalé en erreur ou si l'API refuse une écriture. Avant chaque clic,
il relit ce qui a été saisi : un site qui efface une saisie fait échouer le parcours (« Saisie perdue »).

En échec : page de l'exécution GitHub, pièce jointe « parcours » (une capture par page ouverte, le HTML de ses formulaires, journaux de l'API, du worker, du site
et de l'admin). Codes et jetons en sont retirés ; les données sont fictives.

Lancement à la main dans GitHub (« Run workflow ») : les champs « site » et « admin » essaient une branche avant sa fusion.

Sur un poste, avec une base **vide et réservée** (son nom doit contenir « e2e » ou « parcours »), Redis et OpenFGA :

```bash
export DATABASE_URL=postgresql://postgres@127.0.0.1:5432/wisal_parcours REDIS_URL=redis://127.0.0.1:6379/9 OPENFGA_API_URL=http://127.0.0.1:8080
node parcours/lancer.mjs --donnees   # API, worker et données seulement : ni site, ni admin, ni Chrome
SITE_DIR=../../wisal-front ADMIN_DIR=../../wisal-admin node parcours/lancer.mjs 1 2   # dépôts déjà construits (sortie « standalone »)
```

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
