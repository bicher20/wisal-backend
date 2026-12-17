# AGENTS.md — wisal-backend

Instructions pour toute IA ou tout développeur qui travaille sur ce dépôt. À lire en entier avant d'écrire du code.

## Le projet
Wisal est une plateforme web pour les professionnels du dentaire au Maroc. Objectif business : **générer des leads**. Gratuite pour les cabinets et les candidats ; payée par les partenaires (fournisseurs, banques, agences, organismes…) qui reçoivent des demandes qualifiées.

Trois dépôts privés :
- `bicher20/wisal-backend` — API (ce dépôt) + **documentation de référence dans `docs/`**
- `bicher20/wisal-front` — site public
- `bicher20/wisal-admin` — back-office et CRM

Responsable projet : Marouane. Langue du projet, du code commenté et des contenus : **français**.

## Avant toute chose, lire
1. `docs/00-decisions.md` — toutes les décisions (fait foi)
2. `docs/01-audit-projets-flint.md` — erreurs à ne pas reproduire
3. `docs/02-cahier-technique.md` — modèle de données, moteur de leads, critères d'acceptation (⚠️ ancien ordre des phases)

## Phases (ordre de référence)
1. **Phase 1 : Immo, Transfer, Finance, Equip** + le socle (comptes, OTP par email, profil cabinet, moteur de leads, CRM, automatisations, CMS, back-office)
2. Phase 2 : Career, Academy
3. Phase 3 : Design, Build, Supply, Campus, Lab, Media

**Règle absolue :** on ne démarre pas une phase tant que la précédente n'est pas terminée, testée et sans bug.

## Stack
- Express 5, TypeScript **strict**, Node LTS
- PostgreSQL + Prisma (migrations versionnées uniquement, jamais de SQL à la main hors migration)
- Redis + BullMQ pour toute tâche planifiée ou asynchrone (relances, alertes, routage des leads, emails) — **pas de node-cron dans le processus web**
- Zod pour toute validation d'entrée
- Resend pour les emails ; OTP **par email** (pas de SMS) ; WhatsApp plus tard
- Déploiement : Docker Compose + Caddy (HTTPS automatique) sur un VPS

## Structure
```
src/
  config/env.ts          variables d'environnement validées par Zod au démarrage (crash si manquante)
  modules/<domaine>/     *.routes.ts · *.controller.ts · *.service.ts · *.schema.ts
  shared/
    middlewares/         auth · rbac · validate · rateLimit · csrf · errorHandler
    utils/               AppError · asyncHandler · logger · crypto
    jobs/                files et workers BullMQ
prisma/                  schema.prisma · migrations/ · seeds/
tests/
```
Chaîne obligatoire : **route → validation Zod → contrôleur → service → Prisma**. Un contrôleur n'appelle jamais Prisma directement. Une rubrique = un module + sa configuration (voir le cahier technique) ; toute demande passe par le service de leads.

## Règles de sécurité (non négociables)
- Limites de tentatives : globale sur `/api`, renforcée sur inscription, connexion, OTP, formulaires publics.
- OTP : générateur cryptographique (`crypto.randomInt`), **stocké haché**, expiration courte, usage unique, nombre d'essais limité.
- Sessions : jeton d'accès court + renouvellement, révocable côté serveur (déconnexion, compte désactivé).
- Cookies : httpOnly, secure en prod, `SameSite=Lax`, protection CSRF sur les requêtes qui modifient des données.
- Upload : type détecté par le contenu (pas le MIME du navigateur), images réencodées, **SVG interdits**, nom en UUID, en-tête `nosniff`, servis hors du domaine des cookies.
- Aucune donnée personnelle transmise à un partenaire sans consentement explicite et horodaté pour ce partenaire.
- Contenu riche saisi dans l'admin : nettoyé (sanitize) avant stockage ou affichage.
- Erreurs : `AppError` ; jamais de message technique renvoyé au client en production.
- Secrets : uniquement dans `.env` (jamais commité) ; `.env.example` commité et tenu à jour. Ne jamais demander ni écrire une clé dans le chat ou le code.
- Mise à jour d'enregistrements : jamais de colonnes construites depuis les clés d'un objet reçu ; passer par le schéma Zod puis Prisma.

## Qualité
- Tests (unitaires + API) pour chaque fonctionnalité ; CI GitHub Actions : lint, typecheck, tests, build.
- Route `/health`, logs structurés.
- Commits petits et explicites, en français.
- Toute nouvelle décision : ajoutée et datée dans `docs/00-decisions.md`, dans le même commit.

## Méthode
- **S'inspirer des meilleures plateformes avant de coder une rubrique** (benchmark consigné dans `docs/`).
- Données de démonstration réalistes mais inventées ; ne jamais recopier les annonces ou photos d'autres sites.
- Le client doit pouvoir modifier tous les contenus (blog, guides, FAQ, textes et visuels des sections, pages ville) depuis l'admin : prévoir les API CMS correspondantes.
