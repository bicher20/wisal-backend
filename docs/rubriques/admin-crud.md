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
