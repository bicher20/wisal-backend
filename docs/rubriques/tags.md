# Tags communs et catégories (taxonomie)

Décisions : `docs/00-decisions.md` (18/12/2026 — Tags communs ; Catégories et sous-catégories gérées sans code).

## Benchmark (pratiques retenues)

| Plateforme | Pratique observée | Repris dans Wisal |
| --- | --- | --- |
| LinkedIn (compétences) | Référentiel unique de compétences ; l'utilisateur choisit dans une liste, ne crée pas ; offres et profils partagent les mêmes compétences, ce qui permet le rapprochement « Vous avez X compétences en commun ». | Facette `skill` ; sélection dans la liste pour les utilisateurs ; « Offres pour vous » classées par tags communs. |
| Indeed, Welcome to the Jungle | Filtres à facettes cumulables ; alertes reprenant les filtres. | `?tag=` (OU dans une facette, ET entre facettes) ; les alertes Emploi enregistrent `tag`. |
| Doctolib | Spécialités fixes gérées par la plateforme, pages par spécialité. | Facette `specialty` gérée par l'équipe ; pages `/tags/<slug>`. |
| Stack Overflow, Discourse | Synonymes de tags et fusion par les modérateurs (l'ancien tag redirige). | Synonymes, fusion avec aperçu, redirection de l'ancien slug. |
| Medium, Substack | Quelques tags par article (5 au plus chez Medium), pages tag. | 10 tags au plus par contenu ; pages tag indexables à partir de 3 contenus. |
| Henry Schein, Amazon | Filtres par usage / procédure sur les catalogues dentaires. | Facette `clinical_use` sur Fournitures. |
| Houzz | Galerie filtrable par pièce. | Facette `space` (espace du cabinet) sur la galerie Aménagement. |
| HubSpot, Pipedrive | Étiquettes internes colorées sur contacts, entreprises et affaires, invisibles des clients. | `crm_labels` (6 couleurs) sur leads et organisations. |
| Udemy, Leboncoin, Avito | Catégorie → sous-catégorie gérée par la plateforme ; catégorie principale unique + sujets multiples. | Taxonomie (`taxonomy_terms`) à côté des tags. |

## Où les tags sont branchés (et où non)

| Rubrique | Tags | Raison |
| --- | --- | --- |
| Emploi, Campus (offres, stages, profils) | spécialités (dérivées des spécialités choisies) + compétences | matching profil ↔ offres, filtres, alertes |
| Formation | spécialités/thèmes (dérivés du thème) + tags choisis | « Formations liées » sur une offre, filtres |
| Actualités | tous (création par la rédaction) | reprise du texte libre, articles liés, pages tag |
| Fournitures | usages cliniques, spécialités, espaces | filtres catalogue, « Produits utiles » |
| Aménagement (galerie) | espaces, thèmes | filtre de la galerie |
| CRM | étiquettes internes séparées | tri et suivi commercial |
| Immobilier, Cession, Financement, Équipement d'occasion | **non** | filtres structurés (ville, prix, surface, type) suffisants |
| Laboratoires | **non** | types de travaux déjà structurés (catégories → types avec règles de dents) |

## Contrat d'API

### Tags (public, limite `tagsLimiter` : 300 requêtes / 5 min / IP, le site SSR exempté)
- `GET /api/tags?q=&facet=specialty&facet=skill&target=listing&limit=15` → `{ items: [{ slug, label, labelAr, facet, facetLabel, usage }] }` (actifs seulement ; `target` = facettes autorisées pour un type de contenu).
- `GET /api/tags/:slug?perType=6` → `{ tag, total, indexable, groups: { listing|course|page|product|inspiration: { total, items: [{ id, slug, title, subtitle, image, kind, tags }] } } }` ou `{ redirectTo }` pour un tag fusionné.
- `GET /api/tags/related?target=listing&id=<uuid>&want=course&want=page&limit=3` → `{ groups: { course: [{ …aperçu, score, tags }] } }` (404 si le contenu de départ n'est pas publié).
- `GET /api/tags/sitemap` → tags avec au moins 3 contenus publiés.
- Filtres `?tag=a&tag=b` : `/api/career/jobs`, `/api/career/candidates` (recruteurs), `/api/academy/courses`, `/api/media/articles`, `/api/supply/products`, `/api/inspirations`.
- Écritures : `tags: string[]` (slugs) dans `POST/PATCH /api/career/my-jobs`, `PUT /api/career/profile`, `POST/PATCH /api/academy/manage/courses` (tag inconnu → 400 `UNKNOWN_TAG`) ; équipe : `tags` (slug ou nouveau libellé) dans `PUT /api/admin/media/articles/:id/meta`, `POST/PATCH /api/admin/supply/products`, `POST/PATCH /api/admin/designbuild/inspirations`.
- Lectures enrichies : `tags` (offres, profils, formations), `tagItems` (articles, produits, inspirations).
- `GET /api/career/jobs/for-me` (connecté) : offres classées par tags communs avec le profil.

### Tags (équipe, `can_manage_tags` : rédaction ou modération)
`GET /api/admin/tags?facet=&status=active|archived|all&q=&page=` · `POST /api/admin/tags` · `PATCH /api/admin/tags/:id` (libellé, AR, description, synonymes, ordre, facette, slug) · `POST /:id/archive` · `POST /:id/restore` · `GET /:id/merge-preview?targetId=` · `POST /:id/merge { targetId }` · `DELETE /:id` (409 si utilisé) · `POST /reorder { ids }`.

### Étiquettes CRM (`can_manage_leads`)
`GET/POST /api/admin/crm-labels` · `PATCH/DELETE /api/admin/crm-labels/:id` · `GET/PUT /api/admin/crm-labels/leads/:id` et `/organizations/:id` `{ labelIds }` · filtre `GET /api/admin/crm/leads?label=<uuid>` ; `labels` dans la liste et la fiche des leads.

### Taxonomie
- Public : `GET /api/taxonomy/:scheme` → arbre actif `{ items: [{ code, slug, label, labelAr, description, icon, seoTitle, seoDescription, children? }] }`.
- Équipe (`can_manage_taxonomy`) : `GET /api/admin/taxonomy` (schémas, tables dédiées, icônes) · `GET /schemes/:scheme` (arbre + usage par terme + codes orphelins) · `POST /schemes/:scheme/terms` · `POST /schemes/:scheme/reorder { parentId, ids }` · `PATCH /terms/:id` · `POST /terms/:id/move { parentId }` · `POST /terms/:id/archive|restore` · `GET /terms/:id/merge-preview?targetId=` · `POST /terms/:id/merge` · `DELETE /terms/:id`.
- Schémas : `career.profession`, `career.contract` (« Stage » verrouillé), `campus.event_kind`, `academy.theme`, `immo.category`, `immo.transaction` (verrouillé), `transfer.practice`, `transfer.transaction` (verrouillé), `design.service`, `build.trade`, `finance.object`, `lab.work` (2 niveaux, verrouillé : renommer, traduire, réordonner).
- Les routes `/meta` des rubriques servent libellés et ordre de la taxonomie (même format).

## Reste à faire (étape 2)
- Fusion de `equip_categories`, `supply_categories`, `media_categories` dans `taxonomy_terms` (identifiants conservés).
- Pages SEO par catégorie (`/emploi/<metier>`, `/formation/<theme>`) à partir de l'arbre public.
- Correspondance candidats pour une offre côté recruteur (CVthèque triée par tags communs).
