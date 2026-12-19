# Admin : l'équipe Wisal gère les contenus de A à Z sans code (agent ADMIN-CRUD, 18/12/2026)

Exigence de Marouane : l'équipe Wisal doit pouvoir intervenir sur toutes les rubriques depuis l'admin, sans jamais avoir besoin de code ni de SQL.

## Ce qui est livré

API `/api/admin/content` (module `src/modules/admin-content`) et écrans admin (Immobilier, Cession, Emploi et Campus, Formation, Corbeille, Pages CMS) :

| Action | Annonces Immobilier, Cession, Emploi (offres, stages, premiers emplois) | Formations |
|---|---|---|
| Lister, rechercher (titre, ville, email de l'annonceur, identifiant), filtrer (statut, transaction, type, niveau) | `GET /listings` (total exact, pagination) | `GET /courses` |
| Voir (fiche complète, photos, effets d'une suppression) | `GET /listings/:id` | `GET /courses/:id` (sessions) |
| Créer au nom d'un compte / d'un organisme | `POST /listings` (`ownerId`, `organizationId`, champs de la rubrique) | `POST /courses` (`organizationId` ou Wisal) |
| Modifier tous les champs (texte, prix, détails, position) | `PATCH /listings/:id` | `PATCH /courses/:id`, sessions `POST /courses/:id/sessions`, `PATCH /sessions/:id`, `POST /sessions/:id/cancel` |
| Photos (ajout, suppression, ordre) | `POST/DELETE /listings/:id/photos…` | — (pas de photo de formation) |
| Publier, retirer du site, demander une correction (motif), archiver | `POST /listings/:id/status` | `POST /courses/:id/status` |
| Supprimer → corbeille 30 jours | `DELETE /listings/:id` | `DELETE /courses/:id` |
| Restaurer | `POST /listings/:id/restore` ou `POST /trash/:id/restore` | idem |
| Suppression définitive (super admin) | `DELETE /trash/:id` | idem |
| Actions groupées (100 au plus) | `POST /listings/bulk` | `POST /courses/bulk` |
| Export CSV (filtres appliqués, 5 000 lignes, protégé contre les formules) | `GET /listings/export.csv` | `GET /courses/export.csv` |
| Historique avant/après | `GET /history?targetType=listing&targetId=` | `targetType=academy_course` |

Pages CMS (articles, guides, pages ville…) : `DELETE /pages/:id` (corbeille ; les pages légales ne se suppriment pas) et `POST /pages/:id/restore`.
Comptes et structures pour « au nom de » : `GET /owners?q=` (clients seulement, avec leurs structures), `GET /organizations?type=`.

## Règles

- Droits OpenFGA : `can_manage_content` (modération ou rédaction) sur toutes les routes ; `can_purge_content` (super admin) pour la suppression définitive. Commerciaux, responsables des notifications et clients : 403.
- Mêmes schémas Zod stricts que l'annonceur (`createImmoSchema`, `createTransferSchema`, `createJobSchema`, `createCourseSchema`…) : aucune règle métier contournée.
- Comptes autorisés comme pour le site : Immobilier = praticien, agence, propriétaire ; Cession = praticien (cession) ou repreneur (recherche) ; Emploi = structure qui recrute ; Formation = organisme de formation (ou Wisal).
- Position : coordonnées acceptées seulement avec la confirmation explicite de l'épingle (`locationConfirmed`) ; seul le place_id Google est conservé ; le site n'affiche que la position arrondie.
- Publication par l'équipe : photo obligatoire pour Immobilier et Cession ; session à venir obligatoire pour une formation datée ; lien d'accès pour un e-learning. Une modification par l'équipe ne renvoie pas l'annonce en modération.
- Chaque action est journalisée (`audit_logs`, `meta.byStaff`, `before`/`after` limités aux champs modifiés) ; l'annonceur ou l'organisme est notifié (publication, retrait, correction, archivage).
- Revalidation immédiate du site (mécanisme existant : file `site` du worker) : étiquettes des annonces et `academy-courses`, `academy-course-<slug>`, `sitemap`.
- Corbeille (`content_trash`) : le contenu est retiré du site (statut archivé) et restauré dans son statut d'origine ; une annonce publiée restaurée repart pour 60 jours. Purge quotidienne à 3 h 30 (Africa/Casablanca) après 30 jours. Un contenu lié à un paiement (mise en avant payée, inscription payée en ligne) n'est jamais purgé (comptabilité) : il reste archivé dans la corbeille.
- Suppression définitive : cascade des photos (fichiers effacés), favoris, candidatures, demandes d'accès, mises en avant, sessions et inscriptions ; journalisée (`*.purged`, avec le décompte).

## Choix d'interface (benchmark : back-offices de Shopify, WordPress, Strapi, Leboncoin Pro)

- Liste + tiroir latéral d'édition (onglets Fiche, Photos, Publication, Historique), comme le reste de l'admin.
- Création en deux temps (fiche → photos → publier), comme Shopify / WordPress : le brouillon existe dès l'enregistrement.
- Corbeille 30 jours commune (WordPress, Google Drive) plutôt qu'une suppression immédiate ; suppression définitive séparée et réservée au super admin.
- Actions groupées par cases à cocher (Shopify, WordPress) ; export CSV « ce que je vois » (filtres appliqués).

## Limites connues

- Position : saisie latitude/longitude + lien de vérification sur une carte OpenStreetMap ; une carte à épingle déplaçable dans l'admin viendra avec la couche MapProvider du site.
- Une formation proposée par Wisal (sans organisme) : ses sessions ne sont gérables que par un membre « rédaction » (règle existante `canManageCourse`).
- Les listes de valeurs (types, métiers, spécialités) seront remplacées par les sélecteurs de la taxonomie (catégories et tags) à la fusion de `feat/tags`.

---

# ADMIN-CRUD-2 (19/12/2026) : les trous restants comblés, sur le même socle

Même module (`src/modules/admin-content`), même corbeille (`content_trash`, 30 jours, purge planifiée), même journal avant/après (`meta.byStaff`), mêmes composants admin (liste + tiroir à onglets Fiche / Photos / Publication / Historique, création en deux temps, actions groupées, export CSV « ce que je vois » ou lignes cochées). Aucune nouvelle table ni migration.

## Ce qui est livré

| Trou | API | Admin |
|---|---|---|
| **Aménagement / Travaux — fiches pros** | `GET/POST /api/admin/content/pros`, `GET/PATCH/DELETE /pros/:id`, `POST /pros/:id/status` (publier, retirer, corriger, suspendre), `POST/DELETE /pros/:id/photos…`, `POST /pros/:id/photos/order`, `POST /pros/:id/restore`, `POST /pros/bulk`, `GET /pros/export.csv` | Aménagement et travaux › « Fiches (gérer) » |
| **Comptes clients** | `GET/POST /api/admin/accounts/users`, `GET/PATCH /users/:id`, `POST /users/:id/status`, `POST /users/:id/invite`, `POST /users/:id/erase` (super admin), `GET /users/:id/history`, `GET /users/export.csv` | Utilisateurs › « Comptes clients » |
| **Structures** | `GET/POST /api/admin/accounts/organizations`, `GET/PATCH /organizations/:id`, `PUT /organizations/:id/members`, `DELETE /organizations/:id/members/:userId`, `GET /organizations/export.csv` | Utilisateurs › « Structures » |
| **Équipement** | `POST /api/admin/equip/resales` (au nom d'un praticien), `POST /resales/:id/submit`, `DELETE /products/:id` (corbeille), `POST /products/:id/restore` ; liste `?trash=only` | Équipement › Produits : « Revente au nom d'un praticien », « Corbeille » |
| **Fournitures** | `DELETE /api/admin/supply/products/:id` = corbeille (plus de suppression définitive), `POST /products/:id/restore` ; liste `?trash=only` | Fournitures › Produits : « Mettre à la corbeille », vue « Corbeille » |
| **Campus — événements** | `DELETE /api/admin/campus/events/:id` = corbeille, `POST /events/:id/restore` | Emploi et Campus › Événements |
| **Exports et actions groupées** | `/api/admin/ops` : `leads/export.csv`, `leads/bulk` (attribuer, changer d'étape), `supply-orders/export.csv`, `supply-orders/bulk` (statut), `academy-registrations` (+ `export.csv`, `bulk` : confirmer, présent, absent, annuler), `job-applications` (+ `export.csv`), `payments/export.csv` | CRM › Toutes les demandes ; Fournitures › Commandes ; Formation › Inscriptions ; Emploi et Campus › Candidatures ; Paiements |
| **Journal global** | `GET /api/admin/journal` (filtres action, type, cible, auteur, période, « équipe seulement ») | Journal d'audit › « Journal de l'équipe » |
| **Carte à épingle** | (règle existante `locationConfirmed` + `placeId`) | Fiche d'annonce › Adresse et position : carte Google ou carte Wisal, recherche `/api/geo`, « Confirmer la position » |

## Droits (OpenFGA, modèle publié au démarrage)

- `can_manage_content` (modération ou rédaction) : fiches pros, corbeille commune, historique.
- **Nouvelles relations** : `can_manage_accounts` = modération (comptes clients et structures) ; `can_erase_accounts` = super admin (effacement) ; `can_view_audit` = modération (journal filtré).
- Exports et actions groupées : relation du domaine (`can_manage_leads` CRM, `can_manage_orders` commandes et paiements, `can_moderate` inscriptions, `can_supervise_career` candidatures). Catalogues : `can_manage_catalog`. Campus : `can_edit_content`.
- Tests : anonyme 401, client 403, rôle insuffisant 403 sur chaque nouvelle route ; corps Zod `.strict()` (un mot de passe ou un statut glissé dans le corps est refusé) — `tests/admin-crud-2.test.ts`.

## Règles

- **Création d'un compte au nom d'un client** : mot de passe aléatoire jamais communiqué ; e-mail d'invitation avec un code (10 min) et un lien vers « mot de passe oublié » prérempli (nouveau code possible). L'équipe ne choisit ni ne voit jamais de mot de passe. Modèle modifiable « account_invite » (Contenus › Emails automatiques). E-mail classé **critique à code** (jamais reporté par le plafond Resend, jamais stocké pour renvoi). Structure créée en même temps pour les comptes qui en ont une (praticien → cabinet, agence…).
- **Modification d'un compte** : changement d'adresse → sessions fermées et client prévenu dans son espace ; l'adresse reste unique ; les comptes de l'équipe sont exclus (écran Équipe, super admin).
- **Droit à l'effacement (loi 09-08)** : même anonymisation que le libre-service (`anonymizeUser`), refusée si le compte possède une structure avec d'autres membres (transférer d'abord la propriété) ; confirmation par recopie de l'adresse + motif obligatoire ; journal `account.deleted` avec `byStaff`.
- **Structures** : transfert de propriété (l'ancien propriétaire devient administrateur), ajout de membres existants, retrait (jamais le propriétaire) ; droits OpenFGA suivis par l'outbox.
- **Fiches pros** : une modification par l'équipe ne renvoie pas en modération ; à la corbeille la fiche est « suspendue » (le pro ne peut pas la renvoyer) ; purge refusée si des demandes de projet ont été transmises (historique des leads).
- **Revente au nom d'un praticien** : réservée aux praticiens ; brouillon → 2 photos → vérification (la vérification « Vérifié par Wisal » reste à la modération).
- **Fournitures** : un produit présent dans des commandes n'est jamais purgé (reste archivé dans la corbeille). **Campus** : l'événement à la corbeille disparaît du site, restauré au même statut.
- **Exports** : 5 000 lignes au plus, protégés contre les formules, chaque export tracé (filtres, jamais les données) ; candidatures sans lettre, CV ni note du recruteur ; paiements sans identifiant bancaire.
- **Journal de l'équipe** : sans adresse IP ; e-mails, téléphones, codes, notes, messages, adresses masqués (« [masqué] ») à toute profondeur ; actions de sécurité (`auth.`, `mfa.`, `staff.`, `role.`, `session.`, `payment(s).`, `settings.`) réservées au journal complet du super admin ; un client auteur est affiché « Client ».
- **Carte** : couche fournisseur reprise du site (Google tant que le quota gratuit le permet, sinon carte Wisal) ; la position proposée par Google sert seulement à centrer ; rien n'est enregistré sans « Confirmer la position » ; seuls la position confirmée et le `place_id` sont envoyés. CSP de l'admin élargie aux tuiles (`tiles.<domaine>` déduit de l'API ou `NEXT_PUBLIC_TILES_URL`) et à Google Maps (connexions et images ; aucun script ajouté, chargé via le nonce).

## Choix d'interface (benchmark Shopify, WordPress, Strapi, Stripe Dashboard)

- Comptes : fiche à onglets Fiche / Structures / Accès / Historique (Shopify Clients, Stripe Customers) ; invitation au lieu d'un mot de passe saisi (Shopify « Envoyer une invitation de compte », WordPress « envoyer une notification »).
- Effacement : action rouge séparée, confirmation par recopie (GitHub, Stripe pour les suppressions irréversibles).
- Export « sélection ou filtres » sur un seul bouton dont le libellé change (Shopify « Exporter : page actuelle / sélection / tous »).
- Actions groupées par cases à cocher avec bilan « traités / refusés » (WordPress).
- Carte : recherche + épingle déplaçable + confirmation explicite (même parcours que le dépôt d'annonce du site, Airbnb hôtes).

## Limites et questions

- **Question** : un compte créé par l'équipe n'a pas coché les CGU ; l'invitation indique qu'utiliser le compte vaut acceptation. À valider par le conseil juridique (loi 09-08) — option plus prudente : demander l'acceptation à la première connexion.
- Pointage groupé des inscriptions : seulement sur les formations que l'équipe organise (règle existante `canManageCourse`) ; ailleurs la décision reste à l'organisme (refus ligne par ligne, message explicite).
- Candidatures : lecture et export seulement (les décisions appartiennent au recruteur). Paiements : export seulement (le remboursement reste unitaire, super admin, avec note).
- Changement de type d'une structure possible (correction de saisie) : il ne migre pas les contenus déjà rattachés.
