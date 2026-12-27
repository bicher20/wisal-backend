# Parcours e2e Wisal (navigateur)

Scripts Puppeteer qui parcourent le site, l'espace connecté et l'admin contre un environnement complet
(API + worker, site, admin, PostgreSQL, Redis, OpenFGA). Ils étaient dans `/home/claude/tools` ; ce dossier
est désormais la source (`/home/claude/tools` est un lien symbolique vers lui sur la machine de développement).

## Parcours de la CI

`parcours/` contient les parcours essentiels joués par `.github/workflows/parcours.yml`, sur une base vide : dans la CI de l'API (job « parcours », exigé pour fusionner), et dans celles du site et de l'admin. Les
autres scripts de ce dossier restent lancés à la main.

| Fichier | Rôle |
|---|---|
| `lancer.mjs` | démarre tout, joue les parcours dans l'ordre, arrête tout ; code de sortie 1 au moindre échec |
| `pile.mjs` | base migrée, droits OpenFGA, API, worker, site, admin ; secrets tirés au hasard ; journaux masqués |
| `donnees.mjs` | comptes et annonces créés par l'API ; seul le premier membre de l'équipe vient de `admin:create` |
| `attendus.mjs` | liste des parcours et de leurs étapes ; un parcours absent, en trop, vide ou arrêté trop tôt est un échec |
| `navigateur.mjs` | gestes communs : attendre un état, jamais un délai fixe |
| `gestes.mjs` | clic, relecture des saisies, attente d'une page : sans Chrome, essayés dans `tests/parcours-navigateur.test.ts` |
| `amenagement.mjs` | formulaire d'aménagement ou de travaux, commun aux parcours 11 et 13 : en quatre étapes, ou d'un seul tenant avant le 27/12/2026 |
| `conditions.mjs` | signale, dans les PR de l'API, une partie encore facultative alors que l'API et le site ont la fonction |
| `accords.mjs` | l'API et le site (ou l'admin) ont-ils l'accord nommé, les invitations, le choix du partenaire, le projet de cabinet, la proposition retenue ? Lu dans le contrat et dans le code, jamais déduit d'une erreur |
| `1-compte.mjs`, `2-demande.mjs`… | un parcours par fichier, joué dans l'ordre des numéros : exporter `nom` et `parcours()` |

### Ce que les parcours prouvent, rubrique par rubrique

« API » : vérifié par une réponse de l'API, pas à l'écran.

| Rubrique | Parcours | Prouvé dans Chrome | Pas prouvé |
|---|---|---|---|
| Comptes | 1 | inscription par code, connexion, déconnexion, espace fermé ensuite | envoi réel de l'e-mail, connexion Google, mot de passe oublié |
| Demandes et CRM | 2 | demande sans compte, avec et sans accord ; transmission notée avec accord, refusée sans (écran et API) | envoi réel au partenaire, retrait de l'accord, relances |
| Immobilier | 2, 3 | formulaire en six étapes, photo, modération, espace, recherche, fiche, contact | position sur la carte, refus motivé, « À la une » payante |
| Cession | 4 | demande avec confidentialité, pré-qualification, accord, pièce visible, accès fermé | création de la cession à l'écran (faite par l'API), contenu de la pièce, refus |
| Fournitures | 5 | panier, numéro refusé et personne amenée au champ, commande à la livraison, confirmation par l'équipe, annulation ; stock affiché dans l'admin : 49 après la commande, 50 après l'annulation. API : montants (80 et 30 MAD), mode de paiement, et confirmation par l'équipe (acceptée ; à l'écran, seul le message de l'admin le dit) | paiement réel par carte, expédition, remboursement |
| Emploi | 6, candidat sur téléphone (390 px) | offre trouvée, candidature avec CV, CV téléchargé par le recruteur et identique à l'envoi, présélection vue par le candidat | affichage du CV, création de l'offre à l'écran, CVthèque, crédits |
| Financement | 7 | dossier ouvert depuis le simulateur, pièce envoyée, nom de la pièce visible par l'équipe | montant et durée repris du simulateur, ouverture de la pièce, justesse des taux, réponse d'une banque |
| Équipement | 7 | matériel au catalogue, devis demandé sans compte, demande au CRM | revente par un praticien, comparateur |
| Laboratoire | 8 | fiche publique, bon avec pièce, réception, étape suivie ; bon « introuvable » pour un autre praticien connecté (écran et API) | ouverture de la pièce, empreintes 3D, messages, livraison |
| Actualités et équipe | 9 | connexion avec code de l'application, article publié puis corrigé, correction visible avant que le renouvellement normal du cache (une minute) ait pu la montrer | programmation à une date, images, codes de secours |
| Formation | 10 | information sur les coordonnées, inscription gratuite, inscrit vu par l'organisme, annulation, coordonnées retirées | paiement, liste d'attente, création à l'écran |
| Campus | 10, sur téléphone (390 px) | stage et événement ouverts depuis la page | création de l'événement à l'écran |
| Aménagement | 11 | lien de la fiche vers le projet, récapitulatif avant l'envoi, transmission par l'équipe, coordonnées lues par le professionnel, devis lu par le praticien, présence de son PDF | ouverture du PDF, plans joints, clôture |
| Travaux | 11 | lien de la fiche vers la demande, sans compte et sans accord : le professionnel voit la ville, ni coordonnées ni message (écran et API) | détail du besoin affiché, retrait de l'accord |
| Projet de cabinet | 13, sur téléphone (390 px) | début sans compte, inscription sans nom de structure, saisie reprise ; annonce ajoutée depuis sa fiche ; demande d'aménagement préremplie (ville, surface) et rattachée ; étape « En cours », historique ; étape réglée puis rouverte ; « introuvable » pour un autre compte (écran et API) | partage avec une structure, notes et dates, simulation gardée, rattachement d'une démarche existante, autres formulaires |

**Joué selon les versions.** Ces parties sont jouées dès que l'API et le site (ou l'admin) ont la fonction ; d'ici là, le journal les dit « en attente ». Une fois
la fonction dans leur `main`, la mettre à `exige: true` dans `accords.mjs`, une application à la fois : elle est alors obligatoire, quoi que contienne le
code. Oubli : le job « contrat » des PR de l'API avertit, puis échoue quand plus aucune fonction n'est attendue et que `ECHEANCE` (`attendus.mjs`) est passée.

| Fonction attendue | Parcours | Ce qui sera vérifié |
|---|---|---|
| Accord par partenaire nommé | 2 | une case décochée par partenaire, avec la phrase exacte de l'API, seule celle du partenaire choisi cochée ; transmission à un autre partenaire refusée (API) ; accord retiré par le lien de l'e-mail, qui ne montre pas la personne, et dans l'espace, transmission ensuite refusée (API) ; partenaire renommé pendant la lecture : rien n'est envoyé, case décochée avec la nouvelle phrase, puis demande acceptée |
| Partenaire choisi dans l'admin | 2 | partenaire créé dans CRM → Partenaires ; sans accord, « Ajouter » bloqué et raison affichée ; avec accord, le partenaire non accepté est visible, bloqué, et un clic ne le choisit pas ; après chaque retrait, plus choisissable. L'API refuse aussi l'appel direct |
| Accord par professionnel nommé | 11 | case du professionnel proposée et laissée vide ; ni e-mail ni message chez le professionnel avant l'accord (écran et API) ; accord donné dans l'espace, coordonnées alors lues |
| Projet de cabinet | 13 | tout le parcours |
| Proposition retenue par le client | 11 | devis de travaux relu puis retenu sans accord ; ni coordonnées ni message chez le professionnel ensuite (écran et API) ; choix lu par l'équipe dans la fiche du CRM |
| Invitation dans une structure | 12 | invitation envoyée et en attente, lien de l'e-mail, refus pour un autre compte, connexion, acceptation, nouveau membre vu par le responsable |

Jamais prouvé ici, par choix : un vrai paiement, un vrai e-mail, l'antivirus, les cartes Google. Le téléphone
n'est vérifié que dans les parcours 6, 10 et 13 : largeur de 390 px simulée dans Chrome, rien ne dépasse de l'écran ; ni Safari, ni un vrai appareil.

Un parcours échoue, en citant le message, si l'API refuse une écriture (400 et plus, ou aucune réponse), sauf refus annoncé par le parcours. Le refus
compte même si l'écran annonce une réussite ou si un autre clic a suivi : il est relu à chaque attente, à chaque étape et à la fin. Seule exception,
un jeton de session périmé que le site renouvelle puis renvoie. Une lecture (GET) refusée est seulement notée au journal. Il s'arrête aussi pendant
une attente quand un champ reste signalé en erreur. Avant chaque clic,
il relit ce qui a été saisi : un site qui efface une saisie, même en recréant son formulaire, fait échouer le parcours (« Saisie perdue »).
Une erreur JavaScript de la page est notée dans le journal, mais n'arrête aucun parcours.

**Clic.** L'élément est cherché de nouveau à chaque essai, puis cliqué une seule fois, quand il est visible, immobile, que son
ouverture est finie et que rien ne le recouvre. En échec, le message dit pourquoi : caché, désactivé, instable, retiré de la page, recouvert par tel élément, page figée.

**Effet d'un clic.** Tout clic qui écrit donne la requête qu'il doit faire partir (`envoie`) : une seule fois, et acceptée par l'API. Si elle ne part
pas en dix secondes, le parcours échoue avec les autres écritures parties et les messages vus, même effacés depuis. Même adresse et même contenu partis deux fois : échec. Un
bouton désactivé, recouvert ou en mouvement plus de trois secondes, ou encore occupé trois secondes après la réponse, donne un avertissement. Un clic n'est jamais rejoué. Pour une bulle ou fenêtre de confirmation :
`confirmer(page, question, bouton, requête)`.

**Accord nommé.** Seule sorte d'étape qui peut être remplacée par un avertissement : l'API exige un accord par partenaire (parcours 2) ou par
professionnel (parcours 11) et le code du site n'en contient aucune trace. Dès que le site le propose, une panne est un échec.

**Réseau.** Le lanceur refuse toute adresse (site, API, admin, base, Redis, OpenFGA) qui n'est pas sur la machine, avant la moindre écriture.
Chrome ne joint que le site, l'admin et l'API du passage : tout le reste part vers un relais fermé. Au départ, il doit échouer à ouvrir
OpenFGA, qui répond pourtant sur la même machine ; sinon rien n'est joué. Un port déjà pris arrête tout avant le lancement, et l'API qui répond doit
prouver qu'elle connaît le jeton tiré au hasard pour ce passage. Aucun renvoi vers une autre adresse n'est suivi.

En échec : page de l'exécution GitHub, pièce jointe « parcours » (une capture par page ouverte, le HTML de ses formulaires, journaux de l'API, du worker, du site
et de l'admin). Codes, jetons, cookies, mots de passe et clés en sont retirés (`masquer`) ; les données sont fictives. Les captures d'écran ne sont pas masquées.

### Dans la CI du site et de l'admin

Un changement du site ou de l'admin est essayé dans sa propre PR, avec l'API et l'autre application de `main`. Job à ajouter sous `jobs:` de leur
`.github/workflows/ci.yml`. Site :

```yaml
  parcours:
    # Parcours de bout en bout, dans Chrome (wisal-backend, e2e/README.md) : ce commit du site, API et admin de main
    uses: bicher20/wisal-backend/.github/workflows/parcours.yml@main
    permissions:
      contents: read
    with:
      site: ${{ github.sha }}
```

Admin :

```yaml
  parcours:
    # Parcours de bout en bout, dans Chrome (wisal-backend, e2e/README.md) : ce commit de l'admin, API et site de main
    uses: bicher20/wisal-backend/.github/workflows/parcours.yml@main
    permissions:
      contents: read
    with:
      admin: ${{ github.sha }}
```

- Le contrôle s'appelle « parcours / chrome » : c'est ce nom qu'une règle de fusion doit exiger.
- Seulement avec les évènements `pull_request`, `push` et `workflow_dispatch`. `pull_request_target` et `workflow_run` sont refusés : ils donneraient les droits du
  dépôt au code d'un fork. Ne rien ajouter : ni `secrets`, ni droit d'écriture, ni `runs-on`.
- **Un texte suivi par un parcours change** : d'abord une PR de l'API qui accepte les deux textes (`appuyer(page, ['Ancien', 'Nouveau'])`, de même pour `attendreTexte`
  et `trouver`), puis la PR du site ou de l'admin, enfin le retrait de l'ancien. Dans un autre ordre, chaque PR attend l'autre.

Lancement à la main dans GitHub (« Run workflow » du workflow « Parcours ») : les champs « api », « site » et « admin » essaient des branches ensemble, avant leur fusion.

Sur un poste, avec une base **vide et réservée** (son nom doit contenir « e2e » ou « parcours »), Redis et OpenFGA. Les ports du site, de l'API et de
l'admin doivent être libres (3000, 4000 et 3200, ou ceux de `SITE`, `API` et `ADMIN_URL`) : arrêter d'abord une installation locale qui les occupe. Le
site et l'admin gardent l'adresse de l'API choisie à leur construction :

```bash
export DATABASE_URL=postgresql://postgres@127.0.0.1:5432/wisal_parcours REDIS_URL=redis://127.0.0.1:6379/9 OPENFGA_API_URL=http://127.0.0.1:8080
node parcours/lancer.mjs --donnees   # API, worker et données seulement : ni site, ni admin, ni Chrome
SITE_DIR=../../wisal-front ADMIN_DIR=../../wisal-admin node parcours/lancer.mjs 1 2   # dépôts déjà construits (sortie « standalone »)
```

Mesures de performance (API, base) : voir `mesures/README.md`.

Pannes (`pannes/`), en root dans un conteneur Linux jetable avec PostgreSQL 16, PostGIS, Redis, OpenFGA, qpdf, après `npm run build` : `node e2e/pannes/pannes.mjs [scénario…]` (services arrêtés, tués, figés, API et worker tués, réseau, messagerie, antivirus, disque, table verrouillée, charge), `node e2e/pannes/pdf.mjs` (PDF piégés et mémoire), `node e2e/pannes/migrations.mjs`. Code de sortie 1 au moindre écart ; aucun service extérieur.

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
