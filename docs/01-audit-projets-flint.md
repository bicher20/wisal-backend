# Audit des projets FlintSolutions (17/12/2026)

Objectif : identifier ce qu'il faut reprendre et ce qu'il ne faut pas reproduire sur Wisal.

Projets audités :
- allmedicaldental (site public), allmedicaldental_admin, allmedicaldental_backend — https://github.com/FlintSolutions
- ucpe-backend (archive fournie par Marouane)

## Stack constatée

| Projet | Front | Admin | Backend | Base |
|---|---|---|---|---|
| allmedicaldental | Next.js 16 (App Router, Turbopack), React 19, Tailwind 4, zustand | Next.js 16 | Express 5, TypeScript strict, Prisma 6, Resend, CMI, node-cron, passport Google | MySQL (45 migrations Prisma) |
| UCPE | (front sur Vercel, non audité) | — | Express 5, TypeScript, mysql2 brut (sans ORM), express-validator, winston, morgan | MySQL (SQL brut) |

## allmedicaldental — points forts
- 3 dépôts séparés, TypeScript partout, backend découpé par domaine (`src/modules/*`, `src/shared/*`).
- Migrations Prisma versionnées et commitées.
- helmet, CORS limité à `CLIENT_URL` et `ADMIN_URL`, cookies httpOnly + secure en production, bcrypt coût 12.
- OTP : expiration 10 min, usage unique, l'émission d'un nouveau code invalide les précédents.
- Admin : rôles, privilèges fins, super-admin ; compte désactivé coupé à chaque requête (`isActive`).
- Aucun secret dans l'historique Git ; seeds lisant les variables d'environnement.
- Paiement CMI : vérification de la signature SHA-512 du retour de paiement.
- Taille des fichiers téléversés limitée (5 Mo images, 20 Mo PDF).

## allmedicaldental — points faibles
1. `express-rate-limit` installé mais jamais utilisé : OTP à 6 chiffres et connexion sans limite d'essais.
2. Zod installé, utilisé zéro fois : aucune validation des entrées.
3. Upload : type MIME fourni par le navigateur, extension d'origine conservée, fichiers servis depuis `api.` alors que les cookies sont partagés sur le domaine (`COOKIE_DOMAIN`) → risque de XSS stocké.
4. JWT 7 jours sans renouvellement ni révocation (les refresh tokens ont été supprimés par migration) ; la déconnexion n'invalide rien.
5. Cookies `SameSite=None` en production sans jeton anti-CSRF.
6. OTP, codes de commande et de devis générés avec `Math.random` ; OTP stockés en clair.
7. Crons (`node-cron`) exécutés dans le processus web : doublons si plusieurs instances.
8. `dangerouslySetInnerHTML` sur le titre du carrousel (contenu saisi dans l'admin, non nettoyé).
9. Ni tests, ni CI, ni Docker, ni route de santé ; logs en `console.log` ; pas de README admin et backend.
10. Dépendances : bcrypt et bcryptjs en double ; versions de Next différentes entre front et admin ; 39 balises `<img>` brutes (pas d'optimisation Next) ; `NEXT_PUBLIC_API_URL ?? ""` échoue silencieusement.

## UCPE — points forts (à reprendre)
- Limites de tentatives branchées : globale 300 req/min, auth 20 essais / 15 min.
- Validation des entrées (express-validator) + middleware `validate` qui renvoie les erreurs champ par champ.
- `AppError` (erreurs prévues vs bugs) + gestionnaire global qui masque le message technique en production.
- Logs winston + morgan, route `/health`, 404 JSON.
- Cookies signés, noms de fichiers en UUID.
- Permissions par page pour les employés.

## UCPE — points faibles
- SVG acceptés à l'upload (XSS possible).
- Schéma en deux versions divergentes (`ucpe.sql` et `migrate.ts`, rôles différents).
- `UPDATE ... SET ${fields}` construit depuis les clés de l'objet reçu : sûr seulement si chaque DTO est filtré.
- Origines CORS en dur, dont certaines mal formées.
- JWT 7 jours, `SameSite=None`, aucune révocation.
- `.env.example` ignoré par Git ; bibliothèque `xss` installée mais inutilisée ; logs écrits sans rotation dans le dossier de l'app.
- Ni tests, ni CI, ni Docker.

## Règles qui en découlent pour Wisal
Voir la section « Sécurité » de `00-decisions.md` et la section « Règles de sécurité » de `AGENTS.md`.

## Ajout du 17/12/2026 : `FlintSolutions/ucpe-frontend`

Vite + React 19 (application monopage), Tailwind 3, React Router 7, GSAP, ApexCharts, Lucide ; déployé sur Vercel avec réécriture de toutes les URL vers `index.html`. Environ 21 500 lignes.

**À reprendre**
- Client d'API unique (`services/api.ts`) : `fetch` avec `credentials: 'include'` (cookies httpOnly, pas de jeton dans `localStorage`) et une classe `ApiError` (message, statut, code). Wisal garde ce principe, avec le même format d'erreur `{ code, message, details }` côté backend.
- Jetons de thème centralisés (`themeTokens.tsx`), images converties en WebP (script dédié).
- Espaces praticien (favoris, devis, profil) et admin (produits, variantes, catégories, devis, blog, codes promo, équipe, emails de notification) : bonne liste de fonctions à couvrir.

**À ne pas reproduire**
- Application monopage rendue côté navigateur : mauvais pour le SEO et le GEO (pages vides pour les robots). Wisal : Next.js avec rendu serveur.
- Admin embarqué dans le même code que le site public : l'admin de Wisal est un dépôt séparé.
- Fichiers géants (page admin produits de 2 092 lignes, blog admin de 1 299 lignes) : découpage en composants et hooks.
- `dangerouslySetInnerHTML` sur le contenu des articles sans nettoyage visible : risque XSS. Wisal : contenu nettoyé à l'enregistrement et à l'affichage.
- Archives `.zip` de polices et une police en **version d'essai** (« Malinton Trial ») commitées : problème de licence. Wisal : polices sous licence libre (Google Fonts) uniquement.
- Pas de tests, pas de cache des données serveur, pas de bibliothèque de formulaires/validation.
