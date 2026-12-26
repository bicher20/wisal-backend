# AGENTS.md — wisal-backend

Instructions pour toute IA ou tout développeur qui travaille sur ce dépôt. À lire en entier avant d'écrire du code.

## Le projet
Wisal est une plateforme web pour les professionnels du dentaire au Maroc. Objectif business : **générer des leads**. Gratuite pour les cabinets et les candidats ; payée par les partenaires (fournisseurs, banques, agences, organismes…) qui reçoivent des demandes qualifiées.

Cinq dépôts, PUBLICS sur GitHub (aucun secret ni donnée réelle, même dans un essai ou un commentaire) :
- `bicher20/wisal-backend` — API (ce dépôt) + **documentation de référence dans `docs/`**
- `bicher20/wisal-front` — site public
- `bicher20/wisal-admin` — back-office et CRM
- `bicher20/wisal-deploy` — serveur et mise en ligne (Dokploy, Traefik, sauvegardes, scripts, guide, versions déployées)

Responsable projet : Marouane. Langue du projet, du code commenté et des contenus : **français**.

## Avant toute chose, lire
1. `docs/00-decisions.md` — toutes les décisions (fait foi)
2. `docs/01-audit-projets-flint.md` — erreurs à ne pas reproduire
3. `docs/02-cahier-technique.md` — modèle de données, moteur de leads, critères d'acceptation (⚠️ ancien ordre des phases)

## Phases (ordre de développement)
> Mise à jour 17/12/2026 : la plateforme sera **lancée publiquement avec toutes les rubriques**. Le développement suit toujours cet ordre, chaque phase terminée et testée avant la suivante.

1. **Phase 1 : Immo, Transfer, Finance, Equip** + le socle (comptes, OTP par email, profil cabinet, moteur de leads, CRM, automatisations, CMS, back-office)
2. Phase 2 : Career, Academy
3. Phase 3 : Design, Build, Supply, Campus, Lab, Media

**Règle absolue :** on ne démarre pas une phase tant que la précédente n'est pas terminée, testée et sans bug.

## Stack
- Express 5, TypeScript **strict**, Node LTS
- PostgreSQL + **Drizzle ORM** (schéma `src/db/schema.ts`, migrations générées par `npm run db:generate` dans `drizzle/`, jamais de SQL à la main hors migration). Prisma abandonné le 17/12/2026 (voir décisions).
- **OpenFGA** pour toutes les autorisations : modèle `authz/model.fga` + tests `authz/model.fga.yaml` ; changements de droits via `enqueueTuples` dans la transaction métier (outbox) ; contrôles via `check` / `requireRelation` uniquement.
- Redis + BullMQ pour toute tâche planifiée ou asynchrone (relances, alertes, routage des leads, emails) — **pas de node-cron dans le processus web**
- Zod pour toute validation d'entrée
- Resend pour les emails ; OTP **par email** (pas de SMS) ; WhatsApp plus tard
- Déploiement : **Dokploy** sur un VPS netcup, configuré dans le dépôt séparé **`bicher20/wisal-deploy`** (compose, Traefik, sauvegardes, guide, versions déployées `versions.env`). L'image de l'API se construit depuis ce dépôt (`Dockerfile`), branche d'environnement `production`/`recette` placée par `wisal-deploy/scripts/versions.sh` : ne jamais committer sur ces branches.
- Variables d'environnement : schéma Zod dans `src/config/env.schema.ts` ; après tout ajout ou changement, `npx tsx scripts/env-schema.ts --write` (contrat `env.schema.json` lu par la CI de wisal-deploy), puis ajouter la variable au compose de wisal-deploy.

- Contrat d'API : `api.contrat.json` (OpenAPI 3.1) est généré depuis les routes et les schémas Zod ; après tout ajout ou changement de route ou de schéma, `npm run api:contrat`. Une rupture (route, champ ou valeur retirés, champ devenu obligatoire) fait échouer la CI : voir `docs/contrat-api.md`.

## Structure
```
src/
  config/env.ts          variables d'environnement validées par Zod au démarrage (crash si manquante)
  db/                    schema.ts (Drizzle) · client.ts · migrate.ts
  modules/<domaine>/     *.routes.ts · *.controller.ts · *.service.ts · *.schema.ts
  modules/authz/         OpenFGA : check, listObjects, enqueueTuples, requireRelation
  modules/outbox/        traitement de l'outbox (worker)
  shared/
    middlewares/         auth · validate · rateLimit · csrf · errorHandler
    utils/               AppError · logger · crypto
    email/               mailer (Resend / boîte de test) · templates
    jobs/                Redis · files BullMQ
    storage/             couche de stockage (pilote local, S3 plus tard)
  server.ts · worker.ts  processus web et processus de tâches (séparés)
authz/                   model.fga · model.fga.yaml (tests) · model.json (généré)
drizzle/                 migrations SQL versionnées
env.schema.json          contrat des variables d'environnement (généré, lu par wisal-deploy)
api.contrat.json         contrat de l'API (généré, comparé aux appels du site et de l'admin)
tests/                   tests d'API sur base réelle + OpenFGA réel
```
Chaîne obligatoire : **route → validation Zod → contrôleur → service → Drizzle**. Un contrôleur n'appelle jamais la base directement. Une rubrique = un module + sa configuration (voir le cahier technique) ; toute demande passe par le service de leads.

## Règles de sécurité (non négociables)
- Limites de tentatives : globale sur `/api`, renforcée sur inscription, connexion, OTP, formulaires publics.
- OTP : générateur cryptographique (`crypto.randomInt`), **stocké haché**, expiration courte, usage unique, nombre d'essais limité.
- Sessions : jeton d'accès court + renouvellement, révocable côté serveur (déconnexion, compte désactivé).
- Cookies : httpOnly, secure en prod, `SameSite=Lax`, protection CSRF sur les requêtes qui modifient des données.
- Upload : type détecté par le contenu (pas le MIME du navigateur), images réencodées, **SVG interdits**, nom en UUID, en-tête `nosniff`, servis hors du domaine des cookies.
- Aucune donnée personnelle transmise à un partenaire sans consentement explicite et horodaté pour ce partenaire.
- Contenu riche saisi dans l'admin : nettoyé (sanitize) avant stockage ou affichage.
- Erreurs : `AppError` ; jamais de message technique renvoyé au client en production. Message à variables : `fmt('… {x} …', { x })` (jamais `${…}`). Après tout ajout ou changement de message : `npx tsx scripts/errors-extract.ts --write` (le texte devient modifiable dans l'admin, test en CI).
- Secrets : uniquement dans `.env` (jamais commité) ; `.env.example` commité et tenu à jour. Ne jamais demander ni écrire une clé dans le chat ou le code.
- Mise à jour d'enregistrements : jamais de colonnes construites depuis les clés d'un objet reçu ; passer par le schéma Zod (objets stricts) puis Drizzle.

## Qualité
- Tests (unitaires + API) pour chaque fonctionnalité ; CI GitHub Actions : lint, typecheck, tests, build.
- Route `/health`, logs structurés.
- Commits petits et explicites, en français.
- Toute nouvelle décision : ajoutée et datée dans `docs/00-decisions.md`, dans le même commit.

## Méthode
- **S'inspirer des meilleures plateformes avant de coder une rubrique** (benchmark consigné dans `docs/`).
- Données de démonstration réalistes mais inventées ; ne jamais recopier les annonces ou photos d'autres sites.
- Le client doit pouvoir modifier tous les contenus (blog, guides, FAQ, textes et visuels des sections, pages ville) depuis l'admin : prévoir les API CMS correspondantes.
