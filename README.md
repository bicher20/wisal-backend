# wisal-backend

API de la plateforme Wisal : Express 5, TypeScript strict, PostgreSQL + Drizzle ORM, Redis + BullMQ, OpenFGA pour les droits.
La documentation de référence du projet est dans [docs/](docs/README.md). Pour toute IA ou tout développeur qui reprend le projet : commencer par [AGENTS.md](AGENTS.md).

## État (18/12/2026)
API en place et testée (289 tests, 29 fichiers) : socle, moteur de leads/CRM, Immo, Transfer, Finance, Equip, puis les rubriques intégrées le 18/12/2026 — notifications de l'équipe et « À la une », Career + Campus, textes légaux FR/AR + CMS multilingue, Academy, Media, Lab, recherche géographique PostGIS, Design + Build, Supply + paiements CMI, cartes Google avec bascule vers la carte Wisal, SEO/GEO (une fiche par rubrique dans [docs/rubriques/](docs/rubriques/)). Socle :
- comptes : inscription par type de compte, confirmation de l'email par code OTP, connexion, mot de passe oublié ;
- sessions : jeton d'accès 15 min + jeton de renouvellement 30 jours en rotation, détection de réutilisation, révocation immédiate ;
- sécurité : CSRF (double soumission), CORS restreint, helmet, limites de tentatives (Redis), Argon2id, codes OTP hachés à usage unique, journal d'audit ;
- droits : modèle OpenFGA versionné et testé (`authz/`), écriture des droits par outbox transactionnelle, refus par défaut ;
- crédits : grand livre (bienvenue 5, parrainage 3 + 2, réglables depuis l'admin) ;
- admin : vérification des structures (Approuver / Refuser) ;
- stockage : couche unique, pilote disque local (pilote S3 prévu, voir docs) ;
- exploitation : `/health`, logs structurés, worker séparé, Docker, déploiement Compose + Caddy, CI GitHub Actions.

## Démarrer en local
Prérequis : Node 22, PostgreSQL 16, Redis 7, le binaire [OpenFGA](https://github.com/openfga/openfga/releases) et la CLI [`fga`](https://github.com/openfga/cli/releases).

```bash
npm ci
cp .env.example .env          # puis remplir les valeurs (secrets : openssl rand -hex 32)
npm run db:migrate:dev        # crée les tables
openfga run --datastore-engine memory &   # serveur d'autorisation local
npm run authz:bootstrap       # affiche OPENFGA_STORE_ID / OPENFGA_MODEL_ID à reporter dans .env
npm run dev                   # API sur http://localhost:4000
npm run worker:dev            # emails + application des droits (outbox)
npm run admin:create -- --email vous@wisal.ma   # premier compte super admin
```

## Commandes utiles
| Commande | Rôle |
| --- | --- |
| `npm test` | Tests (base de test remise à zéro + OpenFGA réel en mémoire) |
| `npm run lint` / `npm run typecheck` | Qualité |
| `npm run db:generate` | Génère une migration après modification de `src/db/schema.ts` |
| `npm run authz:test` | Tests du modèle d'autorisation |
| `npm run authz:transform` | Régénère `authz/model.json` après modification de `authz/model.fga` |

## API (socle)
Toutes les requêtes qui modifient des données envoient l'en-tête `X-CSRF-Token` (valeur obtenue par `GET /api/auth/csrf`).

| Méthode | Route | Rôle |
| --- | --- | --- |
| GET | `/api/auth/csrf` | Jeton CSRF |
| POST | `/api/auth/register` | Inscription (réponse identique si l'email existe) |
| POST | `/api/auth/verify-email` | Code reçu par email → compte actif + session + crédits |
| POST | `/api/auth/resend-verification` | Nouveau code (délai 60 s) |
| POST | `/api/auth/login` · `/refresh` · `/logout` · `/logout-all` | Sessions |
| POST | `/api/auth/forgot-password` · `/reset-password` | Mot de passe oublié par code |
| GET | `/api/auth/me` | Profil, crédits, structures |
| GET | `/api/admin/organizations?status=pending` | File de vérification (modérateurs) |
| POST | `/api/admin/organizations/:id/decision` | Approuver / Refuser |
| POST | `/api/leads` · GET `/api/leads/mine` | Demandes (toutes rubriques) et suivi praticien |
| GET/POST | `/api/admin/crm/leads…` · `/api/admin/crm/stats` · `/api/admin/crm/config/…` | CRM : pipeline, activités, attribution, statistiques, étapes, motifs, règles |
| GET/POST | `/api/notifications` · `/read` | Notifications dans l'application |
| GET/PUT | `/api/admin/settings/:key` | Réglages (super admin) |
| GET | `/api/immo/meta` · `/listings` · `/listings/:slug` · `/barometer` | Immo public : recherche, fiche, baromètre |
| POST | `/api/immo/listings/:id/contact` | Contact (lead), avec ou sans compte : un visiteur ajoute `name`, `email`, `phone` (limité à 10/h par IP et 5/h par email, champ piège `website`). Réponse `201 { reference, lead: { id, reference } }` |
| POST | `/api/immo/listings/:id/favorite` · `/report` · GET `/phone` | Favoris, signalement, téléphone si contact direct |
| GET/POST/PATCH | `/api/immo/my-listings…` (photos, submit, renew, archive) | Espace annonceur |
| GET/POST | `/api/admin/moderation/listings…` · `/reports…` | Modération et signalements |
| GET/POST | `/api/transfer/…` · `/api/admin/transfer/access-requests…` | Cessions anonymes, NDA, pré-qualification, data room, estimation, financement |
| GET | `/api/files/:token` | Téléchargement d'un document privé (lien signé 5 min) |
| GET/POST | `/api/finance/meta` · `/simulate` · `/capacity` · `/requests…` | Simulateur, capacité, demandes et pièces |
| GET/POST | `/api/equip/meta` · `/products` · `/compare` · `/requests` · `/my-resales…` | Catalogue, comparateur, demandes, revente praticien |
| GET/POST/PATCH | `/api/admin/equip/categories…` · `/products…` · `/import` · `/resales/:id/verify` | Gestion du catalogue, import, vérification |
| GET/POST/PUT | `/api/lab/meta` · `/labs` · `/my-labs/:orgId/profile` · `/orders…` · `/files/:docId/link` | Wisal Lab : annuaire des laboratoires, bons de travail, suivi, messages, PDF (voir `docs/rubriques/lab.md`) |
| GET/PUT/POST | `/api/admin/team-notifications/…` · `/api/admin/promotions/…` · POST `/api/promotions/events` | Notifications de l'équipe par catégorie, encart « À la une » et sa mesure (voir `docs/rubriques/notifications-admin.md`) |
| GET/POST/PATCH | `/api/career/…` · `/api/campus/…` · `/api/admin/campus/…` | Offres d'emploi, candidatures, CVthèque ; espace étudiants Campus (voir `docs/rubriques/career.md`) |
| GET | `/api/cms/pages/:type/:slug?locale=ar&fallback=1` | CMS multilingue et textes légaux FR/AR (voir `docs/rubriques/legal.md`) |
| GET/POST | `/api/academy/…` · `/api/admin/academy/…` | Formations, sessions, inscriptions, liste d'attente (voir `docs/rubriques/academy.md`) |
| GET/PUT | `/api/media/…` (articles, guides, rubriques, RSS) · `/api/admin/media/…` | Wisal Media sur le CMS (voir `docs/rubriques/media.md`) |
| GET | `/api/immo/listings?nearLat=&nearLng=&radiusM=` · `neighborhood=` · `bbox=` · `polygon=` · `sort=distance` · `/api/geo/…` · `/api/admin/geo/…` | Recherche géographique PostGIS et quartiers (voir `docs/rubriques/postgis.md`) |
| GET/POST/PUT | `/api/pros/…` · `/api/projects/…` · `/api/inspirations` · `/api/admin/designbuild/…` | Design + Build : annuaire de pros, briefs et devis, galerie (voir `docs/rubriques/design-build.md`) |
| GET/POST/PATCH | `/api/supply/…` · `/api/admin/supply/…` · `/api/payments/…` · `/api/admin/payments/…` · `/api/payments/cmi/…` | Boutique Supply, commandes, devis et reçus PDF ; paiements CMI communs (voir `docs/rubriques/supply.md`) |
| GET/POST/PUT | `/api/geo/provider` · `/usage` · `/autocomplete` · `/place/:placeId` · `/reverse` · `/search` · `/api/admin/geo/usage` · `/metrics` · `/settings` | Cartes et adresses : Google d'abord, bascule automatique vers la carte Wisal (voir `docs/10-cartes.md`) |
| GET/PUT | `/api/seo/sitemap` · `/sitemap/:section` · `/cities` · `/rubrics` · `/api/admin/seo/missing` · `/rubrics` | Plan du site par rubrique, pages villes, réglages SEO, contenus sans description |
| GET | `/health` · `/health/live` | Santé |

Erreurs : toujours `{ code, message, details? }`, message en français.

## Déploiement
Dépôt séparé **[bicher20/wisal-deploy](https://github.com/bicher20/wisal-deploy)** (guide de mise en ligne, compose Dokploy, sauvegardes, versions déployées). Ce dépôt fournit le `Dockerfile` de l'API et le contrat des variables d'environnement `env.schema.json` (`npx tsx scripts/env-schema.ts --write` après tout changement de `src/config/env.schema.ts`).
