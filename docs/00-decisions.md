# Wisal — Journal des décisions projet

Dec 17, 2026 @Marouane

## Périmètre et phases

Wisal est une plateforme dentaire marocaine dont l’objectif est de générer des leads : gratuite pour le cabinet et le candidat, payée par les partenaires. Le développement repart de zéro (nouveau code), en s’inspirant des projets FlintSolutions existants.

| Phase | Rubriques | Statut |
| --- | --- | --- |
| 1 | Immo, Transfer, Finance, Equip | Décidée le 17/12/2026, à la demande du client |
| 2 | Career, Academy | Ensuite |
| 3 | Design, Build, Supply, Campus, Lab, Media | Plus tard, ordre à préciser |

- On peut préparer le socle de tout le périmètre, mais **on ne démarre pas une phase tant que la précédente n’est pas terminée, propre, testée et sans bug**.
- Socle commun livré dès la phase 1 : comptes, OTP par email, profil cabinet, moteur de leads et CRM, automatisations, back-office, gestion de contenu.
- Crédits au lancement : offerts à l’inscription et par parrainage, packs payés par virement et crédités par l’admin. Paiement en ligne CMI plus tard (déjà intégré sur allmedicaldental, réutilisable).
- Le PDF client, l’offre et le cahier technique présentent encore l’ancien ordre (Career + Academy d’abord) : mise à jour reportée, pas prioritaire.

## Architecture technique et déploiement

Trois dépôts privés séparés, comme sur allmedicaldental, créés le 17/12/2026 sur le compte GitHub bicher20.

| Brique | Choix | Dépôt |
| --- | --- | --- |
| Site public | Next.js 16 (App Router), Tailwind CSS 4, shadcn/ui | [bicher20/wisal-front](https://github.com/bicher20/wisal-front) |
| Back-office et CRM | Next.js 16, Tailwind CSS 4, shadcn/ui | [bicher20/wisal-admin](https://github.com/bicher20/wisal-admin) |
| API | Express 5, TypeScript strict, validation Zod, Prisma | [bicher20/wisal-backend](https://github.com/bicher20/wisal-backend) |
| Base de données | PostgreSQL | — |
| Automatisations | Redis + BullMQ (relances, alertes, routage des leads, emails) | — |
| Emails et OTP | OTP par email (pas de SMS), Resend | — |
| WhatsApp | Plus tard, numéro fourni par Marouane | — |
| Déploiement | VPS avec Docker Compose + Caddy (HTTPS automatique), une commande pour installer ou mettre à jour, sauvegarde quotidienne de la base | — |

**Structure du backend** (le meilleur d’allmedicaldental et d’UCPE) :

- `src/modules/<domaine>/` : routes, contrôleur, service, schéma Zod pour chaque module (auth, cabinets, leads, crm, partners, rubriques, immo, transfer, finance, equip, uploads, notifications, cms, admin).
- `src/shared/` : middlewares (auth, permissions par page, validation, limites de tentatives, CSRF, gestion des erreurs), utilitaires (AppError, logger, crypto), files de tâches.
- `prisma/` : schéma, migrations versionnées, données de démonstration.
- Règle : routes → validation → contrôleur → service → Prisma. Un contrôleur ne touche jamais la base directement.
- Dès le premier commit : tests, CI, Dockerfile, `.env.example` commité, route `/health`, variables d’environnement vérifiées au démarrage.

## Sécurité : leçons de l’audit

Audit du 17/12/2026 des dépôts [allmedicaldental](https://github.com/FlintSolutions/allmedicaldental), [allmedicaldental\_admin](https://github.com/FlintSolutions/allmedicaldental_admin), [allmedicaldental\_backend](https://github.com/FlintSolutions/allmedicaldental_backend) et de l’archive UCPE backend. Chaque faiblesse trouvée devient une règle obligatoire pour Wisal.

| Faiblesse constatée | Projet | Règle Wisal |
| --- | --- | --- |
| `express-rate-limit` installé mais jamais branché : OTP et connexion forcables | allmedical | Limites de tentatives globales et renforcées sur auth et OTP (modèle UCPE) |
| Zod installé, utilisé zéro fois | allmedical | Schéma Zod obligatoire sur chaque route ; rien n’entre sans validation |
| Type de fichier déclaré par le navigateur, extension d’origine conservée, SVG acceptés | les deux | Type détecté par le contenu, images réencodées, SVG interdits, en-tête nosniff, fichiers servis hors du domaine des cookies |
| Jeton de 7 jours sans renouvellement ni révocation | les deux | Session courte + renouvellement, révocable à la déconnexion |
| Cookies `SameSite=None` sans jeton anti-CSRF | les deux | `SameSite=Lax` (même domaine) + protection CSRF |
| OTP et codes générés avec `Math.random`, OTP stockés en clair | allmedical | Générateur cryptographique, OTP hachés, nombre d’essais limité |
| Crons dans le processus web | allmedical | Files de tâches BullMQ, exécutées une seule fois même avec plusieurs instances |
| HTML de l’admin injecté sans nettoyage | allmedical | Contenu riche nettoyé avant affichage |
| Schéma SQL en deux versions qui divergent | UCPE | Migrations Prisma versionnées uniquement |
| Origines CORS en dur, `.env.example` ignoré par Git | UCPE | Configuration par variables d’environnement, `.env.example` commité |
| Ni tests, ni CI, ni Docker | les deux | Tests, CI et Docker dès le premier commit |

**À conserver des projets existants :** helmet, CORS restreint, cookies httpOnly, bcrypt coût 12, OTP à usage unique avec expiration, rôles admin avec droits fins, aucun secret commité, signature vérifiée du paiement CMI, gestion des erreurs AppError, logs structurés, route `/health`, noms de fichiers en UUID, permissions par page pour les employés.

## Design, UI et identité

- **Style :** pro et sobre, inspiré des meilleures plateformes. La lisibilité et la recherche d’une grande plateforme d’annonces (filtres clairs, carte et liste côte à côte, fiches denses mais aérées), plus les codes de confiance du médical (badges « vérifié », profils complets).
- **Pas de « look IA » :** un fichier de règles de design dans le dépôt front, que tout le code respecte. Interdits : dégradés décoratifs, texte en dégradé, mode sombre « néon », rangées de grandes icônes arrondies au-dessus des titres, emojis, animations rebondissantes, contenus génériques.
- **Composants :** shadcn/ui (code possédé par le projet), carte avec Leaflet pour l’immobilier.
- **Appareils :** mobile, tablette et ordinateur au même niveau de soin, testés sur les trois.
- **Identité :** proposer 2 à 3 pistes de logo et de charte, présentées sur de vrais écrans Wisal ; le client choisit.
- **Visuels :** données de démonstration réalistes mais inventées, photos libres de droits en attendant celles du client. On analyse la structure des plateformes de référence (champs, filtres, catégories), sans recopier leurs annonces ni leurs photos.
- **Références étudiées :** au Maroc, [Mubawab](https://www.mubawab.ma/fr/study-guide) (leader de l’immobilier, FR/AR, guides chiffrés des prix au m²) et Sarouty (annuaire des agences) ; un benchmark par rubrique est à faire avant chaque développement.

## SEO, GEO et contenus

| Sujet | Décision |
| --- | --- |
| Langue | Français seul au lancement (arabe plus tard) |
| Pages par ville et rubrique | Oui, générées automatiquement (ex. « Local pour cabinet dentaire à louer à Casablanca »), publiées seulement quand elles contiennent assez d’annonces |
| Robots des IA | Tous autorisés, pour un maximum de visibilité dans ChatGPT, Perplexity, Gemini et Claude |
| GEO | Fichier `llms.txt`, données structurées JSON-LD typées (schema-dts), guides factuels et chiffrés, FAQ |
| SEO technique | Sitemap, robots.txt et métadonnées générés par Next.js, rendu serveur des pages publiques |
| Rédaction | Claude rédige et publie les premiers contenus (blog, guides, FAQ, baromètre des prix) |
| Modification | **Le client, propriétaire de l’application, peut tout modifier depuis l’admin** : blog, guides, FAQ, textes et visuels de chaque section, pages ville |

## Règles de fonctionnement et méthode

1. **S’inspirer des meilleurs avant de lancer quoi que ce soit :** un benchmark des plateformes de référence pour chaque rubrique, avant le moindre code.
2. **Une phase à la fois :** la phase suivante ne démarre que quand la précédente est propre, testée et sans bug.
3. **Tests et recette :** tests automatiques à chaque fonctionnalité, environnement de test avant la production, recette par Marouane en fin de phase.
4. **Secrets :** les clés (Resend, VPS, Stitch, WhatsApp) sont saisies par Marouane dans les fichiers de configuration, jamais collées dans le chat.
5. **Ordre de travail de la phase 1 :** benchmark par rubrique, identité visuelle (2 à 3 pistes), règles de design et design system, socle backend, puis Immo, Transfer, Finance et Equip une par une, avec l’admin et le front.
6. **Ce qui dépend du client ou de Marouane :** comptes des services payants (VPS, Resend, WhatsApp), contenus et partenaires réels, validation à chaque étape.

## Questions ouvertes

Questions posées le 17/12/2026 pour la phase 1, à cocher une fois tranchées.

**Réponses du 17/12/2026 :**

| Rubrique | Décision |
| --- | --- |
| Immo | Publient : agences immobilières, praticiens et propriétaires, et l’équipe Wisal. Annonces modérées avant publication. |
| Transfer | Mise en relation qualifiée **et** accompagnement de la cession, sur le modèle des meilleures plateformes du secteur (benchmark à faire). |
| Finance | Les banques et sociétés de leasing sont déjà partenaires, mais **toutes les demandes passent par l’équipe Wisal** avant transmission. Modèle inspiré des meilleurs comparateurs. |
| Equip | Catalogue d’exemple créé sur le modèle des meilleurs sites ; l’équipe Wisal ajoute autant de produits qu’elle veut depuis l’admin. |
| Principe général | Le client peut modifier tout ce qu’il veut depuis l’admin. |

**Tranchées ensuite le 17/12/2026 :**

- [x] Leads

  Toutes les alertes : email à chaque nouveau lead, tableau de bord CRM avec compteur, résumé quotidien par email, notifications dans l’application, WhatsApp plus tard. Compléter avec les pratiques des meilleurs CRM (attribution, rappels, délais de traitement).
- [x] Espace partenaire

  Pas au lancement : tout passe par l’équipe Wisal, qui transmet aux partenaires par email. Espace partenaire dans une phase suivante.
- [x] Domaine et VPS

  Rien n’est prêt : on développe d’abord, on choisit le domaine et l’hébergeur avant la mise en ligne.

## Liens et ressources du projet

**Source de vérité :** le dossier `docs/` du dépôt [bicher20/wisal-backend](https://github.com/bicher20/wisal-backend), avec un fichier `AGENTS.md` dans chaque dépôt pour qu’une autre IA ou un autre développeur puisse reprendre le projet. Ce journal en est la version lisible ; en cas d’écart, le dépôt fait foi.

| Ressource | Lien |
| --- | --- |
| Offre et avenant (ancien ordre des phases) | [Wisal — Proposition d’extension](https://claude.ai/artifact/PnMLoJwUwjNYmK5Stbwx7L) |
| Cahier technique développeur (ancien ordre des phases) | [Wisal — Cahier technique](https://claude.ai/artifact/KUrVsk1BE5639ZH41HrC47) |
| Vidéo des 12 rubriques | [Animation Wisal](https://claude.ai/artifact/RMkDYj3DdJgHy1utdQq3E4) |
| Maquettes DSPACE (Stitch) | [Projet Stitch](https://stitch.withgoogle.com/projects/17147890858498180759) |
| Projet de référence | [allmedicaldental.ma](https://allmedicaldental.ma/) |
