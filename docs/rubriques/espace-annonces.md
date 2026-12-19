# Espace annonceur : supprimer, retirer, republier (19/12/2026)

Décisions de l'orchestrateur (benchmark Leboncoin, Avito, Indeed, Doctolib), mises en œuvre par l'agent ESPACE-ANNONCES.

## Benchmark (pratiques observées, sans reprise de texte)
- **Leboncoin / Avito** (« Mes annonces ») : chaque annonce a « Modifier », « Supprimer » (confirmation simple en une
  étape, sans saisie) ; le motif de refus de la modération est affiché sur l'annonce ; une annonce expirée se republie
  en un clic. Sur mobile : vignette compacte à gauche, actions sous l'annonce.
- **Indeed** (offres employeur) : une offre qui a reçu des candidatures se **ferme** (pause / fermeture) mais l'historique
  des candidats reste consultable ; la suppression pure est réservée aux offres sans candidat.
- **Doctolib** : ce qui touche à des personnes tierces (rendez-vous, paiements) ne disparaît jamais par une action de
  l'utilisateur ; on archive / annule, l'historique reste.

## Règle de suppression (API)
- Suppression **définitive** possible pour toute annonce de l'espace (Immo, Cession, Emploi), revente d'équipement,
  formation d'un organisme, **si rien n'y est lié** :
  - annonce : ni candidature (`job_applications`), ni demande d'accès au dossier (`access_requests`), ni commande de mise
    en avant **payée** (`promotion_orders.status = 'paid'`), ni paiement réel (mise en avant sponsorisée, paiement CMI
    `paid` ou `refunded` d'une commande). Depuis #56 (19/12, RELIQUATS-4), une commande non payée (en attente,
    abandonnée, refusée) ne bloque plus : elle est annulée à la suppression avec ses paiements en attente (un rappel
    tardif de la banque reçoit `FAILURE`, la pré-autorisation n'est pas capturée) ; nombre consigné dans l'audit
    (`cancelledOrders`). Ordre des verrous identique au rappel CMI (paiement → commande → annonce) ;
  - formation : ni inscription (`academy_registrations`), ni paiement d'inscription ;
  - revente d'équipement : aucun lien bloquant possible (contact par devis, sans commande ni paiement sur Wisal).
- Sinon **409** `LISTING_LINKED` / `COURSE_LINKED`, message en clair (« … a reçu des demandes d'accès au dossier : elle ne
  peut pas être supprimée, pour garder l'historique des personnes concernées. Vous pouvez la retirer … ») et
  `details.blockers`. Seul le **retrait** (archivage) reste possible.
- Droits : relation OpenFGA **`can_delete`** — `listing` : `owner` ; nouveau type `product` (`owner` = vendeur) ;
  nouveau type `course` (`admin from organization`, l'organisme propriétaire). Ni l'agence (admin d'organisation), ni les
  modérateurs, ni les super admins ne suppriment depuis l'espace. Tests dans `authz/model.fga.yaml`.
- Effets : transaction avec verrou de la ligne (une candidature / demande concurrente attend puis échoue au lieu d'être
  effacée en cascade), photos (lg/sm) et documents de data room effacés du stockage après validation, relations OpenFGA
  retirées par l'outbox, revalidation immédiate du site (fiche, recherche, plan du site ; `equip-products` /
  `academy-courses`), audit `listing.deleted` / `equip.resale_deleted` / `academy.course_deleted` (rubrique, titre,
  statut, nombre de fichiers). Les leads du CRM qui citaient l'annonce sont conservés (titre copié dans le lead).
- Migration `0044_espace_annonces_droits` : relations OpenFGA des reventes et formations existantes (un message d'outbox
  par objet ; écriture idempotente).

## Contrat d'API (ajouts)
| Route | Effet |
|---|---|
| `GET /api/immo|transfer/my-listings`, `GET /api/career/my-jobs` | + `deletable`, `blockers[]` (+ `canDelete` pour Emploi) |
| `DELETE /api/immo/my-listings/:id`, `/api/transfer/my-listings/:id`, `/api/career/my-jobs/:id` | suppression définitive (204, 403, 404, 409) |
| `POST …/my-listings/:id/republish`, `/api/career/my-jobs/:id/republish` | annonce retirée → nouvelle vérification (ou en ligne si annonceur de confiance) |
| `DELETE /api/transfer/my-listings/:id/photos/:photoId`, `POST …/photos/order` | photos d'une cession (comme Immo) |
| `GET /api/equip/my-resales` | + `deletable`, `blockers`, `photosCount`, catégorie |
| `GET|PATCH|DELETE /api/equip/my-resales/:id` | détail, modification (une revente en ligne modifiée repasse en vérification, badge « Vérifié » retiré), suppression |
| `POST /api/equip/my-resales/:id/archive|republish`, `DELETE …/photos/:photoId`, `POST …/photos/order` | retrait, republication (2 photos), photos |
| `GET /api/academy/manage/courses` | + `deletable`, `blockers` ; `DELETE /api/academy/manage/courses/:id` |
| `GET /api/transfer/listings/:slug` (annonceur) | + `ownerPrice` (prix réel même s'il est masqué au public) |

## Données d'exemple (`is_example`)
- Plan du site (toutes les sections), pages villes (décompte d'annonces) et pages tag : exemples exclus côté API.
- Site : `meta robots noindex, follow` sur toutes les fiches qui peuvent être des exemples (Immo, Cession, Emploi,
  Équipement, Formation, Campus, Laboratoires, Aménagement, Travaux, Fournitures, Actualités et guides) via
  `withExampleRobots` ; flux RSS Actualités et `llms-full.txt` sans exemples. Test de non-régression :
  `wisal-front/src/lib/__tests__/example-noindex.test.ts` (toute fiche qui affiche le badge « Exemple » doit poser
  noindex) et `tests/espace-annonces.test.ts` (plan du site, pages villes).

## Écrans (site, `/espace/...`) — choix d'interface à valider
- Nouveaux : **Mes cessions** (`/espace/cessions`, modification `/espace/cessions/:id`) et **Mes reventes**
  (`/espace/reventes`, `/espace/reventes/nouvelle`, `/espace/reventes/:id`). Entrées de menu affichées selon le profil
  (cessions : praticien et repreneur ; reventes : praticien).
- Une seule carte pour toutes les listes (« Mes annonces » Immo comprise) : vignette compacte à gauche sur mobile,
  statut + motif de refus, actions pleine largeur : Modifier / Corriger / Terminer, Voir / Aperçu, Prolonger,
  Retirer (confirmation en ligne), Republier (annonce retirée), Supprimer.
- « Supprimer » reste visible ; s'il est impossible, le clic **explique pourquoi** et propose « Retirer » (au moment de
  l'intention, sans encombrer la liste). Sinon confirmation en une étape (« Supprimer définitivement »).
- Pages de détail Emploi (recruteur) et Formation (organisme) : même bouton « Supprimer » (composant `DeleteControl`).
- Cession : la création reste le parcours « Céder mon cabinet » (un conseiller prépare l'annonce anonyme) ; l'espace
  permet de corriger titre, description, ville, quartier, prix (et son affichage), CA, fauteuils, ancienneté, photos.
- Revente : formulaire en deux temps sur une page (description → brouillon, puis photos et envoi).
- Libellés : dictionnaire éditable, groupe « Espace personnel : mes annonces » (`content.registry.espace.ts`, repli du
  site `wisal-front/src/lib/espace/my-ads-texts.ts`).

## Demandes d'accès au dossier (cédant) et liens entrants
- Écran `/espace/cessions/demandes` (filtre `?annonce=<id>`) : demandes déjà pré-qualifiées par l'équipe Wisal sur toutes
  les cessions du cédant (`GET /api/transfer/my-access-requests`) ; « Ouvrir le dossier » / « Refuser » (route existante
  `POST /api/transfer/my-listings/:id/access-requests/:requestId`) ; « À traiter » d'abord ; lien vers la data room
  une fois le dossier ouvert. Accès depuis « Mes cessions » (bandeau « N à traiter » et lien par annonce).
  Benchmark : BizBuySell / BizQuest (le vendeur approuve chaque acheteur signataire du NDA).
- Notifications : demande pré-qualifiée → `/espace/cessions/demandes?annonce=<id>` ; modération et contacts →
  `/espace/annonces?annonce=` (Immo), `/espace/cessions?annonce=` (Cession), `/espace/career/offres/<id>` (Emploi) ;
  vérification d'une revente → `/espace/reventes?annonce=<id>`. Brouillon de cession abandonné → `/espace/cessions/<id>`
  (l'ancien lien `/transfer/publier` n'existe pas).
- `?annonce=<id>` : carte mise en évidence et amenée à l'écran ; `?promouvoir=<id>` (rappel de fin de mise en avant,
  `/espace/cessions` pour une cession) : idem + choix de formule « À la une » ouvert.

## Questions
- ~~Le seuil « commande de mise en avant » bloque la suppression même si la commande n'a jamais été payée~~ : tranché
  (#56) — seule une commande payée bloque.
- Les leads « contact » d'une annonce ne bloquent pas la suppression (comme Leboncoin : la messagerie garde l'échange).
