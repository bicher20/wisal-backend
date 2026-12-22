# Audit du projet Wisal — état réel des quatre dépôts

Audit du 22/12/2026, réalisé sur le code (pas sur la documentation) des dépôts clonés le jour même :

| Dépôt | Branche auditée | Commit | Date | Version en production (`versions.env`) |
|---|---|---|---|---|
| `wisal-backend` | `main` | `a13995b` | 20/12/2026 | `a13995b` (identique) |
| `wisal-front` | `main` | `1a13509` | 20/12/2026 | `1a13509` (identique) |
| `wisal-admin` | `main` | `009f94d` | 20/12/2026 | `009f94d` (identique) |
| `wisal-Deploy` | `main` | `c13ace2` | 21/12/2026 | — |

Les trois applications ont en plus une branche `integration-2026-12-21` **non fusionnée** (backend +8 commits, site +6, admin +6) qui regroupe : statistiques d'audience Umami, juridique et contact, et le déplacement du déploiement vers `wisal-Deploy` (avec le contrat `env.schema.json`). Ses résultats de contrôle sont au § 6.3.

**Légende des états** utilisée dans tout le document : opérationnel et testé · opérationnel mais insuffisamment testé · partiellement développé · uniquement visuel · simulé · cassé · absent · non vérifiable. « Opérationnel » signifie que la chaîne front → API → base est câblée et que les routes existent ; aucun parcours n'a pu être exécuté de bout en bout ici (voir § 6 et § 9).

**Sources** : lecture du code (citations `fichier:ligne`), exécution réelle des contrôles (§ 6.2), historique Git complet des quatre dépôts (recherche de secrets), requêtes HTTP sur les domaines. Les états « non vérifiable » sont ceux qui demandent le serveur réel, un contrat CMI ou des services absents de ce poste (pas de Docker).

## 1. Architecture générale

Wisal est une plateforme B2B de génération de leads pour le dentaire au Maroc, en quatre dépôts :

```
                 navigateur
        ┌───────────┴────────────┐
  wisal-front (Next 16)     wisal-admin (Next 16, antd)
  site public, SSR          back-office + CRM interne
        └──────┬──────── cookies httpOnly + CSRF ───┐
               │                                    │
         wisal-backend : API Express 5 (src/server.ts) + worker BullMQ (src/worker.ts)
               │         PostgreSQL 16 + PostGIS · Redis · OpenFGA · ClamAV · Resend · CMI
               │
         wisal-Deploy : Compose Dokploy + Traefik + Caddy « statique » (media, tuiles) + sauvegarde restic
```

- **Chaîne obligatoire côté API** : route → validation Zod → contrôleur → service → Drizzle (`AGENTS.md:58`), respectée dans les modules lus. 47 modules dans `src/modules/`, 53 migrations (`drizzle/0000` à `drizzle/0052_refonte_accueil.sql`).
- **Autorisations** : OpenFGA pour tout contrôle (`requireRelation`, par ex. `src/modules/leads/leads.routes.ts:73`), modèle testé en CI ; changements de droits par outbox transactionnelle (`src/modules/listings/listings.service.ts:130`).
- **Processus séparés** : le web ne planifie rien ; toutes les tâches passent par BullMQ dans le worker (`src/modules/leads/leads.jobs.ts:31-47`).
- **Rendu du site** : pages publiques rendues côté serveur avec `cacheComponents: true` (`wisal-front/next.config.ts:12`) et revalidation à la demande par le worker (`wisal-front/src/app/api/revalidate/route.ts:28`).
- **Déploiement** : un Compose standard piloté par Dokploy (`wisal-Deploy/dokploy/docker-compose.yml:104-445`), durci (aucun port publié, `cap_drop: ALL`, lecture seule, réseau `backend` interne : `wisal-Deploy/dokploy/docker-compose.yml:26-43` et `:447-458`) ; versions épinglées par SHA dans `wisal-Deploy/versions.env:7-9` et appliquées par `scripts/versions.sh`.
- **État de mise en ligne** : non déployé. Aucun des domaines `wisal.ma`, `www.`, `api.`, `admin.`, `test.` ne se résout en DNS (requêtes du 22/12/2026) ; la recette du guide (`wisal-Deploy/docs/09-deploiement.md:760-779`) n'est pas cochée. Tout ce qui dépend de la production est donc **non vérifiable**.

## 2. Fonction de chaque dépôt

| Dépôt | Rôle réel constaté | Taille |
|---|---|---|
| `wisal-front` | Site public : 101 pages `page.tsx` dont 39 dans `/espace` (espace connecté), 6 routes (`sitemap.xml`, `llms.txt`, `media/rss.xml`, revalidation…), proxy Next qui renvoie un vrai 404 sur les fiches inconnues (`src/proxy.ts:9-35`). | 451 fichiers, 117 commits |
| `wisal-backend` | API, worker, schéma et migrations, modèle d'autorisation, e-mails, géo, paiements CMI, **documentation de référence** (`docs/00-decisions.md` fait foi) ; contient encore un dossier `deploy/` obsolète (§ 6.1). | 637 fichiers, 262 commits |
| `wisal-admin` | Back-office et CRM interne : 54 écrans sous `src/app/(admin)`, menu filtré par droits (`src/components/admin-shell.tsx:44-164`), 2FA imposée côté admin (`wisal-admin/src/components/admin-shell.tsx:167-172`) **et** côté API (`src/modules/authz/authz.service.ts:70-71`). | 161 fichiers, 85 commits |
| `wisal-Deploy` | Infrastructure seule, aucun code applicatif (`AGENTS.md:6-9`) : Compose prod et recette, routage Traefik, images PostGIS / Caddy / restic, `wisal-doctor`, versions déployées, carte PMTiles de secours et Photon. | 59 fichiers, 39 commits |

Le **CRM interne** (leads adressés à Wisal) est bien distinct de tout « CRM patient » : il n'existe aucune table de patients. Point d'attention : `lab_orders` contient une **référence patient pseudonymisée** obligatoire (2 à 40 caractères, contrôle anti-nom complet), les dents concernées et des fichiers d'empreinte STL/PLY (`wisal-backend/src/db/schema/lab.ts:79,98`, `src/modules/lab/lab.schema.ts:44-49`). Ce sont des données de santé pseudonymisées au sens de la loi 09-08 : à couvrir par la déclaration CNDP et la politique de conservation.

## 3. Technologies réellement utilisées

| Couche | Constaté dans le code | Écart avec la documentation |
|---|---|---|
| Site | Next 16.5.3, React 19.3.1, HeroUI 3.2, Tailwind 4.3.3, nuqs 2.10, TanStack Query 5, zod 4, schema-dts, Phosphor (`wisal-front/package.json`) ; Inter et Lexend auto-hébergées (`src/app/layout.tsx:15-24`) | `AGENTS.md:19` annonce **Leaflet** : absent. Les cartes utilisent **MapLibre + PMTiles + supercluster** (`src/lib/maps/maplibre-adapter.ts:6,32-37`, `src/lib/maps/clusters.ts:2`) et **Google Maps** (`src/lib/maps/google-adapter.ts:4`). Polices `@fontsource-variable/bricolage-grotesque` et `figtree` installées mais importées nulle part (corrigé, § 12). |
| API | Express 5.3, TypeScript 6.0 strict, Drizzle 0.45, PostgreSQL 16 + PostGIS 3.5, Redis 7.4, BullMQ 6.7, OpenFGA 1.18 (SDK 0.9.8), zod 4.6, argon2, jose, helmet, sharp, file-type, sanitize-html, multer, pdfkit, pdf-lib, resend (`wisal-backend/package.json`) | Conforme (`AGENTS.md:29-36`). Prisma abandonné (décision du 17/12). |
| Admin | Next 16.5.3, antd 6.7, ProComponents 3.0, Tiptap 3.35, @dnd-kit/core, TanStack Query, zod (`wisal-admin/package.json`) | `@fontsource/figtree` inutilisée (corrigé, § 12) ; `@dnd-kit/sortable` déclarée mais déjà fournie par ProComponents. |
| Infra | Dokploy + Traefik 3.6, PostGIS, Redis, OpenFGA, ClamAV 1.4, Caddy (statique), restic 0.18.1, Photon 1.3 en profil de secours | Conforme. |
| CI | GitHub Actions dans chaque dépôt (lint, types, tests, build ; base réelle et OpenFGA réel pour l'API, `wisal-backend/.github/workflows/ci.yml:25-78`) ; runner auto-hébergé prévu | Les dépôts étant **publics**, les minutes Actions des runners GitHub standard sont gratuites : la contrainte « 2 000 minutes/mois » (`wisal-Deploy/AGENTS.md:30`) ne s'applique plus tant qu'ils le restent. |

Outillage npm : `npm ci` signale un conflit de dépendances paires entre ESLint 10 et `eslint-config-next@16.5.3` (`eslint-plugin-react` et `jsx-a11y` acceptent ESLint ≤ 9) ; le lint passe néanmoins. npm 11 n'exécute plus les scripts d'installation non approuvés (esbuild, msgpackr-extract) : sans effet constaté ici, à surveiller sur le serveur de build.

## 4. Fonctionnalités opérationnelles

Les douze rubriques sont câblées de bout en bout dans le code (site → endpoint existant → service → base). Aucun formulaire purement visuel ou simulé n'a été trouvé : chaque appel du site et les 371 appels de l'admin pointent vers une route montée (vérification statique des 617 routes de `wisal-backend/src/app.ts:118-202`, 355 correspondances automatiques, 16 vérifiées à la main).

| Module | État | Preuves principales |
|---|---|---|
| Immobilier | opérationnel et testé (API) ; site insuffisamment testé | API : 20 routes, recherche PostGIS (`src/modules/listings/listings.service.ts:357-436`), `tests/immo.test.ts` ; site : filtres nuqs (`wisal-front/src/components/immo/filters.tsx:4`), contact visiteur → `POST /api/immo/listings/:id/contact` (`wisal-front/src/components/immo/contact-panel.tsx:30`) |
| Cession / reprise | opérationnel et testé (API) | 30 routes, data room avec NDA et préqualification (`src/db/schema.ts:613-617`), liens signés 5 min, `tests/transfer.test.ts` |
| Financement | opérationnel mais insuffisamment testé | Simulateur, capacité d'emprunt, demande → lead + pièces privées (`src/modules/finance/finance.routes.ts:36-91`) ; aucune intégration bancaire (par décision : tout passe par l'équipe) |
| Équipement | opérationnel et testé (API) | 31 routes, import catalogue CSV/Excel à type détecté (`src/modules/equip/equip.import.ts:29`), comparateur, devis (`wisal-front/src/components/equip/quote-form.tsx:45`) |
| Emploi | opérationnel et testé (API) | 47 routes, candidatures, déblocage de CV (`src/db/schema/career.ts:25-110`), `tests/career.test.ts` |
| Academy (catalogue) | opérationnel et testé (API) | Catalogue, sessions, inscriptions, liste d'attente, paiement CMI (`src/db/schema/academy.ts:19-106`), `tests/academy.test.ts` (14 cas) |
| Aménagement et Travaux | opérationnel et testé (API) | 33 routes communes, demande de projet → transmission à 3 pros max avec consentement, devis PDF (`src/db/schema/designbuild.ts:19-180`) |
| Fournitures | opérationnel et testé (API) | 54 routes, panier, codes promo, ventes flash, paiement à la livraison ou CMI (`src/db/schema/supply.ts:201-203`), `tests/supply-payments.test.ts` |
| Laboratoires | opérationnel et testé (API) | Annuaire, bons de travail PDF (`src/modules/lab/lab.routes.ts:173-188`), `tests/lab.test.ts` (14 cas) |
| Actualités / médias | opérationnel mais insuffisamment testé | Articles = pages CMS + métadonnées (`src/modules/media/media.routes.ts:15-62`), seule recherche plein texte du projet (`src/modules/media/media.service.ts:92-93`) |

Socle opérationnel et testé : comptes avec argon2, OTP aléatoire haché à essais limités (`src/modules/auth/otp.service.ts:42-83`), sessions revérifiées en base à chaque requête (`src/shared/middlewares/auth.ts:17`), TOTP et codes de secours ; moteur de leads unique avec SLA en heures ouvrées et attribution tournante (`src/modules/leads/leads.service.ts:37-147`) ; automatisations BullMQ (`tests/automations.test.ts`, 38 cas) ; CMS par blocs avec versions, aperçu et publication programmée ; e-mails Resend avec journal et liste de suppression ; géo PostGIS (index GiST `drizzle/0022_postgis.sql:21-24`) et géocodage Photon/Google ; uploads sûrs (type détecté par le contenu, réencodage WebP sans EXIF, SVG refusé : `src/modules/uploads/images.ts:8,41-51` ; ClamAV sur les documents : `src/modules/documents/documents.service.ts:86-108`).

Côté admin, opérationnels mais insuffisamment testés (aucun test d'écran) : CRM pipeline par glisser-déposer (`wisal-admin/src/app/(admin)/crm/page.tsx`), fiche lead, modération des annonces et signalements, À la une (priorité, période, pause, statistiques), CMS (blocs, menus, libellés, SEO, médiathèque), crédits, rôles personnalisés par page (`wisal-admin/src/lib/permissions.ts:14-44`), notifications de l'équipe, actions groupées et export CSV (`wisal-admin/src/components/content/shared.tsx:213-244`).

Infrastructure : sauvegardes restic incrémentales chiffrées avec contrôle d'intégrité et restauration test hebdomadaire (`wisal-Deploy/dokploy/docker-compose.yml:380-445`, testées hors serveur par `tests/tester-sauvegarde.sh`) ; vérification `wisal-doctor` ; versions épinglées et retour arrière par `versions.sh retour`. **Non vérifiable en production** tant que le serveur n'existe pas.

## 5. Fonctionnalités partielles

| Fonctionnalité | État | Preuve et écart |
|---|---|---|
| Galeries photo | partiellement développé | Composants maison sans plein écran, zoom ni navigation clavier. Sur ordinateur, l'annonce Immobilier n'affiche que 3 photos ; la pastille « +N photos » est un `<span>` non cliquable (`wisal-front/src/components/immo/gallery.tsx:27-36`) : **les photos 4 et suivantes sont inaccessibles sur ordinateur**. Vignettes Équipement en `role="tablist"` sans flèches clavier ni `tabpanel` (`wisal-front/src/components/equip/gallery.tsx:28`). Cession : une seule photo affichée (`wisal-front/src/app/transfer/annonce/[slug]/page.tsx:91-93`). |
| Comparateur avant/après | absent | Aucune occurrence dans le site ; Aménagement et Travaux en dépendent pour convaincre. |
| Vidéo | opérationnel mais insuffisamment testé | Façade YouTube sans cookie / Vimeo `dnt` chargée au clic (`wisal-front/src/components/content/video-facade.tsx:14-19`), `<video preload="none">` (`wisal-front/src/components/content/blocks.tsx:289`), vidéo de fond coupée si l'utilisateur réduit les animations (`wisal-front/src/components/content/blocks.tsx:440`). Bonne base : à conserver. |
| Recherche | partiellement développé | `ILIKE '%q%'` sur titre, description, quartier, sans index trigramme ni `unaccent` ni score (`src/modules/listings/listings.service.ts:374-376`) ; plein texte Médias calculé à la volée sans index (`src/modules/media/media.service.ts:92`) ; aucune recherche transversale. |
| Academy — partie pédagogique (LMS) | absent | Pas de modules, leçons, progression, quiz ni certificats ; l'e-learning est un lien externe `elearningUrl` révélé aux inscrits confirmés (`src/modules/academy/academy.schema.ts:52`, `src/modules/academy/academy.service.ts:376`). Le catalogue et les inscriptions, eux, fonctionnent. |
| Campus | partiellement développé | Deux routes publiques (`src/modules/career/career.routes.ts:321,341`) ; le site agrège les données Emploi sans filtres propres et renvoie vers `/career?transaction=internship` (`wisal-front/src/app/campus/page.tsx:9,55`). |
| CRM — relances et tâches | absent | Aucune entité tâche/rappel daté. Le réglage « Relancer après (jours) » d'un motif de perte est saisi (`wisal-admin/src/app/(admin)/crm/configuration/page.tsx:58`) et stocké (`src/db/schema.ts:357`) mais **lu nulle part** : réglage sans effet. |
| CRM — pipeline | partiellement développé | Plafond de 100 demandes sans chargement supplémentaire (`wisal-admin/src/app/(admin)/crm/page.tsx:89`) ; l'API ne renvoie pas de total (`src/modules/leads/leads.routes.ts:89`). Étapes réelles : Nouveau, Contacté, Qualifié, Transmis au partenaire, Devis/offre, Gagné, Perdu (`drizzle/0002_leads_crm_defaults.sql:3-9`) ; `wisal-admin/AGENTS.md:11` mentionne une étape « Négociation » qui n'existe pas. |
| Transmission aux partenaires | partiellement développé, **conforme à la décision** | Activité manuelle `transferred_to_partner` bloquée sans consentement (`src/modules/leads/leads.service.ts:271-276`) ; seul Aménagement/Travaux transmet réellement (`src/modules/designbuild/designbuild.service.ts:638`). C'est le choix du lancement : « tout passe par l'équipe Wisal, qui transmet aux partenaires par e-mail ; espace partenaire dans une phase suivante » (`docs/00-decisions.md:370-372`). La simulation de routage et les critères montant/quota annoncés par `wisal-admin/AGENTS.md:12` sont absents. |
| Statut des rubriques et listes d'attente | absent | Annoncé par `wisal-admin/AGENTS.md:16`, aucun réglage dans `wisal-admin/src/app/(admin)/parametres/page.tsx`. |
| Analytics | partiellement développé | Fenêtre fixe de 30 jours (`wisal-admin/src/app/(admin)/page.tsx:16`) alors que l'API accepte `from`/`to` (`src/modules/leads/leads.routes.ts:122-126`) ; pas de graphique ni de conversion par rubrique. Mesure d'audience Umami seulement sur la branche d'intégration. |
| Tables de l'admin | partiellement développé | 58 `ProTable` ; pagination sans total (une page « en plus » est simulée tant que la page est pleine, `wisal-admin/src/lib/table.ts:5-8`) ; un seul tri, côté client. |
| Stockage externe (S3/R2) | absent, **en écart avec la décision** | La décision du 17/12 prévoit un pilote S3 « prêt » et des tests MinIO en CI (`docs/00-decisions.md:170,195`) ; le code n'a que `LocalStorageDriver` et `STORAGE_DRIVER: z.enum(['local'])` (`src/shared/storage/storage.ts:32,74`, `src/config/env.ts:64`). |
| Paiement CMI réel | non vérifiable | Signature SHA-512 « ver3 » (`src/modules/payments/cmi.ts:44-66`), testée contre un faux CMI uniquement (`e2e/fake-cmi.mjs`) ; passerelle de test par défaut (`src/config/env.ts:57-58`). |

## 6. Anomalies

### 6.1 Code et configuration

1. **Dépôts publics documentés comme privés et confidentiels.** `wisal-Deploy/LICENSE:1-8` (« logiciel propriétaire et confidentiel »), `wisal-Deploy/README.md:14` (« dépôt privé »), `wisal-backend/AGENTS.md:8` et `docs/00-decisions.md:22` (« trois dépôts privés ») ; or les quatre dépôts répondent publiquement. Contrôle fait : **aucun secret réel** dans l'historique complet (503 commits, toutes branches, recherche des formats Resend, GitHub, AWS, Google, age, clés privées ; seules des valeurs `FACTICE` trouvées, par ex. `wisal-Deploy/dokploy/env.exemple:14`) et aucun fichier `.env` réel jamais commité. Restent publics : la topologie du serveur, les règles Traefik, les listes de contrôle de sécurité et la logique métier. **Le 22/12/2026, Marouane a confirmé que les quatre dépôts sont publics volontairement** (décision consignée dans `00-decisions.md`) : l'anomalie porte désormais sur la documentation et la licence à mettre en conformité, pas sur la visibilité.
2. **`.env.example` du site ignoré par Git** : le tri alphabétique du `.gitignore` a placé `!.env.example` avant `.env*` (`wisal-front/.gitignore:2,22-23`), la dernière règle l'emporte. Le README demande pourtant `cp .env.example .env.local`. Conséquence mesurée : `npm run build` échoue sur un clone neuf (ZodError sur `NEXT_PUBLIC_API_URL`, `src/lib/env.ts:7-22`). Corrigé (§ 12).
3. **Doublon `deploy/` dans `wisal-backend`** : 44 fichiers figés au 20/12, alors que `wisal-Deploy` (59 fichiers) est la version à jour ; la CI du backend teste encore ce doublon (`wisal-backend/.github/workflows/ci.yml:83-100`). La branche `chore/depot-deploiement` le supprime mais n'est pas fusionnée ; en attendant, `env.schema.json` manque sur `main` et le contrôle croisé de `wisal-Deploy/tests/verifier-env-api.py:111-114` tourne en mode dégradé (variables inconnues non contrôlées).
4. **Planificateur mal nommé** : `automations-monthly` s'exécute chaque jour (`src/modules/automations/automations.jobs.ts:20`) — voulu d'après le commentaire, trompeur pour la maintenance.
5. **File BullMQ unique** pour ~20 planifications (`src/modules/leads/leads.jobs.ts:15`) : une tâche lente (vidéo, newsletter) retarde les contrôles de SLA des leads.
6. **Pagination hétérogène** : `page`/`perPage` (annonces), `page`/`pageSize` (Emploi, `src/modules/career/career.routes.ts:391-392`), `limit`/`offset` sans total (CRM, `src/modules/leads/leads.schema.ts:86-87`) ; aucune spécification OpenAPI.
7. **`priority` de `next/image` déprécié** dans Next 16 (« use `preload` ») : 47 occurrences dans 28 fichiers du site ; l'image mobile et l'image ordinateur d'une même galerie sont toutes deux préchargées alors qu'une est masquée (`wisal-front/src/components/immo/gallery.tsx:23,29`).
8. **Droits incohérents dans l'admin** : `/credits` et `/quartiers` absents de `SECTION_PERMISSIONS` (`wisal-admin/src/lib/permissions.ts:14-44`) donc visibles pour des rôles que l'API refuse (`src/modules/credits/credits.routes.ts:56`, `src/modules/geo/geo.routes.ts:32`) ; un commercial voit une liste de packs vide sur `/credits` (packs lus sur `/api/admin/settings`, réservé au super admin).
9. **Couleurs en dur dans l'admin** : une trentaine hors `src/lib/brand.ts` / `globals.css` (par ex. `wisal-admin/src/components/admin-shell.tsx:200`), contraire à `wisal-admin/AGENTS.md:29`. Le site, lui, est conforme (2 exceptions mineures).
10. **Textes en dur côté site** malgré la règle « rien en dur » : `RUBRIC_FACTS` de `wisal-front/src/lib/seo/llms.ts:10-23` et l'accueil de repli `wisal-front/src/lib/content/defaults.ts:17` (« Réponse sous 2 h ouvrées », « Annonceurs vérifiés ») affiché si l'API ne répond pas — promesses à valider.
11. **Documentation divergente** : Leaflet (`wisal-front/AGENTS.md:19`), « français uniquement » alors que des pages légales `/ar` existent (`wisal-front/src/app/ar/[slug]/page.tsx`), `wisal-backend/docs/README.md:5-15` s'arrête au document 08, outils de contrôle des jetons cités par chemin d'une autre machine (`/home/claude/swarm/refonte/bin/jetons.mjs`, `wisal-front/AGENTS.md:24`) et absents des dépôts.

### 6.2 Contrôles exécutés le 22/12/2026 (Windows 11, Node 26.15, npm 11.21, sans Docker)

Commandes du dépôt lancées telles quelles sur `main`, après `npm ci`, sans fichier d'environnement local :

| Dépôt | Contrôle | Résultat | Cause |
|---|---|---|---|
| wisal-backend | lint | RÉUSSI | |
| wisal-backend | typecheck | RÉUSSI | |
| wisal-backend | test | ÉCHEC | Environnement : les tests exigent PostgreSQL/PostGIS, Redis et OpenFGA réels (`ECONNREFUSED 127.0.0.1:5432`) ; pas de Docker sur ce poste. En CI ces services sont fournis (`wisal-backend/.github/workflows/ci.yml:25-78`). |
| wisal-backend | build | RÉUSSI | |
| wisal-front | lint | RÉUSSI | |
| wisal-front | typecheck | RÉUSSI | |
| wisal-front | test | ÉCHEC | 1/168 : `src/lib/__tests__/example-noindex.test.ts:44` compare des chemins avec `/` alors que Windows renvoie `\`. Défaut de portabilité du test, pas du site. Corrigé (§ 12). |
| wisal-front | build | ÉCHEC | Variables `NEXT_PUBLIC_*` absentes et modèle `.env.example` non versionné (anomalie 2). Avec les valeurs du modèle ajouté : build réussi. |
| wisal-admin | lint | RÉUSSI | |
| wisal-admin | typecheck | RÉUSSI | |
| wisal-admin | test | ÉCHEC | 2/44 : `src/__tests__/mfa-setup.test.tsx:61` importe l'écran (antd + ProComponents) dans le délai de 5 s du test ; ~15 s sur ce poste, le rendu tardif fait ensuite échouer le second test. Test fragile, fonctionnalité non en cause. Corrigé (§ 12). |
| wisal-admin | build | RÉUSSI | |

Tests e2e : environ 45 scripts dans `wisal-backend/e2e/` (Playwright/HTTP, faux CMI), **non exécutés en CI** ; aucun test de composant ni de parcours dans le site (`wisal-front/vitest.config.ts`, fichiers `*.test.ts` seulement) ; 44 cas dans l'admin, aucun sur le CRM, la modération ou le CMS.

### 6.3 Branche `integration-2026-12-21`

Mesuré le 22/12/2026 dans des copies séparées (worktrees) après `npm ci`, avec les variables du modèle `.env.example` pour le site et l'admin :

- **wisal-backend** : lint, typecheck et build réussis ; tests non exécutables ici (mêmes services manquants que sur `main`). 133 fichiers modifiés par rapport à `main`, dont la suppression de `deploy/` et l'ajout de `env.schema.json`.
- **wisal-front** : lint, typecheck et build réussis ; tests 179/180, seul échec = le même test non portable que sur `main` (corrigé par la branche de l'étape F). Nouvelle dépendance `web-vitals`.
- **wisal-admin** : lint, typecheck et build réussis ; tests 49/51, seuls échecs = les deux tests de double authentification déjà fragiles sur `main` (corrigés par la branche de l'étape F).
- Les trois branches de l'étape F (§ 12) se fusionnent **sans conflit** par-dessus `integration-2026-12-21` (`git merge-tree`).

Aucune régression propre à l'intégration n'a été détectée par ces contrôles ; les tests d'API restent à exécuter en CI avant fusion (lot L1 de la roadmap).

## 7. Risques

| Risque | Gravité | Probabilité | Commentaire |
|---|---|---|---|
| Exposition publique du code et de l'infrastructure, contraire à la licence et aux décisions | Élevée (juridique, concurrence, surface d'attaque) | Certaine (constatée) | Aucun secret exposé. Décision du 22/12 : dépôts publics assumés. Reste : licence et documents à mettre en conformité, analyse de secrets et de dépendances en CI, runner auto-hébergé à retirer. |
| Régression d'un tunnel de leads non détectée | Élevée (cœur du modèle économique) | Moyenne | Aucun test de parcours en CI (§ 6.2). |
| Photos inaccessibles et galeries pauvres | Moyenne à élevée (conversion) | Certaine | § 5. |
| Coût Google Maps | Moyenne | Moyenne | Google est le fournisseur par défaut (`wisal-front/src/lib/maps/provider.ts:34`) ; le quota est compté à partir des signalements du navigateur (`wisal-front/src/lib/maps/provider.ts:45`, contournables par un bloqueur), avec bascule MapLibre à 80 % (`src/config/env.ts:81-88`). La carte PMTiles de secours n'est servie que si l'intégrateur la construit (`wisal-Deploy/docs/09-deploiement.md:743`). |
| XSS stockée via un chemin d'écriture non nettoyé | Élevée | Faible | Le HTML du CMS est nettoyé uniquement à l'écriture (`src/modules/cms/cms.schema.ts:6-26`) puis injecté par `dangerouslySetInnerHTML` (par ex. `wisal-front/src/app/supply/[slug]/page.tsx:111`) sous une CSP qui autorise `'unsafe-inline'` (`wisal-front/src/lib/csp.ts:53`). Les imports de masse n'ont pas été vérifiés. |
| Données de santé pseudonymisées (Lab) | Moyenne (conformité 09-08) | Certaine | § 2 ; la déclaration CNDP est déjà dans la recette (`wisal-Deploy/docs/09-deploiement.md:777`). |
| Leads oubliés faute de relances | Moyenne | Moyenne | § 5 (CRM). |
| Antivirus contourné hors production | Moyenne | Faible | Sans `CLAMAV_HOST`, l'analyse renvoie `skipped` (`src/modules/documents/antivirus.ts:12`) ; obligatoire en production seulement (`src/config/env.ts:102`). La recette doit fournir ClamAV. |
| Runner auto-hébergé sur dépôt public | Élevée si mal configuré | Faible | Les PR de forks sont exclues (`wisal-backend/.github/workflows/ci.yml:24`) ; à revoir si les dépôts restent publics : GitHub déconseille les runners auto-hébergés sur dépôt public. |
| Divergence `main` / branche d'intégration | Moyenne | Moyenne | Trois chantiers terminés le 21/12 mais non fusionnés ; `versions.env` pointe sur le 20/12. |

## 8. Dépendances entre dépôts

- **Contrats HTTP** : le site et l'admin appellent l'API par des chemins `/api/...` ; pas de client typé partagé ni d'OpenAPI. Contrôle statique du 22/12 : aucune route manquante ni méthode divergente pour l'admin ; tous les `clientFetch` du site pointent vers une route existante. Toute évolution de contrat se livre en trois PR coordonnées.
- **Dictionnaire de contenus** : chaque texte du site doit être déclaré dans le registre de l'API (`content.registry.*.ts`) avec le même texte par défaut ; le test `wisal-front/src/lib/content/__tests__/rien-en-dur.test.ts` l'impose côté site.
- **Revalidation** : le worker appelle `SITE_REVALIDATE_URL` du site avec `REVALIDATE_TOKEN` (`wisal-Deploy/dokploy/docker-compose.yml:66-68`) ; le site compare le jeton en temps constant (`wisal-front/src/app/api/revalidate/route.ts:12-18`).
- **Jeton interne** : `API_INTERNAL_TOKEN` partagé entre API et site pour exempter le rendu serveur de la limite par IP (`src/shared/middlewares/rateLimit.ts:23-30`).
- **Carte** : l'API choisit Google ou MapLibre (`GET /api/geo/provider`, `src/modules/geo/geocoding.routes.ts:37`) ; `wisal-Deploy` construit les tuiles PMTiles (`wisal-Deploy/maps/build-morocco.sh`) servies par `statique`.
- **Déploiement** : `wisal-Deploy/versions.env` épingle un commit par application ; `versions.sh publier` déplace les branches `production` ; le Compose construit l'API depuis `https://github.com/bicher20/wisal-backend.git#production` (`wisal-Deploy/dokploy/docker-compose.yml:231-234`) ; la CI de `wisal-Deploy` lit `env.schema.json` de l'API à la version épinglée.
- **Sens des dépendances** : applications → API ; Deploy → applications (lecture seule) ; aucune dépendance circulaire.

## 9. Limites techniques

1. **Recherche** : pas d'index trigramme ni plein texte, pas d'`unaccent` ni de pertinence ; à 10 000 annonces, chaque recherche texte devient un parcours séquentiel.
2. **Stockage** : disque local du VPS seulement ; impossible d'ajouter une deuxième instance de l'API ou un CDN sans écrire le pilote S3 promis.
3. **Tests** : les tests d'API demandent Docker (absent ici) ; aucun test de parcours exécuté en CI ; le site n'a pas d'environnement DOM de test.
4. **Mono-serveur** : toute la pile tient sur un VPS (limites mémoire de `wisal-Deploy/dokploy/docker-compose.yml:131-445`, ClamAV seul jusqu'à 3 Go) ; pas de supervision externe en place (recommandée par `wisal-Deploy/docs/09-deploiement.md:735`, non outillée).
5. **CRM** : pas de tâches ni de relances, pipeline limité à 100 cartes, pas de total ni de tri serveur dans les tables de l'admin.
6. **Academy** : pas de LMS ; tout contenu pédagogique est externe.
7. **Médias** : pas de lightbox, pas d'avant/après, pas de galerie dans Cession, Laboratoires et profils pros en grilles simples.
8. **Observabilité** : journaux JSON (pino) avec masquage des données sensibles (`src/shared/utils/logger.ts:5-40`), mais aucun suivi d'erreurs centralisé ni métrique.

## 10. Opportunités d'amélioration

Sites de référence analysés le 22/12/2026 (10 lus, 1 refusé). Les chiffres de ces sites sont du marketing non vérifié : rien n'en est repris.

| Site | Ce qui est pertinent pour Wisal | À éviter | Adaptation |
|---|---|---|---|
| konibo.fr | Formulaire « Comment pouvons-nous vous aider ? » avec type de demande qui route le lead ; bilan gratuit sur place comme porte d'entrée (Équipement, Aménagement) | Case « réservé aux professionnels » sans vérification | Choix du type de demande dans les formulaires Équipement/Aménagement/Travaux, bilan offert transmis avec consentement |
| espacesante.co.ma | Trois espaces distincts immobilier / emploi / fournisseurs ; méthode en 5 étapes avec délais (marché marocain) | Chiffres d'économie sans méthode ; packs qui se recouvrent | Afficher les conditions de chaque service avant l'envoi d'une demande |
| idealpractices.com | Deux parcours séparés « création » et « reprise » ; phases avec livrables | Témoignages chiffrés invérifiables ; modèle de conseil américain | Deux entrées dans Cession (créer / reprendre) avec appel de cadrage qualifiant |
| lynemedical.com | Simulateur de budget en 4 critères qui affiche une fourchette en MAD avant de demander les coordonnées ; parcours d'ouverture en 9 étapes | « Indépendance totale » affichée tout en vendant une centrale d'achat | Simulateur de budget d'installation qualifiant le lead (Financement, Équipement, Aménagement) — **hypothèses à documenter, aucun chiffre inventé** |
| odontis.fr | Un compte pour tous les services ; filtres métier des laboratoires ; date, tarif et reste à charge sur les fiches de formation ; le praticien décide qui voit ses coordonnées | Score de compatibilité sans méthode ; parrainage gamifié | Déjà proche de Wisal (compte unique, consentement) : renforcer les fiches Academy et Laboratoires |
| distamed.ma | Catalogue par familles avec nombre de produits ; packs par spécialité ; délai de réponse annoncé pour le devis | Consentement marketing mêlé à la demande de devis | Kits par type de cabinet dans Équipement, consentements séparés (déjà le cas chez Wisal) |
| carestack.com | Navigation par profil (cabinet existant, création, groupe) ; chiffres accompagnés de leur source | Gains annoncés hors contexte ; logiciel clinique hors périmètre (Wisal Practice, plus tard) | Entrées par profil sur l'accueil ; toute statistique Wisal avec source |
| oryxdental.com | Structure problème → solution ; démo en 3 étapes ; comparatifs à critères identiques | Comparatifs qui dénigrent des concurrents nommés | Pages de rubrique « besoin → solution » ; comparateur Équipement neutre entre partenaires |
| henryscheinone.com | Questionnaire d'orientation ; ressources segmentées (guides, webinaires, rapports) | Taux de satisfaction sans source | Questionnaire d'orientation par profil ; rapport annuel du marché dans Actualités |
| gacd.fr | Page non consultée (HTTP 403) | — | À revoir manuellement |
| monprojetdeaaz.com | Offre en 13 services alignée sur les rubriques ; réalisations par type de projet avec photos ; partenaires nommés | « Leader » et délais d'intervention sans conditions | Fiches de réalisations (Aménagement, Travaux) avec avant/après et partenaires liés déclarés |

Autres opportunités issues du code :
- **Galerie unique réutilisable** (Immobilier, Cession, Équipement, Fournitures, Laboratoires, profils pros) avec plein écran, clavier, miniatures et légendes.
- **Recherche PostgreSQL native** (pg_trgm + unaccent + tsvector indexé) avant tout moteur externe.
- **Tests de parcours** des douze tunnels de demande avec Playwright, exécutés en CI (gratuite tant que les dépôts sont publics).
- **Relances CRM** : rendre `recontactAfterDays` effectif et ajouter des tâches datées, sur la file BullMQ existante.
- **Supervision** auto-hébergée (sonde de disponibilité) et suivi d'erreurs.
- **Formulaire de recherche de marché Wisal Practice** (logiciel actuel, taille, difficultés, budget) : peut réutiliser le moteur de leads avec une rubrique interne, comme `account` (`docs/00-decisions.md:418`), sans créer de CRM patient.

## 11. Solutions open source potentiellement pertinentes

Évaluées le 22/12/2026 à partir de GitHub (licence SPDX, activité, releases), du registre npm (version, licence publiée, dépendances paires, scripts d'installation) et d'OSV.dev (vulnérabilités connues) ; détail, licences vérifiées et candidats écartés dans [`OPEN_SOURCE_REGISTER.md`](OPEN_SOURCE_REGISTER.md).

| Problème | Recommandation | Licence | Mode |
|---|---|---|---|
| Galerie, plein écran | `yet-another-react-lightbox` (React 19 en dépendance paire, 0 dépendance, aucune vulnérabilité OSV) | MIT | Paquet (option A), branché sur les galeries existantes |
| Avant/après | `img-comparison-slider` (Web Component, 52 Ko, clavier) ou `react-compare-slider` | MIT | Paquet |
| Vidéo | Conserver la façade maison (déjà conforme) | — | Aucun ajout |
| Recherche | Extensions PostgreSQL `pg_trgm` + `unaccent` + tsvector indexé ; Meilisearch seulement si la volumétrie l'exige (partie entreprise en BUSL) | PostgreSQL | Développement spécifique (option F) |
| Supervision | Uptime Kuma (sondes) ou Gatus (configuration en fichier, versionnable dans `wisal-Deploy`) | MIT / Apache-2.0 | Service auto-hébergé |
| Secrets et dépendances | gitleaks + osv-scanner en CI | MIT / Apache-2.0 | Outils de CI |
| Tests de parcours | Playwright (déjà utilisé par les scripts e2e) + Testcontainers pour lancer PostGIS/Redis/OpenFGA | Apache-2.0 / MIT | Outils de test |
| LMS | Aucun ajout tant que le besoin n'est pas arrêté ; les LMS matures (Moodle, Open edX) sont sous GPL/AGPL : décision requise | GPL-3.0 / AGPL-3.0 | Intégration externe (lien ou LTI) |

## 12. Ordre de priorité des travaux

Classement par impact utilisateur, impact commercial, risque technique et difficulté (1 = faible, 3 = fort) :

| # | Problème | Utilisateur | Commercial | Risque technique | Difficulté | Priorité |
|---|---|---|---|---|---|---|
| 1 | Dépôts publics (décision du 22/12) documentés comme confidentiels | 1 | 3 | 3 | 1 | **P0 — mise en conformité** |
| 2 | Branche `integration-2026-12-21` non fusionnée, `deploy/` en double, `env.schema.json` absent de main | 1 | 2 | 3 | 1 | **P0** |
| 3 | Aucun test de parcours des tunnels de leads en CI | 2 | 3 | 3 | 2 | **P1** |
| 4 | Galeries : photos inaccessibles, pas de plein écran ni d'avant/après | 3 | 3 | 1 | 1 | **P1** |
| 5 | CRM : relances et tâches absentes, réglage sans effet, pipeline plafonné | 2 | 3 | 1 | 2 | **P1** |
| 6 | Recherche sans index ni pertinence | 3 | 2 | 2 | 2 | **P2** |
| 7 | Pas de supervision ni de suivi d'erreurs avant la mise en ligne | 1 | 2 | 3 | 1 | **P2** |
| 8 | Droits incohérents et tables sans total dans l'admin | 2 | 1 | 1 | 1 | **P2** |
| 9 | Stockage S3 promis absent | 1 | 1 | 2 | 2 | **P3** (au seuil prévu par la décision) |
| 10 | Academy sans LMS | 2 | 2 | 1 | 3 | **P3 — décision** |

**Déjà réalisé le 22/12/2026 (faible risque ; branches poussées et PR ouvertes avec l'accord de Marouane, aucune fusion)** — en plus des trois branches ci-dessous, lot L2 en PR : CI « Sécurité » (gitleaks, osv-scanner) dans les quatre dépôts, CI de `wisal-Deploy` rendue verte :
- `wisal-front`, branche `fix/portabilite-tests-et-dependances` : test noindex portable sous Windows ; retrait des deux paquets de polices inutilisés ; `.gitignore` réparé et `.env.example` versionné (build vérifié avec ses seules valeurs) ; README complété (`NEXT_PUBLIC_TILES_*`). Lint, typecheck, 168/168 tests et build réussis.
- `wisal-admin`, branche `fix/test-mfa-et-dependances` : test 2FA fiabilisé (import préchargé) ; retrait de `@fontsource/figtree` ; `/credits` et `/quartiers` ajoutés à `SECTION_PERMISSIONS` avec les mêmes droits que l'API (anomalie 8 ; test ajouté, vérifié en échec sans le correctif). Lint, typecheck et 45/45 tests réussis.
- `wisal-backend`, branche `docs/audit-v4` : ce rapport, le registre open source et la roadmap.

La suite, lot par lot avec dépendances : [`ROADMAP.md`](ROADMAP.md).
