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
| `attendus.mjs` | liste des parcours et de leurs étapes ; un parcours absent, en trop, vide ou arrêté trop tôt est un échec |
| `navigateur.mjs` | gestes communs : attendre un état, jamais un délai fixe |
| `gestes.mjs` | clic, relecture des saisies, attente d'une page : sans Chrome, essayés dans `tests/parcours-navigateur.test.ts` |
| `accords.mjs` | l'API et le site proposent-ils l'accord nommé ? Lu dans le contrat et dans le code, jamais déduit d'une erreur |
| `1-compte.mjs`, `2-demande.mjs`… | un parcours par fichier, joué dans l'ordre des numéros : exporter `nom` et `parcours()` |

### Ce que les parcours prouvent, rubrique par rubrique

« API » : vérifié par une réponse de l'API, pas à l'écran.

| Rubrique | Parcours | Prouvé dans Chrome | Pas prouvé |
|---|---|---|---|
| Comptes | 1 | inscription par code, connexion, déconnexion, espace fermé ensuite | envoi réel de l'e-mail, connexion Google, mot de passe oublié |
| Demandes et CRM | 2 | demande sans compte, avec et sans accord ; transmission notée avec accord, refusée sans (écran et API) | envoi réel au partenaire, retrait de l'accord, relances |
| Immobilier | 2, 3 | formulaire en six étapes, photo, modération, espace, recherche, fiche, contact | position sur la carte, refus motivé, « À la une » payante |
| Cession | 4 | demande avec confidentialité, pré-qualification, accord, pièce visible, accès fermé | création de la cession à l'écran (faite par l'API), contenu de la pièce, refus |
| Fournitures | 5 | panier, commande à la livraison, confirmation par l'équipe, annulation ; stock affiché dans l'admin : 49 après la commande, 50 après l'annulation. API : montants (80 et 30 MAD) et mode de paiement | paiement réel par carte, expédition, remboursement |
| Emploi | 6, candidat sur téléphone (390 px) | offre trouvée, candidature avec CV, CV téléchargé par le recruteur et identique à l'envoi, présélection vue par le candidat | affichage du CV, création de l'offre à l'écran, CVthèque, crédits |
| Financement | 7 | dossier ouvert depuis le simulateur, pièce envoyée, nom de la pièce visible par l'équipe | montant et durée repris du simulateur, ouverture de la pièce, justesse des taux, réponse d'une banque |
| Équipement | 7 | matériel au catalogue, devis demandé sans compte, demande au CRM | revente par un praticien, comparateur |
| Laboratoire | 8 | fiche publique, bon avec pièce, réception, étape suivie ; bon « introuvable » pour un autre praticien connecté (écran et API) | ouverture de la pièce, empreintes 3D, messages, livraison |
| Actualités et équipe | 9 | connexion avec code de l'application, article publié puis corrigé, correction visible avant que le renouvellement normal du cache (une minute) ait pu la montrer | programmation à une date, images, codes de secours |
| Formation | 10 | information sur les coordonnées, inscription gratuite, inscrit vu par l'organisme, annulation, coordonnées retirées | paiement, liste d'attente, création à l'écran |
| Campus | 10, sur téléphone (390 px) | stage et événement ouverts depuis la page | création de l'événement à l'écran |
| Aménagement | 11 | lien de la fiche vers le projet, accord, transmission par l'équipe, coordonnées lues par le professionnel, devis lu par le praticien, présence de son PDF | ouverture du PDF, plans joints, clôture |
| Travaux | 11 | lien de la fiche vers la demande, sans compte et sans accord : le professionnel voit la ville, ni coordonnées ni message (écran et API) | détail du besoin affiché, devis de travaux, retrait de l'accord |

Jamais prouvé ici, par choix : un vrai paiement, un vrai e-mail, l'antivirus, les cartes Google. Le téléphone
n'est vérifié que dans les parcours 6 et 10 : largeur de 390 px simulée dans Chrome, rien ne dépasse de l'écran ; ni Safari, ni un vrai appareil.

Un parcours s'arrête aussitôt, en citant le message, si un champ est signalé en erreur ou si l'API refuse une écriture. Avant chaque clic,
il relit ce qui a été saisi : un site qui efface une saisie, même en recréant son formulaire, fait échouer le parcours (« Saisie perdue »).
Une erreur JavaScript de la page est notée dans le journal, mais n'arrête aucun parcours.

**Clic.** L'élément est cherché de nouveau à chaque essai, puis cliqué une seule fois, quand il est visible, immobile, que son
ouverture est finie et que rien ne le recouvre. En échec, le message dit pourquoi : caché, désactivé, instable, retiré de la page, recouvert par tel élément, page figée.

**Effet d'un clic.** Tout clic qui écrit donne la requête qu'il doit faire partir (`envoie`). Sinon le parcours échoue en dix secondes, avec les
autres écritures parties et les messages vus, même effacés depuis. Un clic n'est jamais rejoué. Pour une bulle ou fenêtre de confirmation :
`confirmer(page, question, bouton, requête)`.

**Accord nommé.** Seule étape qui peut être remplacée par un avertissement : l'API exige un accord par partenaire (parcours 2) ou par
professionnel (parcours 11) et le code du site n'en contient aucune trace. Dès que le site le propose, une panne est un échec.

**Réseau.** Le lanceur refuse toute adresse (site, API, admin, base, Redis, OpenFGA) qui n'est pas sur la machine, avant la moindre écriture.
Chrome ne joint que le site, l'admin et l'API du passage : tout le reste part vers un relais fermé. Au départ, il doit échouer à ouvrir
OpenFGA, qui répond pourtant sur la même machine ; sinon rien n'est joué.

En échec : page de l'exécution GitHub, pièce jointe « parcours » (une capture par page ouverte, le HTML de ses formulaires, journaux de l'API, du worker, du site
et de l'admin). Codes, jetons, cookies, mots de passe et clés en sont retirés (`masquer`) ; les données sont fictives. Les captures d'écran ne sont pas masquées.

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
