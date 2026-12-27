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

## Réponses au questionnaire d'alignement (17/12/2026)

Source : `06-questionnaire.md`. Règle : une case « Ta réponse » vide = ma recommandation est acceptée (97 questions sur 131). Ci-dessous, uniquement les écarts et précisions de Marouane, et ce que j'en retiens.

### Principe transversal : l'équipe Wisal a la main sur tout
- L'équipe Wisal a accès à toutes les rubriques (elle peut aussi publier des offres Career, des annonces, etc.).
- Presque chaque règle métier devient un **réglage dans l'admin** plutôt qu'une valeur codée en dur : gratuit/payant par compte, mode de contact, formules de rémunération, catégories, statuts et motifs CRM, affichage du catalogue All Medical Dental.
- Un changement de réglage s'applique automatiquement, sans redéploiement.

### Comptes, droits, crédits
- A1 : types de comptes = ceux du questionnaire + ceux observés chez les leaders (fournisseur, laboratoire, organisme de formation préparés pour les phases suivantes).
- A1 / G7 — autorisations : Marouane propose OpenFGA. Décision : couche d'autorisation unique `can(user, action, ressource)` dans le backend ; phase 1 en RBAC avec rôles et permissions **éditables dans l'admin** + contrôles de propriété ; interface compatible OpenFGA pour basculer quand arrivent les équipes multi-utilisateurs (agences avec plusieurs agents, partenaires). Évite un service de plus à exploiter au lancement. (À confirmer par Marouane.)
- A6 : vérification des agences sans bloquer : l'agence s'inscrit et prépare ses annonces tout de suite ; file « À vérifier » dans l'admin avec boutons **Approuver / Refuser** ; une fois l'agence approuvée, ses annonces suivantes sont publiées directement (modération a posteriori).
- A11 : ~~5 crédits~~ **10 crédits** à l'inscription (27/12/2026, voir plus bas).
- A12 : parrainage **3 crédits pour le parrain, 2 pour le filleul**.

### Immo
- B1, B5 : types de transaction et champs métier à compléter par benchmark des leaders avant de coder Immo.
- B6 : réglage par compte « gratuit / payant » géré par l'équipe Wisal.
- B9 : mode de contact réglable par l'équipe Wisal (annonce ou compte) ; par défaut, contact via Wisal.
- B11 : mise en avant « à la une » prévue, comptes éligibles choisis par l'équipe Wisal, **avec paiement en ligne** (CMI).
- B12 : baromètre des prix : démarrer en citant les sources publiques existantes (Mubawab, Agenz, Yakeey, indice IPAI de Bank Al-Maghrib), puis passer à nos propres données dès qu'il y a assez d'annonces.

### Transfer
- C4 : je rédige le NDA moi-même (relecture juridique toujours conseillée).
- C7 : plusieurs formules de rémunération proposées ; l'équipe Wisal choisit dans l'admin ; le système applique automatiquement la formule choisie.
- C11 : en plus de la data room, partage par email avec l'équipe Wisal (ou la personne habilitée) comme intermédiaire.
- C12 : « Financer cette reprise » envoie directement à l'équipe Wisal.

### Finance
- D8 : la rémunération éventuelle par les banques **n'est pas affichée** ; l'offre est conçue par l'équipe Wisal (le client vend aussi du matériel).
- D9 : Wisal est **intermédiaire uniquement**, sauf pour l'équipement : le client vend directement (il a le stock).

### Equip
- E1 : catégories et sous-catégories gérées par l'équipe Wisal.
- E2 : prix avec **coefficients** (marges/remises) appliqués automatiquement + import/mise à jour en masse par modèle Excel/CSV.
- E4 : revente de matériel par les praticiens autorisée si la qualité est vérifiée par l'équipe Wisal (tag « Vérifié par Wisal »).
- E12 : lien avec le catalogue All Medical Dental prévu techniquement, avec un interrupteur **désactivé par défaut**.

### CRM
- F6 : motifs de perte recommandés + statuts et motifs personnalisables par l'équipe ; l'admin définit l'impact de chaque qualification (scoring, relances, reporting).
- F11 : facturation des partenaires suivie « comme un vrai CRM, sans erreur ».

### Design, acquisition, conformité, technique
- H6 : **pas de mode sombre**.
- I5 : tout préparer pour la publicité payante (pixels sous consentement, UTM, conversions).
- J2 : **déclaration CNDP déjà faite**.
- J3 : hébergeur indifférent : OVH ou celui que je recommande.
- K3 : UCPE et All Medical Dental stockent les fichiers sur le disque du serveur (multer, dossier `/uploads`). Décision : même approche simple (volume Docker sur le VPS, inclus dans les sauvegardes) mais sécurisée — réencodage des images avec sharp, noms aléatoires, SVG refusés, en-têtes `nosniff` et servis depuis un domaine sans cookies — derrière une interface de stockage qui permet de passer à S3/R2 plus tard sans changer le code métier.
- K6 : les alertes techniques vont à **l'admin Wisal**.

### Phases 2 et 3
- L1 : l'équipe Wisal publie aussi des offres Career.
- L9 : Supply : tout est déjà branché sur All Medical Dental.
- L12 : **espace annonceurs prévu dès maintenant** : pages et emplacements dédiés, parcours annonceur, formules pour plusieurs annonceurs ; seule l'équipe Wisal intervient dessus.
- L14 : **français uniquement** (pas d'arabe ni de darija prévus).
- L15 : **pas d'ouverture à d'autres pays**.

## Mise à jour du 17/12/2026 (après le questionnaire)

### Lancement avec toutes les phases
- La plateforme sera **lancée publiquement avec les 12 rubriques** (phases 1, 2 et 3).
- Lecture retenue : le développement suit toujours l'ordre des phases, chaque phase terminée et testée avant la suivante ; seule la mise en ligne publique est commune. (Signalé à Marouane.)
- Conséquence : le modèle de données, les droits, l'espace annonceurs et le CMS couvrent dès le départ toutes les rubriques.

### Autorisations : OpenFGA dès le départ (remplace la décision A1/G7 précédente)
- Moteur d'autorisation **OpenFGA** (inspiré de Google Zanzibar, open source), conteneur dans le Docker Compose, stockage dans une base dédiée du même PostgreSQL.
- Modèle d'autorisation versionné dans le dépôt (`authz/model.fga`) avec ses tests (`fga model test`) exécutés en CI ; toute modification du modèle passe par une pull request.
- Types prévus : `platform` (équipe Wisal, accès global), `role` (rôles personnalisés créés depuis l'admin, membres via `role#assignee`), `organization` (cabinet, agence, fournisseur, laboratoire, organisme de formation, annonceur, avec owner / admin / member), et un type par objet métier (listing, transfer_deal, data_room, document, lead, product, job_offer, course, ad_campaign, page…).
- Les rôles et leurs permissions restent **éditables dans l'admin** : l'admin écrit des tuples OpenFGA, il ne modifie pas le modèle.
- Cohérence base ↔ OpenFGA : **outbox transactionnelle** (le tuple est écrit dans la même transaction Prisma que l'objet, un worker BullMQ le pousse vers OpenFGA avec reprise sur erreur) ; job de réconciliation nocturne qui compare et signale tout écart.
- Point d'entrée unique dans le backend : `authz.check(user, relation, objet)` et `authz.listObjects(...)` pour filtrer les listes ; refus par défaut si OpenFGA ne répond pas.
- Chaque changement de droits est tracé dans le journal d'audit.

### Stockage des fichiers : sur le serveur au lancement, stockage externe au-delà d'un seuil (décision de Marouane, remplace K3)
- Au lancement : fichiers sur le disque du VPS, dans un volume Docker dédié, en dehors du code.
- Dès le départ, une couche `storage` unique dans le backend (pilote « disque local » maintenant, pilote « S3 » prêt) : passer à Cloudflare R2 ou OVHcloud Object Storage = changer de pilote + script de migration, sans toucher au code métier.
- Deux zones séparées sur le disque :
  - `public/` : photos d'annonces, produits, blog, logos — servies par Caddy sur un sous-domaine sans cookies (ex. `media.wisal.ma`), avec `X-Content-Type-Options: nosniff` et cache long ;
  - `private/` : data rooms, NDA, pièces de vérification, CV, documents Finance — jamais servies directement ; téléchargement uniquement via le backend après `authz.check` OpenFGA, par lien signé de courte durée (5 min).
- Envoi : quarantaine, vérification du vrai type (octets magiques), antivirus ClamAV, réencodage des images avec sharp (WebP/AVIF, plusieurs tailles, EXIF/GPS supprimés), noms aléatoires, SVG refusés, tailles limitées.
- Sauvegarde quotidienne chiffrée des fichiers **hors du VPS**, avec la base ; test de restauration mensuel.
- Migration vers le stockage externe **préparée dès le développement**, validée par Marouane le 17/12/2026 (voir règles ci-dessous).

#### Règle de bascule (quand migrer)
Alerte automatique dans la supervision et dans l'admin Wisal dès qu'**un** de ces seuils est atteint ; la décision de migrer se prend ensemble à ce moment-là :
- Disque : occupation > 70 % (alerte), > 85 % (migration à lancer sans attendre).
- Volume : plus de 100 Go de fichiers, ou croissance qui ferait atteindre 85 % en moins de 60 jours (projection calculée chaque semaine).
- Performance : temps de réponse des images (p95) > 300 ms, ou temps de chargement des pages (LCP p75) > 2,5 s sur 7 jours, avec le stockage identifié comme cause.
- Charge : utilisation des entrées/sorties disque > 60 % en moyenne aux heures de pointe.
- Architecture : besoin d'un deuxième serveur applicatif (les fichiers doivent alors être partagés).

#### Comment la migration fonctionne (sans interruption)
1. **Brancher le fournisseur** : saisir dans l'admin (ou le `.env`) les paramètres du stockage externe (R2 ou OVH) ; un test de connexion écrit, lit et supprime un fichier témoin.
2. **Écriture double** : à l'activation, tout nouveau fichier est écrit à la fois sur le disque et chez le fournisseur.
3. **Copie en arrière-plan** : un job BullMQ copie les fichiers existants par lots, avec reprise après coupure, limitation de débit et barre de progression dans l'admin.
4. **Vérification** : chaque fichier copié est contrôlé par empreinte (SHA-256) ; rapport des écarts, recopie automatique.
5. **Bascule de lecture** : quand 100 % est vérifié, les liens publics pointent vers le CDN du fournisseur et les fichiers privés sont servis par URL signée du fournisseur ; l'ancien chemin redirige (301) pour ne casser ni le SEO ni les liens existants.
6. **Délai de sécurité** : les fichiers restent sur le serveur 30 jours ; retour arrière en un clic pendant ce délai.
7. **Allègement du serveur** : après les 30 jours et une dernière vérification, suppression des fichiers locaux (avec confirmation dans l'admin) ; le disque est libéré.

Toute la chaîne (écriture double, copie, vérification, bascule, retour arrière) est couverte par des tests automatiques avec un stockage S3 de test (MinIO) en CI.

## Socle backend livré (17/12/2026)

- **ORM : Drizzle au lieu de Prisma — confirmé par Marouane le 17/12/2026** après comparaison (avantages/inconvénients présentés). Règle retenue : **tout choix technique de ce type est soumis à Marouane avant d'être appliqué.** Prisma 7 télécharge un moteur binaire (`binaries.prisma.sh`) pour les migrations : bloqué dans l'environnement de développement et source de fragilité dans les builds Docker. Drizzle est 100 % TypeScript (aucun binaire), génère des migrations SQL lisibles et versionnées, et reste typé de bout en bout. Même base PostgreSQL, mêmes principes (migrations uniquement, pas de SQL à la main).
- **Sessions** : jeton d'accès JWT 15 min (cookie httpOnly) + jeton de renouvellement opaque 30 jours (cookie httpOnly limité à `/api/auth`), haché en base, en rotation à chaque usage ; réutilisation d'un ancien jeton = révocation de toute la famille + audit. Chaque requête vérifie la session en base : déconnexion et désactivation immédiates.
- **Inscription** : réponse identique que l'email existe ou non ; code OTP 6 chiffres par email, haché (HMAC + secret serveur), 10 min, 5 essais, délai de 60 s entre deux envois ; crédits de bienvenue et de parrainage versés à la confirmation de l'email (idempotent).
- **Mots de passe** : Argon2id (paramètres OWASP), 10 caractères min. avec lettre et chiffre ; temps de réponse identique pour un email inconnu.
- **CSRF** : double soumission (cookie `wisal_csrf` + en-tête `X-CSRF-Token`) sur toutes les requêtes qui modifient des données, en plus de `SameSite=Lax` et de CORS limité au site et à l'admin.
- **Réglages modifiables par l'équipe Wisal** : table `settings` avec schéma et valeur par défaut par clé (crédits de bienvenue, parrainage…).
- **Tests** : base PostgreSQL réelle remise à zéro + serveur OpenFGA officiel en mémoire ; 41 tests verts ; CI GitHub Actions (lint, types, tests du modèle OpenFGA, migrations à jour, tests, build, image Docker publiée sur ghcr.io).
- **Audit du dépôt `FlintSolutions/ucpe-frontend`** ajouté à `01-audit-projets-flint.md`.

## Moteur de leads et CRM livrés (17/12/2026)

- Un seul moteur pour les 12 rubriques : chaque demande (`POST /api/leads`) porte sa rubrique, son type, l'objet concerné, la source (UTM, page d'arrivée, référent) et le consentement horodaté au partage avec les partenaires.
- **Étapes du pipeline** (Nouveau, Contacté, Qualifié, Transmis au partenaire, Devis/offre, Gagné, Perdu) et **motifs de perte** (avec impact : exclusion du taux de conversion, relance après N jours) fournis par défaut ; l'équipe Wisal ajoute les siens depuis l'admin.
- **Attribution automatique** par rubrique et ville, en tour de rôle entre les commerciaux désignés ; file commune sinon.
- **SLA** en minutes ouvrées par rubrique (Finance/Transfer 60, Immo/Equip 240…), heures ouvrées et jours fériés réglables (fuseau Africa/Casablanca ; les fêtes religieuses, dont la date varie, sont à ajouter chaque année dans l'admin). Un appel, un email ou un message WhatsApp enregistré arrête le chrono ; contrôle planifié à l'échéance + balayage toutes les 15 min ; escalade unique (notification + email équipe).
- **Alertes** : accusé de réception au praticien, email au commercial attribué et à l'équipe, notifications dans l'application, résumé quotidien à 8 h.
- **Droits** : un membre « sales » voit tout ; un autre membre de l'équipe ne voit que ses leads attribués (OpenFGA). Transmission à un partenaire bloquée sans consentement. Facturation des partenaires suivie (statut facturé + audit).
- **Tableau de bord** : volume par rubrique et par source, délai moyen de premier contact, taux de SLA respecté, taux de conversion, répartition par commercial.
- Correctif : l'outbox compare son échéance à l'horloge de la base (évite qu'un droit tout juste écrit soit traité un cycle trop tard).

## Rubrique Immo livrée côté API (17/12/2026)

- **Annonces génériques** (`listings`) communes à toutes les rubriques : les champs propres à chaque rubrique sont dans `details`, validés par le schéma de la rubrique. Immo est la première ; Transfer, Equip (occasion), Career… réutilisent le même socle (modération, photos, favoris, signalement, expiration).
- **Immo** : transactions location, vente, cession de droit au bail, **location à temps partiel / partage de cabinet** ; biens local nu, plateau médical, cabinet équipé, local en centre médical, appartement ou villa à usage professionnel ; champs métier dentaire (arrivées d'eau, puissance électrique, nombre de salles, accessibilité, usage professionnel autorisé, créneaux disponibles…).
- **Publication** : brouillon → au moins 1 photo → modération (refus motivé obligatoire) → en ligne 60 jours, rappel 7 jours avant expiration, prolongation en un clic. Agence vérifiée : publication directe. Toute modification d'une annonce publiée repasse en modération (sauf annonceur vérifié).
- **Comptes autorisés à publier** : praticiens, agences, propriétaires, équipe Wisal.
- **Confidentialité** : adresse exacte jamais publiée (position arrondie à ~500 m) ; contact par défaut via l'équipe Wisal (lead tracé) ; contact direct (téléphone visible pour un utilisateur connecté, consultation tracée) activable par l'équipe Wisal, annonce par annonce ou par défaut.
- **Photos** : 20 max, 10 Mo max, JPEG/PNG/WebP/AVIF détectés par le contenu, SVG refusés, réencodage WebP 1600 px + vignette 480 px, métadonnées (dont GPS) supprimées.
- **Recherche** : ville, quartier, transaction, type, prix, surface, ascenseur, parking, texte ; tri récent/prix/surface ; « À la une » toujours en tête (activé par l'équipe Wisal, paiement en ligne à brancher).
- **Baromètre** : médiane du prix au m² par ville et transaction, publiée à partir de 5 annonces ; en attendant, références publiques citées (Mubawab, Agenz, IPAI de Bank Al-Maghrib).
- **Modération** unique pour toutes les rubriques + file des signalements.

## Design : nouvelle approche (17/12/2026)

- Les 3 premières pistes (Atlas, Zellige, Clinique) sont **écartées** : jugées trop classiques, pas assez « produit », look trop IA et générique.
- Nouvelle approche : partir d'une **vraie bibliothèque de composants** (gratuite, MIT) et montrer de vrais écrans produit. Marouane s'intéresse aux trois : **Untitled UI React, HeroUI v3, Mantine**.
- Même écran (recherche Immo avec carte) décliné dans les trois styles : https://claude.ai/artifact/F8shWdNQjaSz2hv1XWkFBX.
- **Choix de Marouane (17/12/2026) : piste B — HeroUI v3** (Tailwind 4 + React Aria) : moderne, chaleureux, grands arrondis, surfaces douces. Couleurs de la maquette : terre cuite #C2410C (marque), vert #0F766E (accent), neutres zinc ; polices Bricolage Grotesque (titres) + Figtree (texte). Logo et charte complète à finaliser sur cette base.
- Piste à proposer : site public sur Untitled UI ou HeroUI, admin/CRM sur Mantine (le plus complet pour les tableaux, dates, graphiques), avec les mêmes couleurs et polices partout.

## Rubrique Transfer livrée côté API (17/12/2026)

- Annonce de cession **anonyme** : jamais le nom de la structure, pas de position, prix affiché seulement si le cédant le choisit. Transactions : cession totale, progressive, collaboration, association, **recherche de cabinet** (publiée par un repreneur).
- **Accès au dossier en 3 étapes** : (1) le repreneur accepte l'engagement de confidentialité (texte versionné rédigé par Claude, `src/modules/transfer/transfer.nda.ts`, version, date, IP et navigateur enregistrés) et présente son projet → lead Transfer ; (2) l'équipe Wisal pré-qualifie ou refuse ; (3) le cédant ouvre la data room. Relecture du NDA par un avocat recommandée.
- **Data room** : documents privés (PDF, images, Word, Excel ; 25 Mo ; type détecté par le contenu ; antivirus ClamAV obligatoire en production), téléchargement uniquement par **lien signé de 5 minutes lié à l'utilisateur**, journal des consultations visible du cédant.
- **Estimation indicative** (coefficients réglables dans l'admin), **« Financer cette reprise »** (lead Finance prérempli vers l'équipe Wisal), **formules de rémunération** (3 proposées, l'équipe Wisal choisit la formule active, appliquée automatiquement).

## Rubrique Finance livrée côté API (17/12/2026)

- **Simulateur** public crédit / leasing : mensualité, coût total, valeur résiduelle (leasing), tableau d'amortissement complet ; **capacité d'emprunt** (taux d'endettement max réglable, 40 % par défaut).
- **Taux indicatifs** réglables dans l'admin (crédit 5,5–7,5 %, leasing 6–8,5 % par défaut), toujours accompagnés de la mention « simulation indicative, sans valeur d'offre ».
- **Demande de financement** → lead Finance (objet, type, montant, durée, apport, situation) ; **liste de pièces** selon la situation (réglable) ; dépôt de pièces privées par le demandeur, consultables par l'équipe Wisal via lien signé.
- Conformément aux décisions : rémunération éventuelle par les banques non affichée ; Wisal intermédiaire, sauf l'équipement vendu directement par le client.
- Déploiement : service ClamAV ajouté au Docker Compose (antivirus des documents).

## Rubrique Equip livrée côté API (17/12/2026)

- **Catalogue** : catégories et sous-catégories (2 niveaux) gérées par l'équipe Wisal ; 7 catégories et 11 sous-catégories par défaut (fauteuils, radiologie, stérilisation, aspiration/compresseurs, numérique/CFAO, instruments rotatifs, mobilier). Marque affichée, fournisseur jamais nommé.
- **États** : neuf, démonstration, reconditionné, occasion, avec garantie. **Prix** : affiché, « à partir de » ou « sur devis ». **Coefficients automatiques** : produit, sinon catégorie (héritée par les sous-catégories), sinon global, avec arrondi réglable ; le prix affiché est recalculé partout dès qu'un coefficient change.
- **Import / mise à jour en masse** : CSV (modèle téléchargeable, point-virgule, accents) ou Excel .xlsx ; clé = référence ; **simulation par défaut** avec rapport ligne par ligne ; un fichier avec une seule erreur n'est jamais appliqué partiellement. Bibliothèque `exceljs` écartée (dépendances vulnérables) au profit de `read-excel-file` + `csv-parse` (0 vulnérabilité en production).
- **Comparateur** 2 à 4 produits d'une même catégorie, caractéristiques alignées, différences signalées.
- **Demandes** devis, démonstration ou rappel (plusieurs produits, créneaux, besoin de financement) → lead Equip traité par l'équipe Wisal.
- **Revente par les praticiens** : occasion ou reconditionné, 2 photos minimum, vérification de la qualité par un modérateur → publié avec le tag « Vérifié par Wisal ».
- **Catalogue All Medical Dental** : prévu (source et identifiant externe par produit), masqué tant que l'interrupteur de l'admin est désactivé (par défaut). Le branchement automatique se fera quand l'accès au catalogue sera fourni.
- Droits : nouvelle relation OpenFGA `can_manage_catalog` (éditeurs et commerciaux).
- Correctif transversal : les modifications partielles (annonces Transfer, règles d'attribution, produits) ne réinitialisent plus les champs absents (tests de non-régression ajoutés).

## Comptes et sécurité complétés (17/12/2026)

- **Nouvel appareil (A3)** : connexion depuis un appareil inconnu = code envoyé par email ; l'appareil devient de confiance 180 jours (cookie httpOnly). Changer ou réinitialiser son mot de passe retire la confiance de tous les appareils.
- **Double authentification de l'équipe (J6)** : application d'authentification (TOTP, compatible Google/Microsoft Authenticator), secret chiffré au repos (AES-256-GCM), anti-rejeu, 10 codes de secours à usage unique. **Obligatoire pour accéder à l'espace équipe** (réglage `security.staffMfaRequired`). Réinitialisation par un super admin prévue (perte de téléphone).
- **Profil** : modification, changement de mot de passe (révoque les autres sessions), liste et révocation des sessions.
- **Plusieurs structures par compte (A7)** et **membres** (propriétaire, administrateurs, membres) ; seul le propriétaire nomme des administrateurs ; droits répercutés dans OpenFGA.
- **Badge praticien vérifié (A5)** : numéro d'inscription à l'Ordre soumis, décision par un modérateur.
- **Données personnelles (A10)** : export complet (JSON, sans secrets) et suppression en libre-service (anonymisation, annonces archivées, accès coupés ; refusée tant que d'autres membres dépendent d'une structure dont on est propriétaire).

## CMS livré côté API (17/12/2026)

- **Types de contenu** : pages (dont l'accueil, slug `accueil`), articles de blog, guides, FAQ, pages ville, textes légaux ; rubrique et ville facultatives (pour les guides et pages ville).
- **Page par blocs** (l'équipe assemble, le design reste cohérent) : hero (avec recherche), texte riche, chiffres (avec source, pour le GEO), cartes, FAQ (balisée en JSON-LD côté site), témoignages, bandeau d'appel à l'action, carrousel d'annonces, image, logos partenaires, emplacement publicitaire.
- **Sécurité du contenu** : HTML nettoyé à l'enregistrement (liste blanche de balises, aucun script, liens `javascript:` refusés, `rel="noopener noreferrer"` ajouté).
- **Publication** : brouillon, aperçu réservé aux rédacteurs, publication immédiate ou programmée (tâche toutes les 5 min), dépublication, archivage.
- **Versions** : les 30 dernières versions de chaque page ; un retour arrière crée une nouvelle version (l'historique n'est jamais réécrit).
- **SEO par page** : titre, description, image de partage, noindex, URL canonique ; adresses en minuscules sans accents.
- **Menus** d'en-tête et de pied de page, **médias** (images traitées comme les photos d'annonces), **emails automatiques modifiables** (accusé de réception de demande, rappel d'expiration, codes de confirmation et de connexion) avec variables échappées ; retour au texte par défaut en un clic.
- **SEO technique** : données du plan du site (pages, annonces, produits, pages ville) et liste des pages ville rubrique × ville, indexables à partir de 5 annonces actives (sinon noindex).

## Administration livrée côté API (17/12/2026)

- **Équipe Wisal** : invitation par email (code pour choisir son mot de passe), puis code sur nouvel appareil et activation obligatoire de la double authentification avant tout accès à l'espace équipe.
- **Rôles** : rôles système (super admin, modérateur, commercial, rédacteur, équipe) attribués individuellement, et **rôles personnalisés** créés depuis l'admin (ex. « Modération Immo ») dont les membres héritent des droits via OpenFGA (`role#assignee`) ; le rôle super admin ne s'attribue qu'individuellement ; un super admin ne peut ni se retirer ses droits ni se désactiver. Droits miroirs en base (`staff_grants`) pour l'affichage et la réconciliation.
- **Utilisateurs** : recherche, désactivation (sessions coupées immédiatement, motif tracé), réinitialisation de la 2FA d'un membre de l'équipe.
- **Journal d'audit** consultable (filtres par auteur, action, cible, période).
- **Page d'accueil admin** : leads du jour / 7 jours, ouverts, non attribués, en retard ; files à traiter (annonces, reventes, structures, praticiens, demandes de dossier, signalements) ; utilisateurs ; annonces en ligne.

## Crédits, Google, publicité (17/12/2026, réponses de Marouane)

- **Usage des crédits** : uniquement débloquer des **CV** (Career), coût réglable (1 crédit par défaut). Quand les crédits sont épuisés, l'utilisateur **demande des crédits supplémentaires** (pack au choix) → lead « demande_credits » pour l'équipe Wisal (une demande ouverte à la fois).
- **Attribution par l'équipe** sur demande (téléphone, email, **chat**, virement reçu, geste commercial) : canal et motif obligatoires, packs de crédits (Découverte 10, Pro 50, Cabinet 150 ; prix à définir), notification à l'utilisateur, audit. Le solde ne peut jamais devenir négatif ; une dépense est verrouillée (pas de double débit en parallèle) et idempotente.
- **Chat** : **utilisateur ↔ équipe Wisal** uniquement (pas entre utilisateurs). Conversations dans l'espace utilisateur et dans l'admin, liées si besoin à une demande (attribuées au commercial qui la suit), attribuées automatiquement à qui répond, compteurs de non-lus, notifications et emails des deux côtés, 10 conversations ouvertes max par utilisateur ; un membre de l'équipe sans rôle commercial ne voit que ses conversations. Temps réel : rafraîchissement périodique (`?since=`), notifications en direct plus tard si besoin.
- **Connexion Google** : code livré et testé (vérification de la signature Google, de l'audience, de l'email vérifié ; première connexion = profil à compléter ; rattachement d'un compte existant par email ; refusée pour l'équipe Wisal). Identifiant client fourni par Marouane le 17/12/2026 (projet Google Cloud du compte All Medical) : à renseigner dans `GOOGLE_CLIENT_ID` du `.env`. À configurer dans la console Google : origines JavaScript autorisées `http://localhost:3000` (développement) puis le domaine de production.
- **Publicité** : entièrement gérée par l'équipe Wisal (pas de tarification publique ni de libre-service annonceur).

## Alertes, newsletter et publicité livrées côté API (17/12/2026)

- **Recherches enregistrées** (Immo, Transfer) avec les mêmes filtres que la recherche, alerte email quotidienne (7 h) ou hebdomadaire, uniquement les nouvelles annonces depuis le dernier envoi, 20 alertes max par compte.
- **Newsletter** en double opt-in (email de confirmation), réponse identique que l'adresse existe ou non, désinscription en un clic par lien signé.
- **Publicité** gérée uniquement par l'équipe Wisal : 6 emplacements (accueil, résultats de recherche, fiche annonce, guides, Equip, newsletter), campagnes datées avec priorité et rotation, ciblage par rubrique, mention « Publicité », affichages et clics comptés, lien de destination https:// enregistré par l'équipe (jamais fourni par la requête).

## Rubriques intégrées dans main (18/12/2026)
Règle de Marouane : une branche n'arrive sur `main` qu'avec la suite de tests complète, les tests OpenFGA, le build et la CI au vert. Les branches ont été fusionnées une à une dans `integration` (suite complète sur base neuve après chacune), puis `integration` dans `main`. Les migrations de chaque branche (toutes numérotées 0014) ont été renumérotées 0014 → 0028 dans l'ordre d'intégration ; détail de chaque rubrique dans `docs/rubriques/`.

### Notifications de l'équipe et « À la une » (migrations 0014–0015)
Notifications réglables par catégorie depuis l'admin (aucune adresse en dur), droit `notifications_manager`. Encart « À la une » séparé des résultats organiques, rotation par graine, mesure des expositions. → `notifications-admin.md`

### Career + Campus (0016)
Offres = annonces génériques (rubrique `career`), candidatures avec suivi par étapes, CVthèque, relances des recruteurs ; Campus pour les étudiants. → `career.md`

### Textes légaux FR/AR et CMS multilingue (0017)
Colonne `locale` sur le CMS ; 5 textes légaux FR + AR en brouillon (`npm run seed:legal`), jamais publiés sans approbation du client. → `legal.md`

### Academy (0018)
Formations en sessions datées, inscriptions, liste d'attente automatique, rappels. → `academy.md`

### Media (0019–0020)
Réutilise le CMS (articles et guides) ; ajoute les rubriques éditoriales et les métadonnées (mots-clés, sources). Les requêtes Media ne lisent que la version française du CMS. → `media.md`

### Lab (0021)
Version simple : annuaire des laboratoires vérifiés, bon de travail numérique, suivi des étapes, PDF. → `lab.md`

### Recherche géographique PostGIS (0022–0024)
Extension créée en tête de la migration 0022 ; points `geography` générés depuis `lat`/`lng` (jamais modifiés), quartiers, rayon, polygone, zone de carte, tri par distance, combinés avec l'encart « À la une ». Retour arrière : `drizzle/rollback/0022-0024_postgis.down.sql`. CI et déploiement sur l'image `postgis/postgis:16-3.5-alpine`. → `postgis.md`

### Design + Build (0025)
Annuaire de pros modéré, briefs et demandes de devis avec ou sans compte, transmission décidée par l'équipe (3 pros max, consentement du praticien), devis PDF, galerie d'inspiration. → `design-build.md`

### Supply et paiements CMI (0026)
Boutique à un seul vendeur (réglage `supply.seller`), paiement à la livraison ou carte via le CMI, module de paiement commun (packs de crédits inclus), montants en centimes entiers, droits `can_manage_orders` et `can_manage_payments`. → `supply.md`

### Cartes : Google d'abord, carte Wisal en secours (0027–0028)
Google Maps JS + Places tant que l'usage du mois reste sous 80 % du quota gratuit (compteur par SKU), puis bascule automatique vers la carte hébergée (PMTiles) et Photon ; forçage possible depuis l'admin. Aucune coordonnée Google conservée : seulement le `place_id` et l'épingle confirmée par l'annonceur (`location_source`). Le géocodage (`/api/geo/autocomplete`, `/place/:id`, `/reverse`, `/provider`, `/usage`) partage le préfixe `/api/geo` avec les quartiers PostGIS. L'alerte de seuil passe par le centre de notifications de l'équipe (catégorie « Quota des cartes Google », migration 0028 ; tant qu'elle n'est pas réglée, mêmes destinataires que le résumé quotidien). → `docs/10-cartes.md`, `geocoding.md`

### SEO/GEO
Plan du site par rubrique (`/api/seo/sitemap`), pages villes indexées à partir de 3 annonces, réglages SEO par rubrique (`seo.rubrics`), rapport « Contenus sans description ». Pas de migration.

## Backlog final : paiements CMI, TVA Supply, listes de l’équipe (18/12/2026)

- Formations Academy payantes réglées **par carte sur Wisal** (place réservée « en attente de paiement », confirmée par le rappel signé du CMI) ; liste d’attente promue avec 48 h pour payer ; désactivable (`academy.payments.online`), le règlement direct à l’organisateur reste alors en vigueur.
- « À la une » achetable par l’annonceur depuis son espace (formules `promotions.offers`, prix fixés par l’équipe ; non vendues tant que le prix vaut 0).
- Supply : prix TTC, TVA par produit (défaut 20 %), ventilation HT/TVA sur reçus et devis ; vendeur par défaut ALL MEDICAL SARL AU.
- Listes de l’équipe lues dans les tables métier (plus dans le journal d’audit) ; nouvelles relations OpenFGA `can_supervise_lab` (modération) et `can_supervise_career` (commerciaux, modération). Détails : `docs/rubriques/backlog-final.md`.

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

## Contact d’annonce sans compte (décembre 2026)

Décision prise d’après les leaders (Mubawab, Zillow, SeLoger) : un visiteur peut contacter une annonce **sans créer de compte**.

- Il donne son nom, son email, son téléphone marocain et son message. Anti-abus : 10 demandes par heure par IP, 5 par heure par email, champ piège invisible `website` (réponse identique à un succès, rien n’est créé) et jeton CSRF habituel.
- Le lead garde ses coordonnées (`guest_name`, `guest_email`, `guest_phone`) et `requester_id` reste vide ; une contrainte impose un compte ou un email.
- Si l’email correspond déjà à un compte, la demande est rattachée à ce compte sans connexion et sans le révéler dans la réponse.
- Quand le visiteur confirme son email à l’inscription (ou s’inscrit avec Google), ses demandes passées rejoignent son espace.
- Il reçoit un accusé de réception qui l’invite à créer son compte (modèle modifiable `guest_lead_ack`). L’alerte équipe et le CRM affichent ses coordonnées, avec la mention « sans compte ».
- Le parcours connecté ne change pas.

## 18/12/2026 — Limite renforcée par IP et par compte (correctif e2e)

- La limite renforcée (10 essais / 15 min : connexion, codes, activation de la double authentification, candidature Career, déblocage de CV, mot de passe…) est comptée **par IP et par compte visé** : email du formulaire, sinon utilisateur connecté, sinon compte du défi de connexion signé (`/login/verify`, `/login/resend`).
- Avant, les routes sans email dans le corps partageaient un seul compteur par IP : derrière un réseau commun (faculté, centre dentaire, NAT d’opérateur), 10 actions bloquaient tous les utilisateurs pendant 15 min.
- Sans identité lisible, le compteur reste commun à l’IP (comportement inchangé). La limite de 5 essais par code à usage unique s’applique toujours.

## Inscription et connexion simplifiées (18/12/2026, choix de Marouane)

- **CGU à l’inscription** : plus de case à cocher. Une mention sous le bouton « Créer mon compte » (et sous « Continuer » de l’inscription Google) : « En créant votre compte, vous acceptez les conditions générales et la politique de confidentialité », avec liens (pratique d’Airbnb, Doctolib, Booking). L’API enregistre la preuve à la création du compte : `users.terms_accepted_at` et `users.terms_version` (versions des pages CMS `conditions` et `confidentialite`, ex. `conditions:v3;confidentialite:v2`, `brouillon-vN` tant qu’elles ne sont pas publiées). Le champ `acceptTerms` reste accepté (facultatif) pour les anciens clients ; `false` explicite est refusé. Les comptes créés avant le 18/12 n’ont pas de date enregistrée (case cochée mais non stockée). **À faire valider par le conseil (loi 09-08)** : voir `docs/legal/CHECKLIST.md`.
- **Connexion sans mot de passe** « Recevoir un code par e-mail », en plus du mot de passe (pratique de Notion, Slack, Medium ; Doctolib garde le mot de passe) :
  - `POST /api/auth/login/code` `{ email }` → toujours `202 { message }` (même réponse que le compte existe ou non ; compte désactivé ou inconnu : aucun email ; compte jamais confirmé : on lui renvoie son code de confirmation, que la vérification accepte et qui active le compte).
  - `POST /api/auth/login/code/verify` `{ email, code }` → `200 { user }` + mêmes cookies que la connexion classique (`wisal_at`, `wisal_rt`, appareil de confiance `wisal_dev`) ; `202 { step: 'totp' }` + cookie d’étape pour l’équipe Wisal, qui termine par `POST /api/auth/login/verify` (TOTP ou code de secours) ; `403 MFA_SETUP_REQUIRED` pour un membre de l’équipe sans TOTP (l’email seul ne doit jamais permettre d’enrôler un second facteur) ; `400 OTP_INVALID` (depuis le 23/12/2026, aussi pour un code bloqué).
  - Code : 6 chiffres, `crypto.randomInt`, haché, 10 minutes, usage unique, 5 essais, 60 s entre deux envois, usage dédié `login_code` (un code « nouvel appareil » reçu après le mot de passe ne permet pas de se connecter sans mot de passe).
  - Limites : 5 demandes par heure et par email, 30 par heure et par IP ; 10 vérifications par heure et par email, 60 par IP ; en plus de la limite d’authentification et de la limite globale. Jeton CSRF exigé.
  - Journal : `auth.login_code_requested`, `auth.login_code_failed`, `auth.login_code_totp_required`, `auth.login` (`method: email_code`). Modèle d’email modifiable `login_code`.

## Rubriques en français et listes vides (18/12/2026, choix de Marouane)

- **Libellés des rubriques en français** partout dans l’interface (site, admin, emails, notifications) ; **adresses et clés techniques inchangées** (`/immo`, `rubric = 'immo'`…). Immobilier, Cession de cabinets (« Cession » dans la barre du menu sur ordinateur), Financement, Équipement, Emploi, Formation, Aménagement (ex-Design : architectes et designers), Travaux (ex-Build), Fournitures (ex-Supply), Campus, Laboratoires (ex-Lab), Actualités (ex-Media). Source unique côté site : `src/lib/rubrics.ts` ; côté API : `RUBRIC_LABELS` (`leads.schema.ts`). Les titres SEO des accueils de rubrique ne contiennent plus « Wisal Design », « Wisal Supply »… ; l’admin affiche le titre et la description par défaut de chaque rubrique (Contenus > Référencement).
- **Données fictives** pour valider les parcours : `npm run seed:fictif-dev` (dev/e2e uniquement ; refusé si `NODE_ENV` n’est ni `development` ni `test`, et si la base n’est pas locale). Tout est marqué « (fictif) », rattaché à des comptes `@fictif.wisal.test` sans mot de passe connu, et se supprime avec `npm run seed:fictif-dev -- --supprimer`. Contenu : 10 offres (4 stages, 4 premiers emplois, 2 confirmées) dans 3 villes, 4 événements et 2 guides Campus, 4 formations avec session, 3 laboratoires, les articles de démonstration, et 4 fournitures si le catalogue est vide. Jamais chargé en production (aucune migration, aucun appel au démarrage).
- **Compteurs et listes vides** (Indeed, Welcome to the Jungle, Leboncoin, Airbnb) : pas de « (0) » ; un lien « Voir tout » n’apparaît que s’il mène à des résultats (le nombre seulement s’il dépasse ce qui est affiché) ; une liste vide devient un état utile : « Créer une alerte » (filtres repris, email quotidien ; visiteur : connexion puis création automatique au retour), « Toutes les villes », « Effacer les filtres », et une rubrique proche. Les liens `/mon-espace/…` des emails mènent désormais à `/espace/…` (renvoi côté site) ; gestion des alertes dans Espace > Alertes.
## 18/12/2026 — Reliquats SEO, Lab et performance (PR site #7, API #14 ; détail dans wisal-front/docs/decisions-front.md)

- **Supply, pages catégories** : une catégorie avec au moins un produit actif (sous-catégories comprises) est une page indexable `/supply?categorie=<slug>`, présente dans le plan du site (`GET /api/seo/sitemap/supply`, date = produit modifié le plus récemment). Titre, description, h1, fil d'Ariane visible et JSON-LD `BreadcrumbList` viennent d'une seule fonction côté site (`supplyCategorySeo`).
- **/immo, LCP mobile** : une seule photo prioritaire au-dessus de la ligne de flottaison (la première de l'encart « À la une », sinon les deux premières cartes de résultats).
- **Career, panneau « Postuler »** : le serveur ne sait pas qui est connecté (cookies httpOnly, fiche pré-rendue) ; un indice sans donnée personnelle (`localStorage['wisal.session']`) choisit le squelette visiteur ou connecté avant l'affichage. L'API reste la seule autorité.
- **Lab** : pas de pages villes pour l'instant (annuaire de professionnels comme Design/Build ; pages villes réservées aux annonces Immo, Transfer, Career). Fil d'Ariane « Accueil / Lab / <laboratoire> ». À reconsidérer quand une ville comptera au moins 3 laboratoires vérifiés publiés (modèle `/immo/ville/<ville>`, noindex sous le seuil).

## 18/12/2026 — Reliquats 3 (#40 à #46)

- **Demandes de crédits : rubrique de lead « Compte » (`account`)** au lieu de Career. Valeur interne aux leads (CRM, délais, routage, « Mes demandes ») : elle n'est pas une rubrique publique (CMS, publicités, SEO, modération l'ignorent). Migration `0031` : le type `rubric` est recréé (une valeur ajoutée par `ALTER TYPE … ADD VALUE` n'est pas utilisable dans la même transaction) et les demandes de crédits existantes sont reclassées.
- **Revalidation immédiate du site pour les annonces et « À la une »** : création, pause, arrêt, suppression, fin automatique ou remboursement d'une mise en avant, et annonce publiée, modifiée, prolongée, retirée, expirée ou archivée (suppression de compte comprise) → le worker appelle `SITE_REVALIDATE_URL` avec les étiquettes de la rubrique (recherche avec l'encart, fiche, plan du site), comme le CMS. Sans `SITE_REVALIDATE_URL` / `REVALIDATE_TOKEN`, rien n'est fait (cache d'une minute).
- **Pages inconnues : vrai 404 HTTP** (`/ar/<x>`, fiches de toutes les rubriques, pages villes) : le proxy Next 16 du site vérifie l'existence avant le rendu (avec Cache Components, la coquille partirait en 200 et `notFound()` n'ajouterait que noindex). Cache mémoire de 60 s pour une ressource présente, jamais pour une absence (une fiche préchargée juste avant sa publication s'affiche aussitôt) ; si l'API ne répond pas, la page est rendue normalement. La sonde envoie `X-Wisal-Probe: 1` : l'API ne compte pas de vue.
- **Lab** : tri et recherche libre (`?q=`) en noindex, filtres → canonical `/lab`, pagination avec canonical propre, comme les autres listes.
- **Career, ouverture directe sur `#postuler`** : l'ancre est retirée pendant le bloc d'attente puis le panneau défile une fois rendu (le défilement natif au moment où la fiche remplaçait le bloc d'attente faisait sauter le pied de page : CLS jusqu'à 0,55).
- **Scripts e2e versionnés** dans `e2e/` (README, `e2e.env.example` sans secret, `run-all.sh`) ; attente « load + hydratation » au lieu de `networkidle2` ; `e2e-backlog-final` exige `REDIS_DB` (jamais Redis 0).

## 18/12/2026 — Tags communs (vocabulaire unique géré par l'équipe ; détail et benchmark : docs/rubriques/tags.md)

Décision de Marouane (18/12 11:40) : un vocabulaire **commun**, géré dans l'admin, utilisé « partout où c'est intéressant ».

- **Vocabulaire `tags`** : slug unique (URL `/tags/<slug>`, en français), libellé FR, libellé AR facultatif, description, **facette** (`specialty` spécialité clinique, `skill` compétence, `theme` thème, `clinical_use` usage clinique, `space` espace du cabinet), **synonymes** (recherche et fusion, comme les synonymes de Stack Overflow), clés d'origine (`source_keys`, lien avec les listes fixes existantes), statut `active` / `archived`, ordre, `merged_into_id` (redirection 301 de l'ancienne page après une fusion). Unicité du libellé **normalisé** (casse, accents, ponctuation, pluriels simples) par facette : « Implantologie », « implantologies » et « IMPLANTOLOGIE » sont un seul tag.
- **Pas de « type de contrat » en tag** : contrat, métier, niveau, thème principal d'une formation, catégorie d'article, types de travaux Lab restent des **champs structurés** (ils pilotent des règles : stage, rétrocession, dents à choisir…). Les tags s'y **ajoutent** comme sur LinkedIn (fonction + compétences) ou Udemy (catégorie + sujets).
- **Liaison `tag_links` en « arc exclusif »** plutôt qu'une table polymorphe (`entity_type`, `entity_id` sans clé étrangère) ou une table par rubrique : une seule table, une colonne de clé étrangère **par type de contenu** (`listing_id`, `candidate_id`, `course_id`, `page_id`, `product_id`, `inspiration_id`, toutes `ON DELETE CASCADE`), une contrainte `CHECK` « exactement une renseignée et conforme à `target` », un index unique partiel (tag, contenu) par type. Intégrité garantie par PostgreSQL (aucune liaison orpheline) tout en gardant une seule requête pour la fusion, les compteurs et les suggestions croisées.
- **Liaisons `manual` et `derived`** : `manual` = choisies dans la liste par l'auteur ; `derived` = recalculées depuis un champ structuré existant (spécialités d'une offre ou d'un profil, thème d'une formation) via `source_keys` (`career.specialty:orthodontics`, `academy.theme:orthodontie`). Les filtres et formulaires existants continuent de marcher ; une même spécialité relie offres, profils, formations, articles et produits.
- **Compteur d'usage calculé** (nombre de liaisons par type, requête indexée) plutôt que stocké : jamais faux après une fusion ou une suppression en cascade.
- **Création réservée à l'équipe** : les utilisateurs choisissent dans la liste des tags actifs (autocomplétion par facette) ; un tag inconnu est refusé (400). L'équipe peut créer en saisissant (articles, galerie, produits). Un tag archivé disparaît des sélecteurs et des pages publiques mais ses liaisons sont conservées (restauration possible) ; la suppression n'est permise que pour un tag sans aucune liaison.
- **Fusion** (A → B) en une transaction : liaisons de A réaffectées à B sans doublon, libellé et synonymes de A ajoutés aux synonymes de B, clés d'origine réunies, A archivé avec `merged_into_id = B`. Aperçu de l'impact avant validation (liaisons par rubrique, doublons évités).
- **Où** (par valeur) : Emploi/Campus (offres, stages et profils : spécialités + compétences ; filtres, alertes, « Offres pour vous »), Formation (spécialités + thèmes), Actualités (reprise du texte libre), Fournitures (usages cliniques + spécialités), Aménagement (galerie : espaces + thèmes). **Pas de tags** pour Immobilier, Cession, Financement, Équipement d'occasion (filtres structurés suffisants : ville, prix, surface), ni Laboratoires (types de travaux déjà structurés avec leurs règles).
- **Filtres** `?tag=a&tag=b` : OU à l'intérieur d'une facette, ET entre facettes (pratique des recherches à facettes). Un slug fusionné ou un synonyme est résolu vers le tag actif. Les alertes Emploi enregistrent `tag` comme les autres filtres.
- **Suggestions croisées** par nombre de tags communs (`GET /api/tags/related`) : « Formations liées » sur une offre, « Articles liés » sur une formation, « Produits utiles » sur un article, etc. Contenus publiés seulement.
- **Pages tag** `/tags/<slug>` : indexables seulement avec au moins 3 contenus publiés (sinon `noindex`), comme les pages villes.
- **Étiquettes internes CRM séparées** (`crm_labels`, `crm_label_links` sur leads et organisations, couleur parmi une palette fixe, comme Pipedrive et HubSpot) : autre table, autres routes, jamais servies par une route publique.
- **Droits OpenFGA** : `can_manage_tags` (rédaction ou modération) pour le vocabulaire ; étiquettes CRM : `can_manage_leads`. Autocomplétion et pages publiques : limite de débit dédiée.
- **Reprise des données** (migration) : tags Actualités et galerie, compétences des profils, spécialités Emploi, thèmes Formation → vocabulaire dédoublonné (casse, accents, pluriels) puis liaisons ; les colonnes existantes sont conservées (les articles et la galerie gardent `tags` synchronisé avec les slugs).

## 18/12/2026 — Catégories et sous-catégories gérées sans code (taxonomie ; détail : docs/rubriques/tags.md)

Demande de Marouane : l'équipe Wisal gère de A à Z, depuis l'admin, les catégories et sous-catégories de chaque rubrique.

- **Trois dimensions, trois mécanismes** :
  1. **Catégories (taxonomie)** : classement principal **exclusif** d'un contenu (un métier par offre, un type de bien par annonce, un thème principal par formation, un type de travail par bon Lab). Arbre catégorie → sous-catégorie, propre à une rubrique.
  2. **Tags** : dimension **transversale et multiple**, commune à toutes les rubriques (spécialités, compétences, thèmes, usages cliniques) : filtres croisés, suggestions, alertes.
  3. **Statuts de workflow** (brouillon, publiée, en modération, commande payée…) : **états système**, jamais éditables comme des catégories.
- **Table unique `taxonomy_terms`** : schéma (`career.profession`, `immo.category`, `lab.work`…), parent (2 niveaux au plus), **code** stable (valeur enregistrée dans les contenus, jamais modifiée après création), slug d'URL, libellés FR/AR, description, icône facultative (liste fermée Phosphor), ordre, statut actif/archivé, titre et description SEO, `merged_into_id`, **verrou** pour les valeurs qui portent une règle métier (ex. contrat « Stage » pour Campus, « Vente »/« Location » en Immobilier, types de travaux Lab et leurs règles de dents) : un terme verrouillé se renomme, se réordonne et se traduit, mais ne se supprime, ne se fusionne ni ne se déplace pas.
- **Les contenus gardent leurs colonnes et leurs codes** (`listings.category`, `academy_courses.theme`, `lab_orders.work_type`…) : aucune donnée réécrite, aucun écran existant cassé. Les routes `/meta` des rubriques servent désormais les libellés et l'ordre de la taxonomie (même format qu'avant) ; la validation des formulaires accepte les codes **actifs** de la taxonomie (cache mémoire rechargé toutes les 30 s et après chaque modification).
- **Fusion** A → B : contenus réaffectés (colonnes texte, tableaux, JSON des demandes) dans une transaction, A archivé avec redirection. **Suppression** seulement d'un terme non verrouillé, sans sous-catégorie ni contenu ; sinon archiver ou fusionner. **Archivage** : le terme disparaît des formulaires et filtres ; les contenus existants le gardent (l'admin indique combien).
- **Équipement, Fournitures et Actualités** gardent pour l'instant leurs tables dédiées (`equip_categories`, `supply_categories`, `media_categories`, clés étrangères uuid, déjà éditables dans l'admin, arbre pour Équipement et Fournitures) : l'écran « Catégories » les présente avec les autres rubriques et renvoie vers leur éditeur. Leur fusion dans `taxonomy_terms` (migration qui conserve les identifiants) est proposée en étape 2 (question à Marouane).
- **Laboratoires** : types de travaux verrouillés (règle « dents à sélectionner » par type) : renommer, traduire, réordonner seulement ; ajout = développement.
- **Ce qui reste fixe dans le code** (pas des catégories) : statuts, formats (présentiel / en ligne / e-learning), unités de prix, niveaux d'expérience, tranches de chiffre d'affaires, langues : ce sont des attributs à règles ou des échelles, pas un classement éditorial.
- Droit OpenFGA `can_manage_taxonomy` (rédaction ou modération) ; lecture publique `GET /api/taxonomy/:scheme` (arbre actif, SEO) avec limite de débit.

## 18/12/2026 — Déploiement par Dokploy (#49 ; décision de Marouane, option B)

- **Production pilotée par Dokploy** sur le VPS netcup dédié (VPS 2000 G12.5, Nuremberg, Ubuntu 24.04) : publier = pousser sur GitHub puis « Deploy » ; clés saisies dans l'interface Dokploy. Guide : `docs/09-deploiement.md` ; configuration : `deploy/dokploy/`.
- **Trois services Dokploy** : Compose `wisal` (dépôt wisal-backend : api, worker, PostGIS, Redis, OpenFGA, ClamAV, Photon en profil `secours`, serveur `statique` media + tuiles, `sauvegarde`) ; Applications `wisal-front` et `wisal-admin` (leurs dépôts, Dockerfile, mise à jour « start-first » avec retour automatique si la sonde échoue). Raison : Dokploy relie un service à un seul dépôt ; les bases ont besoin d'un réseau interne et du durcissement que seul un Compose exprime.
- **Routage par un fichier Traefik versionné** (`deploy/dokploy/traefik/wisal.yml`, copié dans *Traefik File System*), et non par l'onglet Domains : seules ces règles portent la liste d'IP de l'admin, la limite de débit du site (50/s, pointes 150), le refus de `/api/revalidate`, la limite d'envoi de l'API (110 Mo, méthodes d'écriture seulement car le tampon Traefik s'applique aussi aux réponses) et les en-têtes. Liste d'IP désormais éditée dans ce fichier (403 au lieu de 404) ; `ADMIN_ALLOWED_IPS` ne sert plus qu'à la voie Caddy de secours.
- **Modèle OpenFGA publié automatiquement** au démarrage de l'API et du worker (`scripts/authz-sync.ts`, idempotent : store « wisal » trouvé ou créé, nouvelle version seulement si `authz/model.json` a changé ; échec = démarrage refusé). Plus d'étape manuelle `authz:bootstrap` / `OPENFGA_MODEL_ID` en production (cause des « Accès refusé » après un changement de droits).
- **Sauvegardes** : service `sauvegarde` (pg_dump + fichiers, vérification, chiffrement age, SHA256SUMS), copie vers un **S3 compatible** (recommandé, aussi utilisable par Dokploy pour sauvegarder son panneau) et/ou **netcup Storage Space** (NFS monté par `bootstrap-ubuntu.sh --nfs-sauvegardes`, fichier témoin) ; rotation 14 j / 60 j ; alerte e-mail ; « unhealthy » sans sauvegarde externe réussie depuis 26 h. Dokploy ne gère que des destinations S3, d'où ce service.
- **Panneau** : sous-domaine dédié `deploy.wisal.ma` en HTTPS, port 3000 jamais ouvert au public (tunnel SSH pour la première connexion, puis « Disable Port 3000 »), 2FA obligatoire, option liste d'IP ou Cloudflare Access (middleware `wisal-panneau-cloudflare`).
- **DNS Cloudflare en « DNS only »** au départ (certificats Let's Encrypt par Traefik, vraie IP des visiteurs).
- Constat corrigé au passage : avec `cap_drop: ALL`, un serveur de fichiers lancé en root ne peut pas lire les fichiers stockés en `0640` par l'API ; le serveur statique tourne donc avec l'uid 1000 de l'API.
- La voie Docker Compose + Caddy est conservée en **secours** (annexe A), non utilisée en production.

## 18/12/2026 — E-mails : gabarit commun et offre gratuite Resend (#48)

**Outil : gabarits maison en TypeScript** (`src/shared/email/design/`), plutôt que React Email ou MJML.
- Le contenu des e-mails est surtout du HTML libre (modèles modifiés par l'équipe dans l'admin, nettoyés par l'API) plus trois composants (bouton, bloc code, pied de page) : une enveloppe unique en tableaux suffit, sans compilateur.
- React Email imposerait React + JSX dans l'API (rendu asynchrone, ~30 dépendances) pour un gain nul sur du HTML injecté ; MJML 4 embarque `html-minifier` (alerte ReDoS connue, non corrigée) et coûte un rendu lourd sur un serveur à 2 cœurs.
- Les techniques reprises sont celles éprouvées par Litmus / Email on Acid / Cerberus : tableaux `role="presentation"`, conteneur fantôme Outlook (`<!--[if mso]>` 600 px), bouton « bulletproof » (lien stylé + `v:roundrect` VML pour Outlook Windows), préheader masqué, `color-scheme` + `prefers-color-scheme` + `[data-ogsc]` (Outlook.com) pour le mode sombre, Lexend avec repli Arial/Helvetica (forcé sous Outlook).
- Vérifié par tests unitaires (structure, contrastes AA calculés, texte brut, signatures), html-validate, et captures 600 / 375 px clair et sombre.

**Benchmark (Stripe, Airbnb, Doctolib, Linear, Notion)** : en-tête court avec logo sur fond clair, une seule colonne, un titre, une action principale en bouton plein, code à usage unique en très gros caractères espacés dans un encadré, pied de page discret (raison de l'envoi, préférences, éditeur). Repris tels quels ; pas d'image décorative (poids, blocage des images).

**Règles du gabarit (pour l'équipe)** :
- toute fonction `layout()` et tout modèle modifié dans l'admin passent par l'enveloppe commune ; seule l'enveloppe est commune, les textes restent ceux du code ou de l'admin ;
- dans un modèle, **un paragraphe qui ne contient qu'un lien devient un bouton**, **un paragraphe qui ne contient qu'un code de 4 à 8 chiffres devient le bloc code** ;
- logo : PNG 2x sur fond blanc (généré par `scripts/email-logo.mjs` depuis `docs/design/charte/wisal-logo-compact.svg`, embarqué en base64 dans le code), servi par l'API sur `/email-assets/wisal-logo-email-v1.png` ; adresse publique configurable `EMAIL_ASSETS_URL` (défaut `<API_PUBLIC_URL>/email-assets`) ; si elle ne répond pas (sondée toutes les 10 min), le logo part en pièce jointe en ligne `cid:wisal-logo` ;
- pied de page : « Wisal.ma — L’écosystème dentaire au Maroc · Édité par ALL MEDICAL SARL AU, Meknès », lien de préférences (`/espace/notifications` pour les utilisateurs, depuis #55, réglages des notifications pour l'équipe) ; **désinscription en un clic** (lien + en-têtes `List-Unsubscribe` / `List-Unsubscribe-Post`, RFC 8058) uniquement pour les e-mails non transactionnels (priorité faible, hors équipe). Un GET n'affiche qu'une confirmation (les antivirus ouvrent les liens) ; le POST désinscrit.

**Offre gratuite Resend (100/jour, 3 000/mois)** :
- **Journal de tous les e-mails** (`email_deliveries`, plus seulement ceux de l'équipe) : priorité, public, statut, report, événements Resend. Les codes à usage unique ont leurs chiffres masqués dans l'objet et leur contenu n'est jamais conservé ; le contenu des autres e-mails est gardé **30 jours** pour le renvoi depuis l'admin, puis effacé chaque nuit.
- **Compteurs jour/mois en PostgreSQL** (`email_usage`, périodes UTC comme Resend), plafonds réglables dans l'admin (réglage `emails.quota`, défaut 100 / 3 000 ; passage en Pro = relever les plafonds).
- **Quatre priorités — API interne pour tous les modules** (`src/shared/email/policy.ts`) : `sendMail({ to, subject, html, text, tag, priority })` avec `priority` = `critical` | `business` | `engagement` | `marketing` (déduite du `tag` si absente ; anciennes valeurs normal/low acceptées). **critical** toujours envoyé (codes, mot de passe, invitation de l'équipe, commandes Supply et Lab, inscriptions Academy, paiements/reçus) ; **business** (leads, devis, candidatures, réponses, notifications de l'équipe, rappels Academy) reporté seulement plafond atteint (au lendemain, ou au mois suivant) ; **engagement** (alertes de recherche, résumés, relances Career) reporté au-delà de 80 % du jour ou du mois ; **marketing** (newsletter, campagnes) au-delà de 50 %. engagement et marketing vers un utilisateur = non transactionnels (désinscription en un clic). Règle pour les automatisations : choisir la priorité la plus basse qui reste juste, pour garder le quota aux e-mails qui rapportent. Reports étalés (0–2 h) pour respecter la cadence à la reprise.
- **Mode Pro** (interrupteur de l'écran E-mails, réglage `emails.quota.proMode`) : à activer une fois l'offre Pro de Resend prise ; plus de limite par jour, seul le plafond du mois compte (50 000 proposés). Désactivé = offre gratuite (100/jour, 3 000/mois).
- **429 sans perte** : `rate_limit_exceeded` → nouvel essai 2 à 10 s plus tard ; `daily/monthly_quota_exceeded` → compteur local remonté au plafond et report à la période suivante, sauf les codes (un code périmé n'a pas de sens : échec journalisé, l'utilisateur en redemande un). Un report ne consomme pas de tentative (BullMQ `moveToDelayed`). Worker limité à 2 envois/s.
- **Alerte de l'équipe** au franchissement de 80 % du jour ou du mois (une fois par période) : centre de notifications, nouvelle catégorie « Plafond d’envoi des e-mails » (`email_quota`, mêmes destinataires que le résumé quotidien tant qu'elle n'est pas réglée).
- **Webhooks Resend** `POST /api/webhooks/resend` (signature Svix vérifiée sur le corps brut, ± 5 min, secret `RESEND_WEBHOOK_SECRET`) : délivré / rejeté / plainte / échec dans le journal ; rejet définitif → liste de suppression « bounce » (plus aucun e-mail) ; plainte → « complaint » (seuls les critiques partent encore) ; désinscription → plus d'engagement ni de marketing. Un rejet temporaire ne supprime rien. À déclarer dans Resend → Webhooks (événements `email.*`).
- **Écran admin « E-mails »** : consommation (jour, mois, 30 jours), plafonds et mode Pro, journal filtrable avec aperçu et renvoi, liste de suppression, aperçus de tous les gabarits. Droits : consultation, renvoi et suppressions = « notifications » ; plafonds = super admin.
- Liens des e-mails corrigés : `/mon-espace/…` (inexistant sur le site) → `/espace/…` dans les e-mails de demande, d'annonce et de chat.
## 19/12/2026 — « Rien en dur », lot 2 (détail : docs/rubriques/contenu-editable.md § 6 à 11)

- **Même système, étendu** (dictionnaire, pages par blocs, menus) : villes, budgets des filtres, Campus, encadrés Emploi, en-têtes, nombres de résultats et états vides des recherches (Immo, Cession, Emploi, Formation, Laboratoires, Actualités, Aménagement/Travaux), fil d'Ariane et pagination, textes des PDF (reçus, devis, bons Lab), noms des rubriques côté API (CRM, e-mails, notifications : liste « rubriques »).
- **Messages d'erreur métier** (≈ 380 `AppError`) : une clé par texte, générée depuis le code (`scripts/errors-extract.ts`, fichier `errors.generated.ts` vérifié en CI) ; l'API répond avec le texte rédigé par l'équipe (français ou arabe selon `Accept-Language`), **code d'erreur inchangé**. Messages à variables par `fmt('… {x} …', { x })`. Les messages de validation technique restent dans le code.
- **Villes : une seule liste** (« Villes proposées », 18 par défaut, ajout/retrait/ordre) pour tout le site et l'annuaire Lab ; le code de la ville (« beni-mellal ») est l'adresse de la page ville ; renommer ne renomme pas les annonces publiées.
- **Brouillons** (benchmark Storyblok / Webflow) pour toutes les pages du CMS et les menus : « Enregistrer le brouillon » ne touche pas au site, « Publier » l'applique, « Abandonner » revient à la version en ligne, aperçu du brouillon partageable dans l'équipe (`/apercu?brouillon=`), historique des brouillons et des versions publiées ; une ancienne version se recharge dans le brouillon.
- **Espace candidats, Aménagement, Travaux en pages par blocs** réordonnables (mise en page propre à chaque page, rendu identique au pixel à 390 et 1440 px, LCP mobile sans régression).
- **Accueil** : toutes les rubriques sont lancées, badges « Bientôt » retirés (l'équipe peut en remettre).
- **#50** : catégories Équipement, Fournitures et Actualités dans la taxonomie commune (écran « Catégories » : fusion avec redirection, archivage, traduction, SEO, coefficient de prix pour l'Équipement), **mêmes identifiants et mêmes adresses** ; une rubrique Actualités fusionnée redirige en 301. Anciennes tables → vues en lecture seule de même nom. **#53** : « assistant » fusionnée dans « Assistant(e) dentaire ».

## 18/12/2026 — Contenus éditables : « rien en dur » (détail : docs/rubriques/contenu-editable.md)

- **Un seul système, le CMS existant étendu** : pages par blocs (accueil, pages de rubrique autour d'un bloc « Contenu de la rubrique »), **dictionnaire** de libellés et listes (clés déclarées dans le code avec leur texte actuel comme valeur par défaut ; la base ne garde que les textes modifiés et leur historique), **menus** (en-tête, « Plus », boutons, pied de page ; un lien peut pointer vers une rubrique et suivre son nom).
- **Jamais de page cassée** : le site garde dans le code la valeur par défaut de chaque texte et l'affiche si la clé manque ou si l'API ne répond pas. Mise à jour du site aussitôt (revalidation `content-dictionary`, `cms-menus`, `cms-page-*`).
- **Logique dans le code, libellés dans l'admin** : statuts (valeurs figées, libellés et descriptions éditables), listes d'options validées par l'API (libellés éditables, options masquables) ; les `/meta` Career et Transfer, les e-mails de candidature et les étapes Lab suivent les libellés modifiés.
- **Aperçu avant enregistrement** (ordinateur et mobile 390 px) : page `/apercu` du site, blocs validés et nettoyés par l'API avec la session du rédacteur (un visiteur n'y voit rien). Droit `can_edit_content` (rôle rédacteur) ; journal d'audit.
- Reprise à l'identique (migration `contenu_seed`) : captures avant/après identiques à 390 et 1440 px ; LCP/CLS sans régression.

## 18/12/2026 — Données d'exemple « démo client » (Marouane)

- **3 à 5 exemples par catégorie dans chaque rubrique** (tests et démonstration au client) : `npm run seed:demo` (`scripts/seed-demo-client.ts`, contenus dans `scripts/demo-client/`), relançable sans doublon ; inventaire et contrôle dans `docs/demo-donnees-exemple.md` et `e2e/check-demo-seed.mjs`. Remplace l’ancien `seed-demo.ts` (mot de passe connu).
- **Marquage `is_example`** sur les tables affichées (annonces, produits, formations, événements, pages CMS, laboratoires, pros, inspirations, Supply, leads, mises en avant, comptes, structures) : badge **« Exemple »** sur le site et dans l’admin ; jamais mélangé aux vraies données.
- **Comptes** `@exemple.wisal.ma` : **aucun email n’y est jamais envoyé** (réputation d’envoi du domaine). Pas de mot de passe connu, sauf **un compte de démonstration par profil** : mot de passe aléatoire + application d’authentification (les codes de connexion par email ne peuvent pas arriver), écrits seulement dans un fichier local non versionné (`DEMO_ACCOUNTS_FILE`, droits 600).
- **Garde-fous** : hors production, base locale uniquement ; en production, refus sauf instance de démonstration explicitement autorisée (`DEMO_DATA_ALLOWED=true`) dont les adresses ne sont pas celles du site public (wisal.ma, www, api, admin).
- **Suppression en un clic** : `npm run seed:demo -- --supprimer` ou bouton admin « Supprimer les exemples » (super-admin, confirmation saisie « SUPPRIMER LES EXEMPLES », journal d’audit `demo.examples_purged`) ; supprime aussi photos et documents, puis revalide le site.
## 19/12/2026 — Automatisations (#55 ; décision de Marouane du 18/12 14:33 ; détail : docs/rubriques/automatisations.md)
- 24 automatisations en base, réglables dans Admin → Automatisations (activer/couper, délais, seuils, listes, canal e-mail/cloche/les deux, textes avec aperçu, statistiques envoyés/ouverts/convertis) ; une relance au plus par sujet (unicité en base, résiste au redémarrage du worker), plafond hebdomadaire par utilisateur, préférences et désinscriptions respectées.
- Budget Resend gratuit : priorité business (leads, devis, panier J+1, paiement échoué, annonce J-3 avec renouvellement en un clic, candidats) ; engagement dans la cloche, e-mail en mode Pro ; newsletter mensuelle préparée automatiquement, validée par l'équipe, envoyée en mode Pro.
- Préférences de notification : page dédiée `/espace/notifications` (catégorie × canal) ; lien « Préférences » des e-mails mis à jour.
- Pré-tri des annonces (doublons, coordonnées, mots interdits éditables) → file de modération triée par score ; rapport hebdomadaire ; contrôle quotidien du témoin de sauvegarde (worker, `BACKUP_STATUS_FILE`) ; fichiers orphelins en rapport seulement par défaut ; comptes inactifs (loi 09-08) désactivés par défaut.

## 19/12/2026 — « Rien en dur », lot 4 et audit final (détail : docs/rubriques/contenu-editable.md § 16 à 19)
- Écrans de l'espace personnel et autres textes du site au dictionnaire (groupes « Espace personnel » et « Fiches, panier et
  parcours du site ») ; listes d'options servies par l'API éditables (libellés et ordre ; types de compte masquables) ;
  historiques des projets et des commandes composés à la lecture (clés `historique.*`, migrations 0046-0047).
- Audit automatique en CI (site et API) : un texte visible écrit en dur fait échouer les tests ; exceptions listées avec
  leur raison (admin interne, données structurées, noms de marques, attributions de cartes, texte juridique versionné de
  l'engagement de confidentialité).

## 19/12/2026 — Correctifs de la vérification A→Z, lot API (CORRECTIFS-A ; constats dans swarm/verif)
- **Rédaction et contenus des membres** (tech-01) : nouveau droit `can_manage_wisal_content` (rédaction ou modération) pour
  les contenus publiés par Wisal (pages CMS, formations sans organisme et leurs sessions, corbeille de ces contenus et du
  catalogue) ; `can_manage_content` (annonces, cessions, emploi, fiches pros, formations d'organismes, recherche de comptes
  et structures, exports) réservé à la **modération**. Formation d'un organisme pour un rédacteur : 403 explicite (admin-04).
- **Textes légaux publiés dès J0 en version provisoire** (parcours-04, tech-03) : `seed-legal` publie les 5 textes FR + AR
  avec le bandeau « Version provisoire — en cours de validation juridique » (`--brouillon` pour l'ancien comportement) ;
  étape ajoutée au guide de déploiement (§ 9) et à la recette J0. Remplace « jamais publiés sans approbation » : l'inscription
  et le paiement renvoyaient vers des pages vides.
- **CGU non acceptées** (#62) : l'API refuse toute écriture (403 `TERMS_REQUIRED`) d'un client qui doit (ré)accepter les
  conditions, sauf connexion/compte (`/api/auth/*`, mot de passe, sessions) et suppression du compte (loi 09-08).
- **Validation en français** (parcours-09, admin-07) : messages Zod génériques en français, modifiables dans l'admin (groupe
  « Messages d'erreur », code `VALIDATION_ERROR`) ; réponse 400 `{ code, message, details: [{ path, message, code }], fields }`.
- **Journal des e-mails** (tech-07) : conservation réglable `emails.retentionMonths` (12 mois par défaut, à valider par le
  conseil), purge chaque nuit ; adresse remplacée et contenu effacé à la suppression d'un compte. Structure dont le compte
  supprimé était le seul membre : retirée de la file de validation (admin-19).
- Type de compte « Annonceur » masqué par défaut à l'inscription (#64) ; pied de page des e-mails au dictionnaire
  (`email.pied.*`, admin-14) ; un seul e-mail par commande Fournitures ou inscription Academy (admin-13).

## 20/12/2026 — Qualité finale (fonction, design, simplicité ; agent QUALITE-FINALE)
- **Demande de financement** (parcours-17, compte obligatoire confirmé par Marouane) : l'inscription se fait **dans la page
  de demande** (formulaire + code e-mail sur place, sans changer de page), puis le formulaire s'affiche avec la simulation
  conservée. Benchmark : création de compte dans le tunnel (Pretto, Younited, Booking).
- **Nouveau type de compte « Architecte / entreprise de travaux »** (`designbuild_pro`, parcours-24, demandé par
  l'orchestrateur) : libellé modifiable (liste `option.type_compte`), pas de champ « structure » à l'inscription ; arrivée
  directe sur la création du profil professionnel (`/espace/pro`), actions rapides et conseil d'accueil dédiés.
  Migration 0051 (`ALTER TYPE account_type ADD VALUE`, sans retour arrière nécessaire : valeur inutilisée si abandonnée).
- **Tableau de bord admin** (admin-21) : « Non attribuées » = demandes ouvertes (étape de type ouvert) sans responsable,
  donc toujours ≤ « Demandes ouvertes » ; liens vers le pipeline et la liste à attribuer.
- **Journal de l'équipe** (admin-16) : cible lisible (`targetLabel`) pour les textes du dictionnaire (message d'erreur ou
  libellé de la clé) ; types de cible en français.
- **Transition de commande refusée** (admin-07) : libellés de la liste `statut.commande` dans le message, jamais les codes.
- **Cartes** (parcours-18) : la bibliothèque de carte n'est chargée qu'à l'approche de la carte (IntersectionObserver).
- **Images de cartes de résultats** (parcours-20) : emplacement neutre si la photo a disparu (page en cache).
- Design : badge « Exemple » dans la ligne d'étiquettes des cartes, galerie vide compacte, pied de page sur 2 colonnes de
  rubriques (ordinateur), Prénom / Nom côte à côte sur mobile, admin utilisable à 390 px (tableaux et barres d'outils
  contenus, tableau de bord en grille, groupes du dictionnaire en liste déroulante).
- `e2e/seed-supply.mts` idempotent et **non destructif** (l'ancienne version vidait la vue `supply_categories`, donc des
  termes de taxonomie).

## 21/12/2026 — Déploiement séparé dans le dépôt wisal-deploy (Marouane)
- **Nouveau dépôt `bicher20/wisal-deploy`** : toute l'infrastructure quitte `deploy/` (compose Dokploy prod + recette, Traefik, images PostGIS / statique / sauvegarde restic, scripts serveur et poste, carte de secours, Photon, voie Caddy de secours, guide « 10 étapes » = `docs/09-deploiement.md`, `docs/sauvegardes.md`, `docs/kit-deploiement.md`, partie serveur de `docs/securite.md`). Historique Git importé (git filter-repo). Les chemins `deploy/…` cités plus haut dans ce fichier désignent désormais ces fichiers dans wisal-deploy. Motif : changer d'outil de déploiement (Dokploy → Coolify, Kamal, k3s…) ou le mettre à jour sans toucher aux applications (benchmark : bonnes pratiques Argo CD, dépôt de configuration séparé).
- **Versions déployées** : `versions.env` (et `versions-recette.env`) de wisal-deploy = commits exacts des 3 applications. `scripts/versions.sh publier` place la branche d'environnement `production` (`recette`) de chaque dépôt sur ces commits après contrôles (fichier poussé, commit sur `main`, CI verte) ; Dokploy construit chaque image depuis cette branche, avec le Dockerfile de l'application. Retour arrière : `versions.sh retour`. Ne jamais committer sur `production` / `recette`.
- **Contrat d'environnement** : l'API publie `env.schema.json` (généré depuis `src/config/env.schema.ts` par `scripts/env-schema.ts`, testé par `tests/env-schema.test.ts`) ; la CI de wisal-deploy le lit à la version déployée et refuse un compose qui oublie une variable obligatoire ou en passe une inconnue. Le job « deploiement » a quitté la CI de ce dépôt.
- Jetons à créer par Marouane : `WISAL_GITHUB_TOKEN` (Dokploy, lecture seule de wisal-backend, construction de l'API) et `WISAL_LECTURE_DEPOTS` (secret de dépôt de wisal-deploy, lecture seule des 3 dépôts, CI).
- Guide CMI : retrait du point « encaissement pour compte de tiers / désactivation du paiement des formations partenaires » (gestion interne de la société, décision du 21/12).

## 21/12/2026 — Juridique et contact (décisions de Marouane, agent JURIDIQUE-CONTACT)

- **Identité légale** partout via le réglage `company.identity` (Paramètres › Société et contact) : ALL MEDICAL, SARL AU,
  capital 100 000 MAD, RC Meknès n° 39985 (Tribunal de première instance de Meknès), siège Rue 13 n° C4, Hay Moulay
  Ismail RCD, Meknès ; directeur de la publication M. Mouhsine Chbiki, gérant. **ICE et IF vides** : la ligne n'est
  affichée nulle part tant qu'ils ne sont pas renseignés (plus aucun « [à compléter] »). Jamais de CIN ni de date de naissance.
- **Contact** (`contact.public`) : téléphone et WhatsApp +212 6 61 94 31 27, contact@wisal.ma, donnees@wisal.ma (boîtes
  Capconnect), horaires affichés « 7 j/7, 9 h – 19 h » ; heures ouvrées du CRM passées à 7 j/7, 9 h – 19 h ; la promesse
  « rappel sous 2 h » reste.
- **Coordonnées bancaires uniquement sur demande** (e-mail ou téléphone), jamais de RIB affiché ; mention sur les crédits,
  le panier, les formations payantes, les commandes et l'échec de paiement.
- **Bouton WhatsApp** flottant (bas à droite, au-dessus des barres d'action mobiles) + bouton « Payer ou poser une
  question via WhatsApp » ; lien wa.me sans script ni cookie ; numéro, messages par contexte, pages et activation
  réglables (`whatsapp.widget`).
- **Textes juridiques définitifs v1** (FR + AR), validés par le client ; bandeau « provisoire » retiré ; CGU réglées en
  « v1 » (acceptation redemandée) ; note `docs/legal/NOTE-VALIDATION.md` (rédaction IA, validation client, avocat
  recommandé, déclarations CNDP F-214, F-211, F-113, F-118).
- **Durées de conservation actives** : comptes inactifs 24 mois + 30 j de préavis, candidatures et CV 24 mois, journal des
  e-mails 12 mois, audit 5 ans.
- **Encaissement pour le compte de tiers / validation par la banque** : sujet retiré (gestion interne de la société).
- Détail : `docs/rubriques/juridique-contact.md`.

## 21/12/2026 — Mesure d'audience et écran Statistiques (demande de Marouane ; détail : docs/rubriques/statistiques.md)

- **Outil : Umami 3 auto-hébergé** (licence MIT, **sans cookie**, base PostgreSQL dédiée `umami` sur le serveur) +
  **Google Search Console** pour le référencement. Benchmark (Umami, Plausible CE, Matomo, PostHog, GA4) : GA4 écarté
  (cookies → bandeau obligatoire, données chez Google), Plausible CE (ClickHouse ; entonnoirs, parcours et revenus
  exclus de l'édition communautaire) et PostHog (16 Go de RAM minimum en auto-hébergé) trop lourds pour le VPS,
  Matomo (PHP + MySQL : second moteur de base). Umami : API complète, propriétés d'événements, Core Web Vitals natifs.
- **Collecte par l'API Wisal** (`POST /api/stats/collect`, liste blanche stricte, aucune donnée personnelle, Do Not
  Track/GPC respectés, équipe et fiches d'exemple exclues) : aucun script ni domaine tiers sur le site, **CSP
  inchangée** ; le `/api/send` d'Umami est fermé au public, son tableau natif est sur `stats.wisal.ma` derrière
  Cloudflare Access. Conversions (leads, commandes, paiements, candidatures…) envoyées par l'API après succès.
- **Plan de marquage** réglable dans l'admin (événements coupables, domaines, échantillon Core Web Vitals, durée de
  conservation 25 mois, propriété Search Console) ; refus du visiteur par `?mesure=off` (stockage local).
- **Admin → Statistiques** (droit OpenFGA `can_view_stats` : commerciaux, modération, super admins) : vue d'ensemble,
  entonnoirs par rubrique (vues → contacts → leads → conversions), contenus, événements, recherche interne (termes sans
  résultat), Core Web Vitals, Référencement (Search Console par compte de service, clé JSON collée dans Dokploy),
  réglages ; comparaison de périodes, export CSV. Rapport hebdomadaire enrichi (visiteurs, pages vues, clics Google).
- Infrastructure : services `umami-init`, `umami`, `umami-admin` dans le compose de bicher20/wisal-deploy (production et
  recette), base sauvegardée par restic, contrôles wisal-doctor, secrets par generer-secrets.
- À valider : rotation mensuelle du sel des visites (quotidienne possible), accès des rédacteurs à l'onglet
  Référencement (non par défaut), texte « Mesure d'audience » des pages légales (fourni à l'agent JURIDIQUE-CONTACT).
## 22/12/2026 — Dépôts publics (Marouane) et audit V4
- **Les quatre dépôts (`wisal-backend`, `wisal-front`, `wisal-admin`, `wisal-deploy`) sont publics, volontairement**
  (confirmé par Marouane le 22/12/2026). Remplace la mention « trois dépôts privés » du 17/12. Conséquences :
  aucun secret ni donnée réelle dans un dépôt (déjà la règle ; historique complet contrôlé le 22/12, aucun secret
  trouvé) ; minutes GitHub Actions gratuites sur les runners standard ; le runner auto-hébergé n'est plus utile et
  GitHub le déconseille sur un dépôt public ; détection de secrets et de dépendances vulnérables à ajouter en CI
  (gitleaks, osv-scanner : roadmap L2). **Reste à décider par ALL MEDICAL** : le texte de `wisal-deploy/LICENSE`
  (« propriétaire et confidentiel ») et des en-têtes de licence des dépôts publics.
- Audit du code des quatre dépôts, registre open source et roadmap : `WISAL_PROJECT_AUDIT.md`,
  `OPEN_SOURCE_REGISTER.md`, `ROADMAP.md`.

## 22/12/2026 — CRM : relances des leads perdus, total et pagination du pipeline (roadmap L7, migration 0053)
- **« Relancer après N jours » devient effectif.** Quand un lead passe dans une étape « perdu » avec un motif dont
  `recontactAfterDays` vaut N, l'échéance est enregistrée sur le lead (`leads.recontact_at` = J+N). Tout autre
  changement d'étape l'efface (et une nouvelle perte la recalcule) : un lead sorti de « Perdu » n'est jamais relancé.
- **Mécanisme : échéance en base + balayage BullMQ toutes les heures** (`leads-recontact`, file `leads`), plutôt qu'un
  job différé par lead. Raisons : délais jusqu'à 730 jours (un job différé aussi long dépend de la persistance Redis et
  doit être retrouvé puis supprimé à chaque changement d'étape) ; la base reste la seule source de vérité ; le balayage
  est idempotent (ligne verrouillée, échéance relue puis effacée dans la même transaction) et rattrape seul une panne du
  worker. Même principe que le filet de sécurité des SLA (balayage toutes les 15 min).
- **À l'échéance, le lead revient à l'étape « Contacté »** (rouvert : `closed_at` et motif de perte effacés), et non à
  « Nouveau » : il a déjà été traité (premier contact fait), le remettre dans « Nouveau » le mélangerait aux demandes
  entrantes que le SLA et l'automatisation « Lead non traité » surveillent. Si « Contacté » est désactivée : première
  étape ouverte active. Un événement `recontact_due` (motif, échéance) est ajouté à l'historique ; le commercial
  attribué est notifié dans sa cloche (`notif.lead_relance`) et l'équipe dans son centre de notifications, catégorie
  « Rappels en retard » (`notif.equipe.lead_relance`, e-mail `lead_recontact` modifiable, commercial en copie).
- **API** : `GET /api/admin/crm/leads` renvoie désormais `{ items, total }` (total avec les mêmes filtres et les mêmes
  droits ; `items` inchangé, ajout rétrocompatible) et un ordre stable (date puis identifiant) pour la pagination par
  `offset`. Chaque lead (liste et fiche) expose `recontactAt` (date de relance programmée ou `null`).
- **Admin** : le pipeline affiche le total réel et charge la suite par pages de 100 (« Charger plus ») ; la liste CRM
  utilise le vrai total ; la fiche d'un lead perdu affiche la date de relance.

## 22/12/2026 — Recherche PostgreSQL : plein texte, trigrammes, pertinence et suggestions (roadmap L8, migration 0054)
- **Sans moteur externe** (option F du registre open source, § P4) : extensions standard `pg_trgm` et `unaccent`
  (contrib PostgreSQL, présentes dans `postgis/postgis:16-3.5-alpine`, « trusted » : créables par le propriétaire de la
  base). Typesense, Meilisearch et ParadeDB restent écartés tant que PostgreSQL suffit (service en plus, licences).
- **`wisal_unaccent(text)`** : enveloppe `IMMUTABLE` de `unaccent` (dictionnaire et schéma `public` explicites), seule
  forme admise dans une colonne générée ou un index. Normalisation commune : `wisal_unaccent(lower(...))`.
- **Colonnes générées stockées** (jamais écrites ni lues par l'application ; type Drizzle qui les masque des réponses
  JSON) et **index GIN** :
  - `listings.search_vector` (tsvector `french` sans accents : titre A, quartier + ville B, description C) et
    `listings.search_text` (titre, quartier, ville) en `gin_trgm_ops` ;
  - `cms_pages.search_vector` (titre A, chapô B, blocs D) et `cms_pages.search_text` (titre) pour les Actualités ;
  - `products.search_text` (Équipement : nom, marque, modèle, description) ; `supply_products.search_text` (nom,
    marque) et `supply_variants.sku` en trigrammes.
  Colonnes générées plutôt qu'index d'expression : la requête n'a pas à reproduire l'expression exacte de l'index.
- **Correspondance** (`src/modules/search/search.sql.ts`) : plein texte (`websearch_to_tsquery('french', …)`) OU
  sous-chaîne sans accents (`LIKE`, saisie échappée) OU mot proche (`<%`, `word_similarity` ≥ 0,6, fautes de frappe).
  **Pertinence** : `ts_rank_cd` (normalisé par la longueur) + `word_similarity`. Annonces Immo et Cession, Actualités.
  Équipement et Fournitures : même périmètre qu'avant (sous-chaîne), désormais sans accents et indexé ; pas de
  tolérance aux fautes ni de tri par pertinence (le tri de l'Équipement se fait sur le prix affiché, calculé en mémoire).
- **Tri** : sans `sort`, une recherche avec `q` est triée par pertinence, sinon par date (comme avant). Nouveau choix
  `sort=relevance` ; tout tri explicite (`recent`, prix, surface, distance) reste prioritaire. Alertes et Emploi passent
  `sort=recent` : ordre inchangé, correspondance plus tolérante. Filtres et PostGIS inchangés, même requête.
- **Suggestions** : `GET /api/search/suggest?q=&rubric=immo|transfer&limit=` (Zod : 2 à 60 caractères, limite ≤ 10),
  60 requêtes par minute et par IP (rendu serveur du site exempté), `Cache-Control: public, max-age=60`. Uniquement des
  annonces publiées et non expirées, champs déjà publics des cartes (titre, adresse, rubrique, ville) et villes avec
  leur nombre d'annonces publiées. Aucune donnée privée ni personnelle.
- **Contrat** : réponses de `/api/immo/listings`, `/api/transfer/listings`, `/api/media/articles` inchangées ; seul
  l'ordre par défaut d'une recherche avec `q` change. Description : un fragment au milieu d'un mot n'est plus trouvé
  (plein texte sur la description, trigrammes sur titre, quartier, ville).
- **Site** : champ de recherche avec suggestions (Immobilier, Cession), pastilles des filtres actifs retirables et
  « Tout réinitialiser », tri « Pertinence » quand un texte est saisi, état vide qui propose de relancer sans le texte,
  sans la ville ou sans filtre. Textes dans le dictionnaire (`content.registry.recherche.ts`).
- **À surveiller** : coût d'écriture des index GIN (`fastupdate` par défaut) ; seuil `pg_trgm.word_similarity_threshold`
  réglable si les suggestions sont trop larges ; mots vides français non reconnus une fois les accents retirés (« été »).

## 22/12/2026 — CRM : délai de première réponse en heures ouvrées (lot L-CRM-DELAI, sans migration)
- **But** : mesurer la promesse de l'accueil « Réponse sous 2 h ouvrées ». CRM des demandes adressées à Wisal.
- **Ce qui compte comme « réponse »** : le premier événement `call`, `email` ou `whatsapp` du lead enregistré par un
  membre de l'équipe (`lead_events.actor_id` renseigné, saisi dans l'historique du CRM). Ne comptent pas : la note
  interne (`note`), la transmission à un partenaire (`transferred_to_partner` : le demandeur n'a pas reçu de réponse),
  le changement d'étape, même vers une étape « compte comme contact » (déclaration sans trace d'échange),
  l'attribution, l'escalade SLA, la facturation, la relance automatique, et tout événement sans auteur. Si un appel est
  saisi après coup avec une date antérieure, c'est la date la plus ancienne qui compte (`min(created_at)`).
  **Différent de `leads.first_contact_at`** (chrono SLA, inchangé), qui s'arrête aussi sur une transmission ou une étape
  « contact » : les deux notions restent distinctes et cohabitent dans la fiche.
- **Délai** = minutes ouvrées entre la création du lead et cette réponse. **Heures ouvrées : nouveau réglage
  `leads.responseHours`** (Paramètres → CRM) : par défaut lundi-vendredi 9 h-18 h, fuseau `Africa/Casablanca`, mêmes
  jours fériés par défaut que le SLA (liste propre, à tenir à jour aussi), objectif `targetMinutes` = 120. Soirs, week-ends et jours fériés ne comptent pas. Réglage
  distinct de `leads.businessHours` (heures du SLA, samedi matin compris, réponse F4 du questionnaire) pour ne pas
  changer le SLA en place ; à fusionner si Marouane le souhaite. Validation : au moins un jour, fin après le début,
  fuseau reconnu.
- **Calcul en SQL à la lecture, rien n'est stocké** (donc pas de migration) : sous-requête « première réponse par lead »
  (index `lead_events (lead_id, created_at)`), puis intersection, jour local par jour local (`generate_series`), de
  l'intervalle [création, réponse] avec la plage ouverte du jour, au fuseau du réglage (changements d'heure gérés par
  PostgreSQL), jours fériés exclus (`src/modules/leads/leads.response.ts`). Avantages : un changement d'horaires
  recalcule tout l'historique, et la liste peut trier sur le délai côté serveur. À surveiller : coût proportionnel au
  nombre de jours entre création et réponse (ou maintenant pour un lead ouvert sans réponse) ; si le CRM grossit
  beaucoup, dénormaliser `first_response_at` par migration.
- **API (ajouts rétrocompatibles)** :
  - `GET /api/admin/crm/leads` et `GET /api/admin/crm/leads/:id` : chaque lead expose `firstResponseAt`,
    `firstResponseMinutes` (minutes ouvrées) et `firstResponseOnTime` (≤ objectif), `null` sans réponse. Nouveau
    paramètre `sort` de la liste : `created_desc` (défaut, ordre inchangé), `first_response_asc`,
    `first_response_desc` (leads sans réponse toujours en dernier, puis date de création).
  - `GET /api/admin/crm/stats?from=&to=` : nouveau bloc `firstResponse` sur les leads **créés** dans la période :
    `medianMinutes`, `p90Minutes` (interpolation linéaire, comme `percentile_cont`), `withinTargetRate` (% des leads
    répondus en `targetMinutes` au plus, sur la base « répondus + ouverts sans réponse dont l'objectif est déjà
    dépassé »), et les effectifs `leads`, `responded`, `missed`, `pending` (ouverts sans réponse encore dans
    l'objectif : exclus), `closedWithoutResponse` (clos sans réponse, doublon ou spam par exemple : exclus),
    `withinTarget`, `rateBase` ; mêmes indicateurs `byRubric` et `bySource` (source = `utmSource`, sinon « direct »,
    comme `bySource` existant). **Échantillon minimal 10** (`minSample`) : en dessous, valeurs `null` et
    `sufficient: false`, pour la médiane comme pour la part.
- **Droits inchangés** : statistiques réservées à `can_manage_leads` (403 pour un commercial sans rôle `sales`) ; liste
  et fiche suivent les règles existantes (un commercial sans `sales` ne voit que ses leads, donc que leurs délais).
  Réglage des horaires : `can_manage_settings`.
- **Admin** : colonne « 1re réponse » triable dans la liste, bloc « Première réponse » dans la fiche, carte « Délai de
  première réponse » (7, 30 ou 90 jours, détail par rubrique et par source) dans le tableau de bord, sans chiffre et
  avec un message sous 10 demandes ; formulaire des heures ouvrées et de l'objectif dans Paramètres → CRM.
- **Tests** : `tests/parcours/delai-reponse.test.ts` (soir, week-end, réglage modifié, première réponse seulement,
  statistiques et seuil, droits).

## 22/12/2026 — Fusion de la branche `integration-2026-12-21` dans `main` (statistiques, juridique et contact, dépôt wisal-deploy)
- Vraie fusion (`--no-ff`), pas de rebase. La migration de données `0053_juridique_contact` entrait en collision avec
  `0053_crm_relances` : elle est **renumérotée `0055_juridique_contact`** (générée par `drizzle-kit generate --custom`,
  instantané identique à 0054 car le schéma TypeScript ne change pas ; SQL repris à l'identique). Les sections
  « 21/12/2026 » ci-dessus viennent de la branche.
- `deploy/` est supprimé comme prévu (déploiement dans wisal-deploy). La seule modification faite entre-temps sur `main`
  dans `deploy/` (correctif `systemd-analyze` de `tester-runner.sh`, commit 045ad8f) existait déjà dans wisal-deploy.

## 22/12/2026 — Santé de l'API et panne de Redis (lot L-SANTE)
- **Constats vérifiés dans le code** : `/health/live` ne vérifie ni la base ni Redis (voulu : sonde de vie du
  processus, utilisée par le healthcheck Docker) ; `/health` vérifiait déjà base et Redis, sans délai borné ; aucune
  mesure du retard de l'outbox OpenFGA (un worker arrêté passait inaperçu). Hypothèse « Redis tombe → toute l'API
  échoue » **confirmée par un test** (`tests/rate-limit-redis-panne.test.ts`, premier cas) : avec un store Redis et les
  options par défaut d'express-rate-limit (`passOnStoreError: false`), l'erreur du store remonte au gestionnaire
  d'erreurs, donc **500 sur chaque requête `/api`** (limite globale montée sur tout `/api`).
- **Trois sondes** (`src/modules/health/`) :
  - `/health/live` : le processus répond, rien d'autre (inchangé) ;
  - `/health` : base (`select 1`) et Redis (`PING`), 200 ou 503 (doctor, vérification manuelle ; inchangé hors délais) ;
  - **`/health/ready`** (nouvelle) : base, Redis et **retard de l'outbox** = âge du plus ancien message `pending`,
    503 au-delà de `HEALTH_OUTBOX_MAX_LAG_S` (300 s par défaut). Surveillée par Gatus (wisal-Deploy).
  La route `/health` existante a été réutilisée pour la base et Redis (même code) ; l'outbox n'y est pas ajoutée :
  un worker arrêté ne doit pas rendre l'API « malade » pour un outil qui la redémarrerait ou la retirerait du routage.
  Les messages `failed` (abandonnés après 10 essais) ne comptent pas dans le retard : ils restent en base (table
  `outbox`, statut `failed`, `last_error`) et ne doivent pas bloquer la sonde indéfiniment.
- **Délai court** : chaque vérification est bornée par `HEALTH_CHECK_TIMEOUT_MS` (1 000 ms par défaut), en parallèle.
- **Aucune information sensible** dans la réponse : `{"status":"ok|degraded","checks":{"database":"ok|ko",…}}`
  seulement (valeurs `ok`, `ko`, `en_retard`) ; ni version, ni hôte, ni âge mesuré, ni message d'erreur (journalisés
  côté serveur). `Cache-Control: no-store`.
- **Panne de Redis : limites « fail-open » journalisées, sauf connexion et codes « fail-closed »**
  (`src/shared/middlewares/rateLimit.ts`, `redisBacked(nom, mode)`) :
  - **ouvertes** (la requête passe, limite suspendue) : limite globale `/api`, estimation Transfer, contact sans compte,
    Lab, géocodage, recherche et tags, Supply (commande, suivi), Studio visuel (équipe connectée seulement). Justification : l'API publique en lecture et les
    formulaires de lead continuent de répondre ; les autres protections restent (validation, CSRF, consentement,
    quotas métier en base) ; une panne de Redis est courte et signalée par Gatus (`/health/ready` en 503).
  - **fermées** (503 `SERVICE_UNAVAILABLE`, « Service momentanément indisponible… ») : `authLimiter` (connexion,
    inscription, codes OTP, mot de passe oublié et modifié, suppression de compte, Google, newsletter) et les quatre
    limites de la connexion par code e-mail. Justification : **sécurité d'abord** ; sans compteur partagé, la force
    brute sur les mots de passe et les codes ne serait plus freinée (les 5 essais par code restent en base, mais pas la
    demande de codes ni l'essai de mots de passe). Une connexion refusée quelques minutes est préférable.
  - Chaque commande Redis d'une limite est bornée à 500 ms : un Redis figé (sans refus de connexion) ne fait pas
    attendre les requêtes. Journal : une ligne `error` par limite et par minute au plus (champ `suppressed` = nombre de
    pannes non journalisées depuis), pour ne pas noyer les journaux.
- **Limites connues** : les requêtes passées pendant la panne ne sont pas comptées (limites ouvertes) ; les files BullMQ
  (e-mails, routage des leads) dépendent toujours de Redis : une écriture qui met une tâche en file peut échouer
  ou attendre pendant la panne (non traité dans ce lot, non testé).

## 22/12/2026 — Studio visuel : génération d'images avec validation humaine (lot L-MEDIA)

- **Principe** : un module `src/modules/visuels/` génère des illustrations éditoriales derrière une interface
  `ImageGenerationProvider` indépendante du fournisseur. Rien n'est publié sans validation humaine : une image validée
  entre dans la médiathèque existante (`media_assets`, même pipeline `uploadAsset` → `processImage`), il n'y a pas de
  second système de médias.
- **Fournisseurs** (`VISUELS_FOURNISSEUR`, défaut `factice`) :
  - `factice` : image déterministe produite par sharp (aplat marine, bande sarcelle, format). Défaut en développement,
    en test et en CI : **aucun appel réseau en CI** ;
  - `sdcpp` : serveur stable-diffusion.cpp (MIT) **séparé**, appelé en HTTP (`POST {SDCPP_URL}/sdapi/v1/txt2img`, clé
    facultative `SDCPP_API_KEY` en Bearer), avec FLUX.1-schnell (Apache-2.0) : 4 étapes, guidage 1. Jamais embarqué ;
  - `openai` : appel côté serveur seulement. Clé `OPENAI_API_KEY` (secrets Dokploy) jamais journalisée ni renvoyée ;
    modèle `VISUELS_OPENAI_MODELE` sans valeur par défaut. Aucun modèle ni prix n'est codé : à vérifier sur la
    documentation officielle le jour de l'intégration.
- **Migration** : tables `visuel_generations` (demandeur, fournisseur, modèle, modèle de prompt versionné, prompt final,
  paramètres, format, nombre de variantes, statut `en_attente` → `en_cours` → `proposee` / `echec`, puis `validee` ou
  `rejetee`, motif, coût estimé) et `visuel_variantes` (clé de stockage **privée** `visuels/brouillons/…`, dimensions,
  octets). Sur `media_assets` : `origine` (`televerse` par défaut, `ia`, `capture`), `fournisseur`, `modele`, `prompt`,
  `parametres`, `droits`.
- **API** `/api/admin/visuels` (permission `can_edit_content`, comme la médiathèque) : `GET /modeles` (modèles de prompt,
  formats, fournisseur, budget du mois), `POST /` (202, limite de 20 lancements par heure et par membre), `GET /`,
  `GET /:id` (suivi par polling), `GET /:id/variantes/:numero/apercu` (aperçu privé, `Cache-Control: private, no-store`),
  `POST /:id/valider` (texte alternatif obligatoire, crée le média `origine = ia`), `POST /:id/rejeter` (motif obligatoire).
- **Garde-fous** :
  - prompt construit à partir de **modèles versionnés** côté serveur (`modeles.ts`), plus de courtes précisions (300
    caractères) ; jamais de prompt libre ;
  - **termes interdits** (réglage `visuels.termesInterdits` : patient, avant/après, logo, marque, témoignage,
    certification…) refusés en mots entiers, sans accents ni casse ;
  - **budget mensuel** (réglage `visuels.budget` : plafond, devise, coût par image et par fournisseur) contrôlé sous verrou
    transactionnel, refus net au-delà. Le coût OpenAI est vide par défaut : toute génération OpenAI est refusée tant que
    l'équipe ne l'a pas saisi ;
  - **délai maximal** par appel (`VISUELS_DELAI_MS`, 120 s par défaut) et **2 essais** ;
  - **contrôles automatiques** : type réel (PNG, JPEG, WebP), dimensions conformes au format, 20 Mo au plus, image non
    uniforme (écart-type des pixels), puis recadrage au rapport exact et réencodage WebP.
- **File BullMQ `visuels`** (worker, une génération à la fois). Journal : `visuels.generation`, `visuels.validee`,
  `visuels.rejetee`, `visuels.echec`.
- **Admin** : onglet « Studio visuel » de la médiathèque (modèle, format, variantes, suivi, comparaison, validation avec
  texte alternatif ou rejet, budget consommé).
- **Limites connues** : variantes des brouillons conservées (pas encore de ménage automatique) ; serveur
  stable-diffusion.cpp absent du compose de wisal-deploy (variables facultatives, déclarées dans env.schema.json) ; lot
  de démonstration non généré (aucune clé ni GPU disponible, voir ARCHITECTURE_MEDIA § 6).

## 22/12/2026 — Stabilisation des médias : factice interdit en production, sous-titres, dimensions impaires
- **Studio visuel, fournisseur `factice` en production** : constaté que le compose de production ne transmettait aucune
  variable `VISUELS_*` à l'API, donc `VISUELS_FOURNISSEUR=factice` par défaut, studio « disponible » et images factices
  validables puis publiables. Désormais, quand `NODE_ENV=production` (recette comprise), `factice` est **indisponible**
  sauf `VISUELS_FACTICE_AUTORISE=true` (défaut `false`, réservé aux essais en recette) : `GET /modeles` répond
  `disponible: false`, `POST /` répond 503, le worker passe en échec une génération factice en file, et une proposition
  factice existante ne peut plus être validée (409 `VISUELS_FACTICE_INTERDIT`, le rejet reste possible). Hors production,
  rien ne change (défaut de développement, de test et de CI).
- **Contrat stable-diffusion.cpp vérifié sur un vrai `sd-server`** (master-96eeca1, FLUX.1-schnell Q4_0, 256×256, 1 étape) :
  `POST /sdapi/v1/txt2img` accepte le corps actuel (`prompt`, `negative_prompt`, `width`, `height`, `steps`, `cfg_scale`,
  `sampler_name`, `seed`, `batch_size`), renvoie `{ images: [base64 PNG sans préfixe], info, parameters }` avec autant
  d'images que `batch_size` (graines n, n+1), et refuse sans `Authorization: Bearer` (401). Corps inchangé.
- **Sous-titres** : `captions_version` n'est plus remis à null au retrait mais gardé en négatif ; un nouvel envoi repart de
  la valeur absolue + 1, incrémentée par la base. Une adresse `.vtt?v=N` (servie en cache `immutable` d'un an) n'est donc
  jamais réutilisée pour un autre texte. Pas de migration (colonne entière nullable inchangée).
- **Vidéos** : le redimensionnement arrondit aussi au pair le côté borné (`trunc(x/2)*2`) : une source de largeur ou de
  hauteur impaire sous 1280 px (capture d'écran 853×480) n'est plus refusée par libx264 (`yuv420p`).

## 22/12/2026 — Vidéos courtes de marque dans les pages (lot L-VIDEO, migration 0057)
- **Pas de nouveau bloc ni de second lecteur** : le bloc « Vidéo » existant (source « Vidéo de la médiathèque ») sert les
  vidéos de marque (~17 s, 16:9 ou 9:16, voix off). YouTube et Vimeo gardent leur façade (lecteur chargé au clic) ; la
  vidéo de la médiathèque est lue par le `<video>` natif du navigateur (composant `VideoCourte` du site).
- **Son conservé** : le traitement de la médiathèque gardait seulement l'image (`-an`). La première piste audio est
  désormais réencodée en AAC 96 kb/s stéréo (voix off) ; une vidéo sans son reste sans son. Mise à l'échelle sur le
  grand côté (1280 px au plus) : un portrait 9:16 n'est plus envoyé en 1080 × 1920.
- **Jamais de lecture automatique avec le son** (WCAG 1.4.2, règles des navigateurs) : lecture au clic, `preload="none"`,
  affiche WebP de la médiathèque. Nouveau champ du bloc `autoplayMuted` (vidéo de la médiathèque seulement, refusé pour
  YouTube/Vimeo) : lecture muette en boucle tant que la vidéo est visible (IntersectionObserver), jamais si le visiteur
  demande de réduire les animations ; un bouton « Mettre la vidéo en pause » (WCAG 2.2.2) et un bouton « Lire avec le
  son » (reprise au début, contrôles natifs).
- **Sous-titres WebVTT** : envoyés sur la fiche d'une vidéo de la médiathèque (`PUT /api/admin/mediatheque/:id/captions`,
  fichier `.vtt` UTF-8 de 100 Ko au plus, en-tête `WEBVTT` et au moins un repère horaire ; retirés par `DELETE`).
  Fichier public `cms/<uuid>.vtt`, version propre `captions_version` (adresse `?v=`), servi avec la page dans `media`
  (`captions`). Gardés si la vidéo est remplacée.
- **CORS sur media.<domaine> pour `*.mp4` et `*.vtt`** (serveur statique, dépôt wisal-deploy), origines Wisal seulement (comme les tuiles) : un `<track>` d'un
  autre domaine n'est lu que si le lecteur est en `crossorigin="anonymous"`, ce qui exige CORS sur la vidéo et ses
  sous-titres. `Content-Type: text/vtt` explicite (nosniff). En développement, l'API sert `/media` avec CORS pour
  `http://localhost:*`.
- **Aucun décalage de mise en page** : le cadre de la vidéo prend le ratio de la vidéo (largeur et hauteur enregistrées
  par la médiathèque, 16:9 par défaut) ; un portrait est limité en largeur pour rester dans l'écran.

## 22/12/2026 — Images à la bonne taille : variantes de largeur WebP + AVIF (L-IMG-VARIANTES, migration 0058)
- **Constat** : chaque photo n'avait que deux fichiers, `-lg.webp` (plus grand côté `maxPx`, 1600 par défaut) et
  `-sm.webp` (480 × 360 recadrée). Un mobile téléchargeait la grande taille ou une vignette coupée.
- **Variantes** (photos d'annonces `listing_photos` et images de la médiathèque `media_assets`) : largeurs **480, 960 et
  1600**, sans agrandissement — une largeur n'est écrite que si elle est **strictement inférieure** à celle de la grande
  taille, qui sert alors de plus grande variante (avec `maxPx` = 1600, une photo paysage reçoit donc 480 et 960 ; la
  variante 1600 n'existe en fichier propre que si `maxPx` est réglé au-dessus). Fichiers : `<clé>-w480.webp`,
  `<clé>-w480.avif`, `-w960.*`, `-w1600.*` et **`<clé>-lg.avif`** (AVIF de la grande taille). `-lg.webp` et `-sm.webp`
  sont inchangés (mêmes clés, même encodage) : aperçus de liens, admin et anciennes photos continuent de fonctionner.
  Décodage une seule fois (pixels de la grande taille réutilisés), aucune métadonnée (EXIF, XMP, ICC) dans les variantes.
- **AVIF retenu, à l'effort 0** (qualité 55) — banc d'essai du 22/12/2026 sur une photo réelle 4000 × 3000 JPEG
  (1 232 838 o, Intel Core Ultra 7 265U, libvips limité à un fil, médiane de 3 passages) :

  | fichier | dimensions | WebP q80 | AVIF e0 | AVIF e2 | AVIF e4 |
  |---|---|---|---|---|---|
  | w480 | 480 × 360 | 21 424 o · 173 ms | 14 112 o · 165 ms | 13 713 o · 399 ms | 12 929 o · 5 548 ms |
  | w960 | 960 × 720 | 73 210 o · 492 ms | 47 126 o · 433 ms | 45 557 o · 1 270 ms | 43 177 o · 14 263 ms |
  | 1600 | 1600 × 1200 | 188 452 o · 1 688 ms | 117 473 o · 850 ms | 114 716 o · 2 998 ms | — |

  L'effort 0 coûte autant que le WebP pour 35 à 38 % d'octets en moins ; l'effort par défaut (4) reste 10 à 30 × trop lent
  (ce qui avait fait écarter l'AVIF dans `docs/rubriques/stockage.md`). La grande taille reste en WebP (aperçus de liens
  WhatsApp, Facebook, LinkedIn qui ne lisent pas l'AVIF).
- **Coût mesuré avec le code du lot** (`processImage`, même photo, un fil) : **1 891 ms → 3 609 ms** par photo envoyée
  (+1,7 s). Stockage par photo : **205 932 o** (lg 188 452 + sm 17 480) → **479 277 o** (+ w480 21 424 / 14 112,
  w960 73 210 / 47 126, lg.avif 117 473) : × 2,3. Octets reçus par le visiteur : carte mobile (112 px, écran ×3) → w480
  AVIF 14 112 o au lieu de la vignette recadrée ou de la grande taille (188 452 o) ; galerie mobile (88 vw) → w960 ou
  lg.avif (47 126 / 117 473 o) au lieu de 188 452 o.
- **Base** : colonne `variants` (jsonb, `{ widths, avif }`) sur `listing_photos` et `media_assets` ; **null = photo
  antérieure** (seulement `-lg` et `-sm`). Pas d'autre changement de schéma.
- **API (contrat additif, aucun champ retiré)** : chaque photo d'annonce (`photos[]` des fiches Immobilier et Cession)
  et chaque image de la médiathèque (`media` des pages du CMS, médiathèque de l'admin) gagnent
  `variants: [{ w, url, type }]` — de la plus petite à la plus grande, AVIF avant WebP à largeur égale, la dernière
  étant `-lg.webp` (adresse identique à `large`) ; médiathèque : même paramètre `?v=` que `large`. Les cartes de
  résultats gagnent `photoVariants` (variantes de la première photo) à côté de `photo`. Photo antérieure : `[]`.
- **Suppression** : `imageFileKeys(clé)` liste tous les fichiers possibles d'une photo (lg, sm, lg.avif, w480/w960/w1600
  en WebP et AVIF) ; utilisé par la suppression d'une photo, d'une annonce (espace et corbeille de l'admin), d'un média,
  le ménage des médias inutilisés et la purge des données d'exemple. Remplacement d'un média (même clé) : les variantes de
  l'ancienne image sont effacées avant l'écriture des nouvelles. Le balayage des fichiers orphelins (UUID dans le chemin)
  couvre les variantes sans changement. **Sauvegardes** : les variantes restent sauvegardées (contrairement aux
  vignettes `-sm`) — la colonne `variants` les déclare présentes, une restauration sans elles casserait les `srcset`.
- **Photos déjà stockées** : `scripts/images-variantes.ts` (module `src/modules/uploads/variantes.reprise.ts`),
  **lancé à la main uniquement**, jamais planifié. Simulation par défaut (encode sans rien écrire et compte),
  `--appliquer` pour écrire, `--max N` pour avancer par lots. Idempotent : seules les lignes à `variants` null sont
  traitées ; la ligne n'est renseignée qu'après l'écriture de ses fichiers (une interruption est reprise au passage
  suivant) ; `-lg.webp` et `-sm.webp` ne sont jamais modifiés ; `-lg` absent → compté « manquant », ligne laissée à null.
  Source : la grande taille WebP (l'original n'est pas conservé). En production : sauvegarde, puis
  `node dist/scripts/images-variantes.js` (simulation), puis `--appliquer`, hors des heures d'envoi.
- **Site** : composant `VariantImage` (wisal-front) — avec variantes, `<picture>` construit par `getImageProps` de
  next/image : `<source type="image/avif">` puis `<img>` WebP, `srcset` en largeurs réelles et `sizes` de chaque
  emplacement, fichiers servis tels quels par le stockage (sans l'optimiseur Next ni son cache disque) ; sans variantes,
  `<Image>` inchangé. Cartes Immobilier et Cession, galerie (toutes mises en page), blocs image du CMS. Plein écran
  (yet-another-react-lightbox) : plus grande variante WebP.
- **Studio visuel** : une image générée puis validée entre dans la médiathèque par `uploadAsset` → `processImage(…, { widths: true })` : elle reçoit les mêmes variantes. Les propositions en attente de validation restent sans variantes (`processImage` sans option).
- **Hors périmètre** : Équipement, Fournitures, Labos, Design & Build, couvertures d'articles (`cms.service` sans lecture
  de la médiathèque) gardent leurs deux fichiers ; `processImage` ne produit des variantes que sur demande
  (`{ widths: true }`). La reprise du stockage léger (`stockage.reprise.ts`) régénère aussi les variantes et met la
  base à jour (23/12/2026).

## 23/12/2026 — Documents, médias, studio visuel et pages : corrections de l'audit (lot B4, sans migration)

**Documents privés**
- **PDF** : lecture (pdf-lib) et recompression (qpdf) dans des processus séparés de l'API, un PDF à la fois, bornés à 300 Mo
  de mémoire **réelle** et 60 s au total, sans accès aux secrets. Au-delà, le processus est coupé et l'original est gardé tel
  quel. `--max-old-space-size` seul ne suffisait pas (445 Mo mesurés pour 200 demandés).
  Un PDF signé n'est jamais réécrit, quelle que soit la forme de la signature.
- **Images** : PNG et WebP gardent exactement leurs pixels. EXIF et XMP sont **toujours** retirés, y compris si le traitement
  échoue, est désactivé ou si le serveur est occupé : les blocs sont alors enlevés sans décoder l'image. Si la structure du
  fichier ne le permet pas, il est refusé avec un message clair. Le profil de couleur et l'orientation sont gardés.
- **Téléchargement** : fichier contrôlé avant toute réponse. Absent : 404 ; illisible : 500. Une consultation n'est
  journalisée que si le fichier est lisible.
- **Quantités** : 30 pièces par demande de financement, data room, projet ou devis ; par compte client, 100 envois par heure et
  5 Go par jour, comptés en base (la limite tient sans Redis) ; l'équipe Wisal n'a pas ce quota. Le demandeur d'un financement
  peut retirer une pièce tant que sa demande n'est pas clôturée. Sous 1 Go de disque libre, les envois de documents sont refusés ;
  automatisation « Espace disque du serveur » : alerte quotidienne à l'équipe sous 10 % libres.
- **Retrait** [J] : toute suppression, purges automatiques comprises, garde dans le journal d'audit la preuve des
  consultations, réduite au nécessaire : compte et date (500 au plus, total exact), sans adresse IP. Le nom de la pièce n'est
  jamais recopié pour un financement, une cession, un laboratoire ou un CV. **Durée** : celle du journal d'audit, 60 mois par
  défaut (réglage `audit.retentionMonths`), puis effacement automatique. Durée et contenu à relire par un juriste.
- **Fichiers orphelins** : un fichier privé n'est gardé que si une ligne de `documents` porte son chemin exact.

**Médiathèque**
- **Usage** d'un média : page en ligne, brouillon, version restaurable, réglage, publicité. Avant tout effacement, le reste
  de la base est aussi contrôlé. Une image citée seulement par une ancienne version se remplace mais ne se supprime pas.
- **Remplacement** : nouveaux fichiers, puis base, puis retrait des variantes en trop ; un échec remet l'ancienne image.
- **Mémoire** : PDF, vidéos, images et empreintes 3D partagent un budget de 440 Mo par processus. API au repos 214 (mesuré) +
  réserve 114 + travaux 440 = 768 Mo, la taille du conteneur (`/tmp`, en mémoire, est compté). Un PDF (400) ou une vidéo (435)
  à la fois, ou deux images (120 chacune). Attente : 20 s pour un document, enregistré ensuite sans être allégé ; 90 s pour
  une photo ou une vidéo, puis 503. Panne de ffmpeg : 503 et journal, sans accuser le fichier.

**Studio visuel**
- **Budget** : tout essai compte, échec compris, réservé avant l'appel. Seules les images que le fournisseur n'a pas pu
  facturer (refus HTTP, connexion jamais établie) sont rendues. Le second essai n'est lancé que s'il tient dans le plafond, jamais
  après une panne de notre serveur (disque plein).
  Prudence supplémentaire à la mise en service d'un fournisseur payant : plafond de dépense dans son compte.
- **Redis arrêté** : la limite horaire du studio passe en « refus » (elle laissait passer) ; les autres limites ne changent
  pas. Mise en file impossible : 503, rien n'est compté. Un balayage reprend les générations interrompues.

**Pages (CMS)**
- **Programmation** : la page sort avec son dernier brouillon enregistré. Programmer une page déjà en ligne est refusé (elle
  disparaissait du site jusqu'à la date). Une page qui n'est pas sortie 15 minutes après l'heure prévue est signalée à l'équipe
  (automatisation « Publication programmée en retard »).
- **Date de publication** : celle de la première mise en ligne, jamais remplacée par une republication.
- **Adresse changée** : l'API répond 404 `PAGE_MOVED` avec `details.redirectTo` ; le site en fait une redirection 301. La
  dernière version publiée sous chaque ancienne adresse n'est jamais effacée de l'historique.
- **Deux rédacteurs** : `base` (version et date du brouillon lues à l'ouverture), facultatif ; 409 `PAGE_CHANGED` si la page
  a changé entre-temps.

## 23/12/2026 — Comptes, accès, demandes et rubriques : corrections avant production (lot B5)

- **Réponse de renouvellement perdue** (S-1). Le jeton de renouvellement tout juste remplacé reste accepté **30 secondes**, par le
  même navigateur, tant que son remplaçant n'a pas servi à un renouvellement : l'API rend la même session et le **même**
  jeton, sans en créer un deuxième. Pour cela, le nouveau jeton est déduit de l'ancien, de l'identifiant de session et de
  `JWT_SECRET` (HMAC-SHA-256) ; rien de plus n'est conservé en base. Au-delà, ou si le remplaçant a servi : vol probable,
  toute la connexion est révoquée, comme avant. Trace `auth.refresh_replayed`. Se déconnecter, ou fermer une session de la
  liste, révoque la connexion entière (session en cours et remplaçantes) : aucun délai de grâce après une révocation.
- **Jeton d'accès expiré** (S-2). Le cookie `wisal_at` dure 30 jours, comme celui de renouvellement ; le jeton qu'il contient garde ses
  15 minutes. Une route ouverte à tous qui reçoit un jeton bien signé mais expiré répond **401 `TOKEN_EXPIRED`** au lieu de
  servir un client connecté comme un visiteur (panier vide, commande sans compte). Jeton absent, illisible ou session
  révoquée : visiteur. Un renouvellement refusé (401) efface les cookies, même sans jeton de renouvellement ; une panne ne
  les efface plus. **À mettre en ligne avec ou après le site** qui sait renouveler puis recommencer (lot F1). Le tableau des
  cookies de la politique de confidentialité indique encore 15 minutes pour `wisal_at` : à corriger (contenu juridique).
- **Départ d'un membre d'une structure** (A03-2, A15-2). Un seul chemin, `detachMember`, pour l'espace client et l'équipe Wisal. Dans
  la même transaction : adhésion, droit de recruteur et **annonces publiées pour la structure**, qui passent à son propriétaire
  avec le droit OpenFGA `owner` (candidatures, CV, dossier de cession, publication directe). Les annonces personnelles
  restent à leur auteur ; les CV débloqués avec ses propres crédits aussi (A03-11). Départs passés : `scripts/structures-reprise.ts`,
  simulation par défaut puis `--appliquer`, à lancer une fois après la mise en ligne.
- **Équipe de recrutement** (A03-10). L'API est complète (membres : `/api/account/organizations/:id/members`, recruteurs :
  `/api/career/organizations/:id/recruiters`) et couverte par les tests, retrait compris. L'écran « Équipe » du site reste à faire.
- **Centre de notifications de l'équipe** (A07-5). Chacun ne lit que les catégories que son rôle permet : demandes, rappels en retard et
  messages (`can_manage_leads`), modération (`can_moderate`), remboursements (`can_manage_orders`) ; résumés, quotas, sauvegardes et
  alertes techniques pour tous. Vaut pour la liste, le filtre, le compteur et « tout lu ». Une catégorie ajoutée sans être
  classée n'est lue que par les super admins. Le journal des envois ne renvoie plus le contenu des e-mails, et masque
  l'objet d'une catégorie que le rôle ne peut pas lire. `docs/securite.md` fait foi ; `notifications-admin.md` est aligné.
- **Codes par e-mail** (A07-6). Confirmation, connexion par code et mot de passe oublié : un code bloqué (5 essais, ou 20 par jour) répond comme
  un code faux ou une adresse inconnue, `400 OTP_INVALID`, « Code invalide ou expiré. Demandez un nouveau code. ». Le blocage
  reste appliqué et noté au journal d'audit. La seconde étape après un mot de passe juste garde `OTP_LOCKED`.
- **Adresse changée par l'équipe** (A07-8). L'ancienne adresse reçoit à chaque fois un e-mail de sécurité (modèle modifiable
  `account_email_changed`, priorité « critique »), avec la nouvelle adresse en partie masquée et un lien vers la page Contact.
- **Connexion Google** (A07-10). Un compte déjà lié à une identité Google n'est plus relié à une autre qui porte la même adresse :
  `409 GOOGLE_ACCOUNT_MISMATCH`, avec renvoi vers la connexion par code. Trace `auth.google_mismatch`.
- **Invitation d'un membre de l'équipe** (A10-2). Le bouton mène à `/mot-de-passe-oublie` du site, seule page où choisir son mot de passe
  avec le code et en redemander un (comme l'invitation d'un client) ; l'e-mail donne ensuite l'adresse de l'administration
  (variable `adminUrl`). La page `/activer` de l'admin n'a jamais existé.
- **Suppression d'un compte** (A03-13). Avant l'anonymisation, les inscriptions à venir sont annulées (la place revient à la liste d'attente) et
  les candidatures ouvertes retirées, par les mêmes chemins qu'une annulation par la personne ; l'historique passé reste. Aucun
  e-mail ne part vers un domaine `.invalid` (comptes supprimés).
- **Export du compte** (A03-16) : inscriptions aux formations (`academyRegistrations`) et structures qui ont débloqué le profil
  (`profileUnlocks`) ajoutées.
- **Retour arrière des migrations** (A08-3). Drizzle ne compare que la date de la dernière migration appliquée : une migration plus
  ancienne retirée du journal n'est jamais rejouée. Le démarrage s'arrête donc si le journal de la base a un trou, en
  nommant les migrations absentes ; un fichier modifié après application est seulement signalé, des lignes en plus (image
  plus ancienne) sont acceptées. Les scripts de `drizzle/rollback/` refusent de s'exécuter si leur migration n'est pas la
  dernière, et retirent tous leur ligne du journal. Dans les autres cas : restaurer une sauvegarde complète.
- **Gardes de l'administration** (S-7, A07-11). `tests/authz.test.ts` lit dans Express toutes les routes sous `/api/admin` et vérifie en les
  appelant : 401 sans session, 403 pour un client, avant tout contrôle de saisie. Aucun nombre de routes n'est plus écrit à
  la main : le test fait foi.
- **Changements de droits simultanés** (contrôle B3, E7). Retrait et changement de rôle d'un membre de structure, rôles personnalisés et
  accès de l'équipe lisent l'état actuel **sous verrou** avant d'en déduire les droits OpenFGA à retirer. Sans cela, deux
  modifications au même instant pouvaient laisser ouvert un droit que l'écran ne montrait plus.

## 23/12/2026 — Annonces, cession, emploi et alertes : corrections avant production (lot B1, sans migration)

- **Prix de cession masqué** : un prix que le cédant n'affiche pas ne sort plus vers le demandeur ni vers le public.
  La demande « Financer cette reprise » garde le prix pour l'équipe, avec l'indicateur `askingPriceVisible` (état de
  l'annonce au moment de la demande) ; le détail de la demande et l'export du compte ne le montrent que si l'indicateur
  vaut vrai. Une demande déjà enregistrée, sans indicateur, est traitée comme masquée. Le tri par prix et les bornes de prix
  ignorent les prix masqués (toujours en dernier, dans les deux sens).
- **Export du compte** : les demandes sortent par colonnes choisies, sans commercial attribué ni annonceur ; les
  candidatures sans la note privée du recruteur ; les annonces sans l'identifiant du modérateur.
- **« À la une » pendant une vérification** : la tâche horaire ne termine plus la mise en avant d'une annonce en
  vérification ; elle reprend à l'approbation. La date de fin n'est pas repoussée du temps de vérification (à décider par
  le client).
- **Photos de l'annonceur** : une photo ajoutée à une annonce en ligne ou expirée (Immobilier, Cession) la renvoie en
  vérification, comme un texte modifié, sauf structure approuvée ; supprimer ou réordonner reste libre. Le site est
  revalidé dans tous les cas. L'équipe Wisal n'est pas concernée. Revente de matériel : une photo ajoutée **ou supprimée**
  renvoie en vérification et retire le badge « Vérifié par Wisal ». La réponse d'envoi indique le nouveau `status`.
- **Candidature retirée** : le retrait met fin à l'accès du recruteur (coordonnées, lettre, profil, CV ; lien du CV refusé
  en 409 `WITHDRAWN`). Il garde le nom, la date et sa note. Un retrait est définitif : une étape n'est écrite que si la
  candidature est encore à celle qui a été lue. Le fichier du CV reste stocké jusqu'à la purge (effacement immédiat : à décider).
- **Annonce expirée modifiée** : elle repasse en vérification comme une annonce en ligne (Immobilier, Cession, Emploi) ; sans
  modification, la prolongation reste en un clic. Modifier, soumettre et prolonger contrôlent le statut au moment de
  l'écriture (409 si l'annonce a changé entre-temps).
- **Corbeille** : l'annonceur ne republie plus une annonce que l'équipe a mise à la corbeille (409 `IN_TRASH`) ; la purge ne
  supprime jamais une annonce qui n'est plus archivée (elle reste dans la corbeille, visible par l'équipe).
- **Alertes de recherche** : chaque alerte est traitée à part ; un échec est journalisé (`Alerte de recherche non envoyée`,
  avec son identifiant) et repris au passage suivant. Zone de carte et contour dessiné sont enregistrés en texte ; les
  alertes déjà enregistrées sous l'ancienne forme restent lues. Une alerte hebdomadaire en pause, ou d'un compte
  suspendu, n'envoie plus d'e-mail.
- **Cession et contact direct** : le téléphone du cédant n'est jamais communiqué, même si le contact direct est le réglage par
  défaut ou avait été activé ; l'admin ne peut plus l'activer sur une cession (409 `ANONYMOUS_LISTING`).
- **Adresse d'une cession** : recalculée quand le cédant ou l'équipe change le titre ou la ville (un nom de cabinet corrigé n'y reste plus) ;
  l'ancienne adresse répond « introuvable », sans redirection, pour ne pas révéler l'ancien titre.
- **Décision de modération** : l'admin peut envoyer `updatedAt` (version affichée) ; si l'annonce ou ses photos ont changé
  depuis, 409 `LISTING_CHANGED` et l'annonce reste en attente. Champ facultatif tant que l'ancien admin est en service.
- **Demandes d'accès au dossier** : le cédant ne voit plus une demande écartée par l'équipe avant pré-qualification (lue dans le
  journal d'audit, faute de colonne dédiée) ; la réponse à sa décision ne contient plus que `id` et `status`.
- **Fermeture de l'accès au dossier** : le cédant et l'équipe Wisal peuvent fermer un accès ouvert à tout moment
  (`decision: 'revoke'` sur les deux routes de décision) ; la demande passe à « refusée ». Quand la cession est archivée ou mise
  à la corbeille, **tous** les accès se ferment seuls et les demandes reviennent à « pré-qualifiée » : après une remise en ligne,
  le cédant redonne son accord, repreneur par repreneur (409 `LISTING_ARCHIVED` tant qu'elle est retirée). Une cession vendue
  se retire par l'archivage : il n'y a pas de statut « vendue ». Le droit est retiré, le repreneur prévenu, l'action journalisée ;
  documents et journal restent au cédant et à l'équipe. Un lien déjà émis reste valable jusqu'à 5 minutes.
- **Suspension de l'accès au dossier** : tant que la cession est expirée, dépubliée ou renvoyée en correction par l'équipe,
  un repreneur approuvé ne voit plus la liste ni les documents (403 `ROOM_SUSPENDED`, message clair ; `suspended` dans « Mes
  demandes »). Sa demande et ses droits ne changent pas : l'accès revient seul à la remise en ligne. Un accord donné
  pendant la suspension est annoncé comme tel (« dossier consultable à la remise en ligne »), jamais « accès accordé ». Pendant une simple
  vérification d'une annonce en ligne, l'accès reste ouvert, pour ne pas couper une négociation. Une annonce resoumise après
  correction ou dépublication, ou modifiée après expiration, reste suspendue jusqu'à son approbation.
- **Réouverture d'un accès fermé par erreur** (`decision: 'reopen'`) : personne ne défait la décision de l'autre. Le cédant ne
  rouvre que ce que son côté a fermé (lui ou un autre éditeur de sa structure) ; une fermeture de l'équipe : 403
  `CLOSED_BY_TEAM`. L'équipe rouvre ses propres fermetures, ce qui rétablit l'accord déjà donné ; pour une fermeture du cédant,
  la demande revient à « pré-qualifiée », il est prévenu et lui seul redonne l'accord (403 `SELLER_CONSENT_REQUIRED` pour
  l'équipe ; même règle après un retrait de l'annonce). Jamais après un refus, ni tant que l'annonce est retirée. `reopenable`,
  dans les listes, suit cette règle selon la personne qui lit. Un compte de l'équipe agit pour l'équipe, sauf sur sa propre annonce.
- **Dossiers d'avant cette mise à jour** (sans migration, d'après le journal) : une cession retirée, dépubliée ou renvoyée en
  correction puis resoumise reste suspendue jusqu'à son approbation ; un accord donné avant le dernier retrait de l'annonce ne
  compte plus et la demande s'affiche « pré-qualifiée », à confirmer par le cédant.
- **Rémunération masquée** : le salaire maximum et son unité ne sont plus dans la fiche publique d'une offre qui les masque ; le tri
  par salaire place ces offres en dernier. Le recruteur les voit toujours.
- **CVthèque, profil déjà débloqué** : le recruteur garde l'accès si le candidat passe ensuite en « Candidatures seulement » ou en
  « Masqué » (référence : Indeed) ; les deux textes montrés au candidat le disent. La suppression du compte coupe cet accès.

## 23/12/2026 — Worker, outbox, e-mails et panne de Redis (lot B3)

- **Droits d'accès (outbox) : le dernier changement gagne** (A09-1, A06-11). `enqueueTuples` prend un verrou PostgreSQL par
  droit avant l'attribution du numéro, gardé jusqu'à la validation : pour un même droit, l'ordre des numéros est celui des
  validations. Le worker ignore dans un message les droits repris par un message plus récent. Une reprise tardive ne
  redonne donc jamais un droit retiré. Un message par transaction ; un seul worker applique les droits à la fois.
- **Panne ou refus** (A09-2, A09-13). OpenFGA injoignable, lent, mal configuré (clé, modèle) ou en erreur 5xx/429 : reprise sans
  limite, au plus toutes les cinq minutes, la passe s'arrête au premier message. Message refusé pour son contenu : dix essais,
  puis `failed`. Un `failed` prévient l'équipe (catégorie « Alertes techniques », un seul message pour tous, rappel chaque jour,
  sans nom ni droit), se rejoue ou s'acquitte avec `scripts/outbox.ts` (journal d'audit). L'acquittement est refusé si
  l'accès à retirer est toujours ouvert.
- **`/health/ready`** donne deux états d'information, **sans effet sur `status` ni sur le code HTTP** : `outbox_echecs`
  (`ok` / `a_traiter`) et `worker` (`ok` / `ko`). D'anciens échecs ne rendent jamais l'API indisponible.
- **Santé du worker** (A09-4). Toutes les 15 secondes, le worker évalue sa progression et ne réécrit `/tmp/worker-sante` que si tout
  avance : passe d'outbox depuis moins de 3 minutes, tâche « battement » exécutée depuis moins de 5 minutes, aucune file
  pleine sans prise (5 minutes ; studio visuel 15), aucune tâche au-delà de sa durée maximale (60, 20 ou 10 minutes). Une tâche longue
  mais dans sa limite reste saine. Fichier et clé Redis (3 minutes) ; aucune adresse ouverte. Bloqué depuis 15 minutes avec
  base et Redis joignables : le worker s'arrête et Docker le relance.
- **Redis arrêté ou bloqué** (A09-3, A06-4, A15-4). Les mises en file passent par une connexion à échec rapide (2 s au plus, puis
  refus immédiat pendant 5 s). Reprise de chaque effet : e-mail → journal rapproché de la file toutes les 15 minutes ; code à usage
  unique → 503 tout de suite, car il n'est jamais conservé ; contrôle du délai → balayage existant ; revalidation
  du site → étiquettes gardées en mémoire, redemandées toutes les 30 s (perdues si l'API redémarre : le cache expire alors
  normalement). Les trois suites d'une demande sont indépendantes. La revalidation d'un « À la une » payé part après la validation.
- **E-mails : une seule file avec priorité** (A09-6). Codes et reçus d'abord, puis business, engagement, marketing. Une seconde file a
  été écartée : chaque file a son propre débit, deux files dépasseraient la limite de Resend. Aucun e-mail n'est retiré ni
  reporté par ce choix.
- **E-mails : pas de doublon, pas de perte silencieuse** (A09-8, A09-9, A09-11). Clé d'idempotence Resend = ligne du journal ; une erreur
  du journal après l'envoi ne fait plus renvoyer. Une ligne absente de la file est remise si son contenu est conservé et date de
  moins de 23 heures (Resend oublie la clé après 24 heures), sinon marquée « échec ». `sendMail` accepte `cle` : un lot repris n'envoie pas deux fois.
- **Tâches récurrentes** (A09-7, A09-10, A09-12, A03-3). Planifications contrôlées toutes les deux minutes et remises si Redis a perdu
  ses données ; un élément en erreur n'arrête pas un balayage ; un nom de tâche inconnu est un échec visible ; les
  catégories de l'admin sont chargées avant la première tâche, puis toutes les 30 s ; arrêt forcé à 25 s.
- **Résumé quotidien** (A06-14) : journée du Maroc, changement d'heure compris.
- **Tests** : la préparation n'efface qu'une base locale dont le nom contient « test » entre séparateurs (A14-7) ;
  `tests/worker-fumee.test.ts` lance le vrai worker (A14-2).
- **« À la une » : débit seulement si l'annonce peut être mise en avant** (C-2). En ligne ou en vérification, et non échue, contrôlé
  sous verrou au rappel de la banque. Sinon rien n'est débité et la commande est close.
- **E-mails écrits avec l'action qu'ils annoncent.** `inscrireMail` finalise l'e-mail et l'inscrit au journal dans la transaction ;
  `envoyerInscrits` le met en file après. La reprise générale suffit : la reprise propre aux sessions annulées est supprimée.
- **Trois modèles d'e-mail** (C-3) : `academy_registration_cancelled` (annulée par un autre, ou remboursée), `academy_session_changed`
  (tous les inscrits ; choix « garder ma place ou être remboursé » si payé par carte et date changée ; lien de connexion aux
  confirmés seulement), `refund_review` (équipe).
- **Remboursements à examiner** : catégorie d'équipe `payment_refund`, mêmes destinataires que le résumé quotidien par défaut.
  Aussi pour une « À la une » payée dont l'annonce est ensuite refusée. Jamais de remboursement automatique.
- **Alertes techniques** : sans destinataire réglé, elles vont aux super administrateurs, même si le résumé quotidien est coupé.
- **Rappels de formation** : session marquée après tous ses inscrits ; clé d'unicité par rappel, session, date et inscrit.
- **Commandes** : l'équipe est prévenue (centre de notifications) si le client annule une commande à la livraison déjà confirmée ;
  une commande remise en stock ne passe plus « livrée ». **E-learning** retiré pendant le paiement : aucun débit.
- **Une requête à la fois dans une transaction** : `Promise.all` y est interdit à partir de pg 9 (`tests/requetes-paralleles.test.ts`).
- **Tâche trop longue** : signalée au journal ; le worker n'est relancé que si tous les emplacements de la file sont bloqués.
- **Coupure de PostgreSQL pendant une transaction** : la requête échoue, la connexion est remplacée, le processus continue.
- **Newsletter** : texte figé dès le début de l'envoi ; modification et abandon refusés (409 `NEWSLETTER_SENDING`). L'admin reçoit
  `sending` et n'a de date d'envoi qu'à la fin.
- **Droits refusés par OpenFGA** : les retraits du message sont appliqués seuls, un octroi invalide ne garde pas un accès ouvert.
  100 droits au plus par message.
- **« À la une » payée** : une alerte par passage en ligne interrompu par l'équipe (refus, retrait, corbeille) ; rien si l'annonceur retire lui-même son annonce.
- **File des e-mails (loi 09-08)** : adresse, texte et code effacés dès l'envoi ou l'échec définitif, tâche gardée un jour au plus.
  Compte supprimé : ses e-mails en attente quittent la file au passage suivant (15 minutes au plus).
- **Code périmé** : jamais envoyé. **Adresse changée par l'équipe** : le suivi en attente part à la nouvelle adresse, les codes et
  les relances sont annulés, la newsletter suit son inscription. Une ligne n'est rattachée à un compte que si son modèle ne vise que
  des comptes, ou si un lien en base le prouve ; tout autre modèle reste à son adresse (visiteur). Renvoi depuis l'admin et
  suppression du compte couvrent les anciennes adresses, retrouvées dans le journal d'audit.
- **Invitation non partie à temps** : signalée à l'équipe, renvoyable avec un code neuf (`POST /api/admin/staff/:id/invite` pour un
  membre de l'équipe).
- **Panne pendant la vérification de session** : 503 `SERVICE_UNAVAILABLE`, cookies gardés. 401 seulement pour un jeton absent, faux,
  expiré ou révoqué.
- **Migration 0059** : cinq colonnes de suivi sur `outbox`, valeurs `system_alert` et `payment_refund` des catégories de
  l'équipe, valeur `refund` des motifs de crédits (C-4). Additive.

## 23/12/2026 — Paiements, fournitures, crédits, Academy, équipement : corrections du lot B2

- **Ordre des verrous, partout : paiement → session → objet payé (commande, inscription) → variantes (par identifiant) →
  code promo.** C'est l'ordre du rappel de la banque. Un code qui annule ou remplace un paiement appelle
  `cancelPendingPayments` **avant** de verrouiller l'objet, puis une seconde fois avec `skipLocked` une fois l'objet verrouillé.
- **Commande carte (A02-1, A02-2, A02-3)** : un seul paiement ouvert à la fois ; `canCapture` exige une commande en attente,
  non payée, au stock encore réservé (un refus de carte laisse réessayer). Sinon la réponse à la banque est `FAILURE` : la
  pré-autorisation n'est pas capturée. L'échec d'un ancien paiement ne touche pas la commande si un autre est en cours.
  Doublon historique : rembourser le paiement en trop laisse la commande « payée ».
- **Refus de carte sans suite (A02-4)** : la tâche `payments-expire` libère aussi les commandes sans paiement ouvert dont le
  délai du dernier paiement est dépassé (`PayableHandler.sweep`) : commande annulée, stock et code promo rendus. Une erreur sur
  un paiement est journalisée et n'arrête pas les suivants.
- **Commande (A02-5, A02-15, A02-16)** : panier verrouillé puis relu (un double envoi donne une seule commande) ; variantes
  réservées et rendues dans l'ordre des identifiants ; code à usage unique et SKU déjà pris : 409 lisible, plus de 500.
- **Remboursement à examiner (A02-9, partie sans décision de A02-6)** : une commande remboursée ne peut plus être confirmée ni
  expédiée (`ORDER_REFUNDED`), elle s'annule et rend son stock. Quand un achat payé par carte est annulé, chaque paiement
  encaissé est signalé au centre de notifications de l'équipe (`notifyRefundDue`), dans la même transaction. Catégorie
  « file de modération » et pas d'e-mail, faute de catégorie « paiements » (énumération en base, migration à prévoir).
- **Annulation et remboursement d'une commande (A02-6, décidé le 23/12/2026)** : le client annule en ligne tant que la commande
  n'est pas expédiée, même payée (CGV, article 8) ; stock rendu et remboursement à examiner signalé dans la même transaction.
  Après expédition ou livraison, un remboursement ne change ni le statut ni le stock. L'équipe remet les articles en stock
  après retour et contrôle : `POST /api/admin/supply/orders/:code/restock` (`can_manage_orders`), une seule fois
  (`stock_released`), journalisé (`supply.order_restocked`), sans rendre le code promo. Pratique de Shopify.
- **Pack de crédits remboursé (A02-8)** : les crédits non utilisés sont repris (CGV, article 8) dans la limite du solde,
  jamais en dessous de zéro, une seule fois. Les crédits déjà dépensés ne bloquent pas le remboursement (il est déjà fait à
  la banque) : ils sont renvoyés dans `refundDetails` et journalisés. Commande de pack : statut `refunded`.
  **Règle : les crédits offerts sont réputés consommés en premier.** Exemple : 5 offerts et 20 achetés, 3 dépensés → 20
  repris, il reste 2 offerts ; 8 dépensés → 17 repris, solde nul.
- **Crédits (A02-17, A06-10)** : attribution et retrait par l'équipe sous le même verrou qu'une dépense ; une seule demande de
  crédits ouverte, les envois simultanés étant départagés par un verrou Redis court. Chaque commande Redis est bornée à
  500 ms : un Redis en panne ou figé laisse passer la demande, le contrôle en base reste actif.
- **Academy, verrous (A15-8)** : nouveau paiement, changement de statut et annulation de session suivent l'ordre ci-dessus ; une
  inscription payée pendant l'annulation de la session reste « payée » et part en remboursement à examiner.
- **Academy, session annulée** : tout est écrit en une transaction (session, places, alerte de remboursement, notifications,
  e-mails au journal des envois). Un arrêt juste après ne perd rien : `payments-expire` remet en file les e-mails jamais
  partis au bout de 10 minutes, sans doublon (identifiant du journal = identifiant de la tâche). Une seule alerte
  d'annulation par paiement.
- **Academy, remboursement (A03-12)** : la place rendue va au premier de la liste d'attente, qui est prévenu ; le participant
  remboursé l'est aussi.
- **Academy, messages (A03-8)** : le participant est prévenu quand l'organisateur confirme ou annule, l'organisateur quand le
  participant annule, l'équipe quand l'inscription annulée était payée en ligne.
- **Academy, session modifiée (A03-9)** : date, lieu ou lien changés → notification aux inscrits, e-mail aux confirmés, rappels
  J-7 et J-1 relancés si la date change. Archivage refusé (`COURSE_HAS_ATTENDEES`) tant qu'une session à venir a des
  inscrits ; les rappels partent même si la formation n'est plus publiée (la session a toujours lieu).
- **Academy, session payée reportée (CGV, article 8)** : l'équipe reçoit une alerte par paiement ; l'inscrit apprend qu'il peut
  garder sa place ou demander le remboursement intégral en annulant son inscription. Texte à relire par Marouane. Une session
  avec des inscrits ne peut pas être déplacée dans le passé (`SESSION_IN_PAST`).
- **Academy, coordonnées (A03-4)** : une inscription annulée n'apparaît plus dans la liste ni le CSV de
  l'organisateur. **Décidé le 23/12/2026** : nom seul en liste d'attente ou en attente de paiement ; e-mail, téléphone et
  message une fois l'inscription confirmée ; plus rien après annulation (liste et CSV). La preuve de l'information donnée à
  l'inscrit (date et version du texte) demande deux colonnes : migration à prévoir.
- **Équipement, visibilité (A02-12)** : une seule condition « visible au public » pour la liste, les similaires, le comparateur
  et le devis.
- **Équipement, catalogue (A08-2)** : prix affiché calculé en SQL (`displayPriceSql`, mêmes règles que `displayPrice` : les
  modifier ensemble) ; filtres, tri, total et pages en base, sans plafond de 2 000 produits.
- **Rejeu d'un jeton : trois incidents au plus** (contrôle B5, E1). Par connexion et sur 24 heures, trois renouvellements au plus peuvent
  perdre leur réponse ; au quatrième, toute la connexion est révoquée (`auth.refresh_replay_limit` puis
  `auth.refresh_reuse_detected` au journal). Compté dans le journal d'audit, donc sans Redis. Plusieurs requêtes simultanées pour un
  même renouvellement ne font qu'un incident. **Tant que l'admin n'a pas `session-refresh.ts` (lot M1)**, il renouvelle souvent en
  double : une session d'admin ouverte en continu peut alors se fermer après environ une heure (avant S-1 : dès le
  premier double renouvellement).
- **Révocation pendant un renouvellement** (E9). Renouveler et révoquer verrouillent le compte, puis la session : la session créée au même
  instant est révoquée aussi (déconnexion, toutes les sessions, mot de passe changé).
- **Structure d'une annonce** (contrôle B5, E2). `organizationId` facultatif à la création (Immobilier, Cession, Emploi) : une structure que
  l'on administre, ou `null` pour publier en son nom. Sans choix : sa propre structure, sinon l'unique qu'on administre, sinon
  aucune. Le choix explicite est tracé (`listing.organization_chosen`).
- **Départ d'un membre, règle corrigée**. Seules les annonces vraiment publiées pour la structure passent à son responsable : choix
  explicite, ou, à défaut, ni cession ni personne possédant une autre structure. Les autres lui restent et sont détachées de la
  structure. Le responsable est un compte **actif** (propriétaire, sinon plus ancien administrateur, E8) ; sans responsable, l'annonce
  est détachée. `structures-reprise` liste chaque annonce, ancien et nouveau titulaire ; les cas douteux (`aDecider`) ne sont jamais modifiés.
- **Pendant un retrait** (E3), nommer un recruteur ou créer une annonce attend la fin du retrait, puis voit que la personne est partie.
- **Suppression d'un compte** (contrôle B5, E4). Les engagements sont annulés après la suppression validée, un par un ; un échec n'arrête rien et
  reste au journal (`account.commitment_failed`) pour être repris à la main. Un e-learning confirmé et accessible est gardé : service
  rendu, aucun remboursement signalé. Sans adresse d'accès, il est annulé et l'équipe voit le remboursement à examiner.
- **Codes bloqués pour la journée** (contrôle B5, E5). L'e-mail l'explique à la place du code (modèle `otp_blocked`) ; l'écran ne change pas.
- **Durée des réponses** (E6). Mot de passe oublié, code de connexion, renvoi et vérification d'un code répondent en 700 ms au moins, adresse
  connue ou non ; un code juste n'attend pas.
- **Notifications de l'équipe** (contrôle B5, E7). Les remboursements à examiner, encore rangés en modération, sont lus aussi par qui gère les
  commandes. Les destinataires des catégories qui citent des membres sont choisis par un super admin (403 sinon) ; le
  gestionnaire de notifications garde l'activation et les catégories techniques.

## 23/12/2026 — Demandes, projets, laboratoires et manques de l’admin (lot B5, étape 2)

- **Attribution automatique** (A06-2). Seulement un compte de l'équipe actif et commercial (droit direct ou rôle) ; sinon la règle suivante, sinon la
  demande reste à attribuer. Désactiver un compte libère ses demandes ouvertes (événement `account_disabled`), reprises par
  l'automatisation de répartition. Perdre seulement le droit commercial ne retire pas les demandes déjà attribuées.
- **Doublons de demandes** (A06-6). Même personne, rubrique, type, objet, ville et données, demande encore ouverte de moins de 24 h (réglage
  `leads.duplicateWindowHours`, 0 pour désactiver) : la nouvelle rejoint la première, avec un événement (`repeated_request`) et
  une notification au responsable ; même référence en réponse, pas de second accusé. Sans objet désigné, le message doit être
  le même. Un visiteur ne rejoint que ses propres envois sans compte (mêmes nom, e-mail et téléphone). Commandes et inscriptions : exclues.
- **Demande et dossier ensemble** (A06-9). `createLead` accepte `within` : le projet, ou la demande d'accès à un dossier de cession, est écrit dans la
  même transaction que la demande. Échec : ni demande, ni e-mail.
- **Étapes du CRM** (A10-1). Une étape système (409 `STAGE_REQUIRED`) ou qui contient des demandes ouvertes (409 `STAGE_IN_USE`) ne se désactive pas ; une
  demande est créée même si « Nouveau » a été masquée avant. « Transmis au partenaire » exige le consentement (A01-14,
  `NO_PARTNER_CONSENT`). `seenStage`, facultatif : 409 `STAGE_CHANGED` si la demande a bougé depuis l'affichage (A10-9).
- **Rappel en retard** (A06-16). L'alerte du centre de notifications est écrite avec le marquage « escaladée » ; l'e-mail part ensuite, trois essais.
- **Professionnel après transmission** (A06-8, à confirmer par Marouane). Fiche suspendue : plus aucun accès aux demandes. Fiche modifiée, donc en
  vérification : les affaires en cours restent ouvertes. Projet annulé : coordonnées et pièces retirées. Projet terminé : gardées
  seulement par un professionnel qui a envoyé un devis. Le maximum de transmissions est compté sous verrou. Une fiche dont la
  structure n'a aucun compte actif ne reçoit plus de demande.
- **Demande de projet sans compte** (A04-3). Le professionnel ne voit que les coordonnées saisies, même si l'adresse est celle d'un compte.
- **Projet annulé par le praticien** (A04-11). Les professionnels sollicités (sauf ceux qui ont décliné) et le commercial sont prévenus ; événement au CRM.
- **Photos d'une fiche professionnelle** (A04-5). Une photo ajoutée à une fiche publiée la renvoie en vérification ; la réponse porte `status`, et la
  liste de modération porte `photos`.
- **Bons de laboratoire** (A04-6, A04-4). Messages et pièces : praticien et laboratoire seulement, l'équipe lit le bon. Un laboratoire sans compte actif ne
  reçoit plus de bon (409 `LAB_UNAVAILABLE`).
- **Compte supprimé** (décision du 23/12/2026). Ses annonces de structure passent au responsable de la structure et restent en ligne, comme lors d'un
  retrait ; il quitte la liste des membres. S'il était seul, les fiches laboratoire et professionnelle de sa structure quittent les
  annuaires (A04-4). Ses cessions sont archivées et leurs dossiers fermés (`closeAllAccess`).
- **Champ vidé** (S-3, A01-16). Dans une modification d'annonce (Immobilier, Cession, revente, équipe comprise), `null` efface un champ facultatif, détails
  compris ; absent, il ne change pas. `lat` et `lng` à `null` ensemble effacent toute la position, sans confirmation.
- **Formation retirée par l'équipe** (S-5). Archivage et corbeille refusés tant que des inscrits attendent une session (`COURSE_HAS_ATTENDEES`), comme pour l'organisateur.
- **Textes du site** (S-4). Les clés ajoutées par le lot F1 sont modifiables dans l'admin (`content.registry.site-suite.ts`). Règles du site au 23/12/2026 :
  voir `docs/decisions-front.md` (session partagée, `null` pour effacer, liste indisponible, dossier de cession, panier gardé en cas de panne).
- **Manques signalés par l'admin** (lot M1). La modération lit les reventes d'équipement (`GET /api/admin/equip/products`, produits des praticiens seulement,
  A10-4). Campus : `null` efface lieu, fin, organisateur et lien ; dates contrôlées avant l'écriture ; début jamais effacé (A03-17).
  Fournitures : `expectedStock` facultatif, 409 `STOCK_CHANGED` avec `details.stock` (A02-7) ; recherche `q` par nom, marque ou référence (A02-10).
- **Retrait d'une pièce**. Projet : par le praticien. Devis : le PDF seulement, par le professionnel. Bon de laboratoire : par le côté qui l'a déposée. Toujours
  tant que le dossier est ouvert, et journalisé.

### Suites de la contre-expertise (R1 à R9) — 23/12/2026

- **Clôture d'un projet** (R1, R7). Devis, transmission, avancement et annulation prennent le même verrou : un devis ne rouvre jamais un projet clôturé, son PDF
  est effacé. Une annulation par l'équipe prévient les professionnels sollicités, comme celle du praticien.
- **Projet transmis sans consentement** (R4). Le professionnel reçoit la ville et le besoin structuré ; ni coordonnées, ni message libre, ni pièces. Le CRM garde une
  note (`project_forwarded`), pas « transmis au partenaire ». Le message libre suit donc les coordonnées et les pièces, y compris après une annulation.
- **Compte supprimé** (R2). Plus rien de personnel chez le professionnel. Nom, e-mail et téléphone saisis sans connexion sont effacés des demandes du compte et de
  celles envoyées avec son adresse vérifiée. Le CV est effacé dans la même transaction que le compte, son fichier après.
- **Cession publiée par un membre d'une structure** (R3, remplace la règle des cessions de B5, E2). Une cession n'est jamais rattachée d'office. Qui administre
  une structure sans en posséder doit dire au nom de qui il publie (`organizationId`, ou `null` en son nom) : sinon 400 `ORGANIZATION_CHOICE_REQUIRED`, avec
  `details.organizations`. Au départ, une cession rattachée sans choix est mise en attente : hors ligne, repreneurs et dossier fermés, plus aucun accès pour la
  personne ni pour la structure, avis neutre aux deux (ni titre, ni nature), alerte à l'équipe. Révéler une vente à un employeur est irréversible, une attente non.
- **Attribution par l'équipe** (R3). `POST /api/admin/content/listings/:id/attribution` `{ to: 'organization' | 'person' }`, journalisée (`listing.attributed`) ;
  l'annonce reste retirée, à son destinataire de la remettre en ligne. Avant la décision : 409 `LISTING_ON_HOLD` pour la corbeille (elle efface le dossier), le
  statut et la structure. L'état est gardé dans `listings.held_at` et `held_organization_id`. La route sert aussi aux cas `aDecider` de la reprise.
- **Consentement d'une demande renvoyée** (R5). Le dernier choix compte. Case décochée : l'accord précédent est retiré, sa date reste dans l'historique, le
  demandeur et le commercial sont prévenus. Case cochée : l'accord s'ajoute pour un compte connecté ; un visiteur ouvre une nouvelle demande. S'il alterne la
  case, deux demandes au plus : ensuite la dernière est rejointe sans enregistrer l'accord, que le commercial confirme (S4).
- **Accord donné après la transmission** (S3). Il n'ouvre rien seul : le commercial est prévenu, et sa nouvelle transmission au même professionnel lui ouvre
  coordonnées, message et pièces.
- **Compte à l'adresse non confirmée** (S7). Une demande de visiteur ne lui est rattachée qu'à la confirmation ; l'effacer ne touche pas aux coordonnées saisies.
- **Prix immobilier** (R6). `PRICE_UNIT_REQUIRED` si une modification, équipe comprise, laisse un prix sans unité.
- **Attribution** (R8, S2, S8), automatique ou à la main. Les comptes candidats sont verrouillés en partage, avant la demande : une désactivation simultanée attend, puis libère la demande.
- **Lien signé** (R9). Il reste valable 5 minutes après une suspension, une annulation ou un retrait d'accès : risque accepté, le lien est lié au compte qui l'a demandé.

### Contrat d'API et image contrôlée (lot B6) — 24/12/2026

- **Contrat d'API** (A06, point F). `api.contrat.json` (OpenAPI 3.1) est généré depuis les routes et les schémas Zod, sans dépendance ajoutée et sans
  réécrire de route. La CI refuse un contrat périmé, une rupture non déclarée (`api.ruptures.json`) et un appel du site ou de l'admin sans
  route. Réponses : schémas pour les parcours essentiels seulement, vérifiés sur les vraies réponses. → `contrat-api.md`
- **Version comparée au contrat** (A20, C2, C3 et N5). Sur `main`, la dernière image publiée parmi 500 exécutions, jamais un envoi refusé ; au-delà, échec. Une dérogation ne sert qu'une fois et,
  une fois fusionnée, ne bloque plus les autres PR.
- **Image de l'API** (A12-10). `/app/VERSION` contient le commit construit ; la CI construit, contrôle, puis seulement publie, comme pour le site et l'admin.
- **Parcours dans un navigateur** (A14-4, A14-5). Le job « parcours » lance l'API et le worker du commit avec le site et l'admin de `main`, sur une base vide
  remplie par l'API. Obligatoire seulement après trois passages verts de suite. → `e2e/README.md`
- **Parcours : ce qui compte comme réussi** (A20, N1 à N7). Liste des parcours et des étapes figée dans `e2e/parcours/attendus.mjs`. Une seule
  tolérance : l'accord nommé que le site ne propose pas encore, lu dans son code. Adresses locales seulement, et Chrome limité aux services du job. Une écriture refusée ou envoyée deux fois fait toujours échouer ;
  l'accord nommé et les invitations sont écrits d'avance et deviennent obligatoires dès que l'API et le site les ont (24/12/2026).
- **Parcours partagés** (A20, A1 et A3). Un seul workflow, `parcours.yml`, joué aussi par les PR du site et de l'admin avec l'API de `main` ; lecture seule, sans
  secret, sur une machine GitHub. Une fonction présente dans tous les `main` devient obligatoire : avertissement, puis échec après une échéance (24/12/2026).
- **Revalidation du site : ordres confirmés et regroupés** (24/12/2026, A20 B3 et B4). Next.js 16.5 pouvait garder une page demandée juste avant l'ordre avec
  l'ancien contenu, contenu retiré compris, jusqu'à une heure sans visite. Le worker confirme chaque ordre reçu 5 secondes puis une minute après, et
  réunit ceux d'une rafale en un appel par seconde au plus. Le premier ordre d'une écriture isolée n'attend pas.
- **`HOST`** : adresse d'écoute facultative de l'API ; vide, toutes les interfaces comme avant.
- **`seed:media`** : ses articles portent la marque « exemple », donc retirés par « Supprimer les exemples ».

## Comptes, demandes et textes : suites sans migration — 23/12/2026 (lot B5, étape 3)

- **Droit commercial retiré**. Une personne qui perd son dernier accès commercial (direct ou par un rôle) rend ses demandes ouvertes, comme à la
  désactivation ; motif `access_removed` dans l'historique. Les changements d'accès et de rôles de l'équipe se font un à la fois.
- **Contact d'annonce renvoyé**. Un second envoi rattaché à la première demande ne prévient plus l'annonceur et n'augmente plus le compteur de contacts.
- **Automatisations**. Chaque règle parcourt tous ses sujets par pages, jusqu'à 500 nouveaux envois par passage : les sujets déjà traités ne cachent plus les suivants.
- **Pages du CMS**. `base` (facultatif) contrôle aussi la restauration d'une version (corps) et l'abandon d'un brouillon (`?version=&draftUpdatedAt=`) :
  409 `PAGE_CHANGED`. Absent : comme avant.
- **Compte supprimé** (A11-4, A04-7, règle publiée dans la politique de confidentialité). Effacés avec le compte : pièces déposées dans ses propres dossiers
  (financement, projet, cession, bon de laboratoire terminé), CV, candidatures. Le recruteur est prévenu, sans nom. Coordonnées saisies sans connexion vidées.
  Gardés : pièces d'un bon en cours, jusqu'à la fin du bon ; pièces déposées dans le dossier d'un autre (PDF d'un devis, document d'une cession de sa
  structure). Ces exceptions sont à relire par un juriste.
- **Fichiers**. Effacés après la validation de la suppression. Leur liste est écrite dans la même transaction (`account.files_pending`) : un échec est repris chaque
  nuit avec la purge de la corbeille (`resumeErasures`), jusqu'à `account.files_erased`. Ce passage reprend aussi les comptes supprimés avant cette règle.
- **Export du compte**. Ajout des bons de laboratoire et messages, projets et devis, liste des documents, échanges avec l'équipe, commandes et devis Fournitures.
- **Avant la migration de durcissement** (A08-6, posée par la 0061). `scripts/controle-durcissement.ts` compte, en lecture seule, les lignes que chaque contrainte refuserait. Un code
  promo refusé par la base donne le message de la règle concernée, plus toujours celui du plafond d'utilisations.
- **Cession archivée** (A19, E7). `reopenable` est faux tant que la cession est retirée : l'API refusait déjà la réouverture (`LISTING_ARCHIVED`).
- **Textes du site** (lot F2). Ses clés sont modifiables dans l'admin. Règles du site ajoutées le 23/12/2026 : voir `docs/decisions-front.md` du site
  (carte hébergée, page déplacée, dossier de cession suspendu ou fermé, remboursement en cours, coordonnées des inscrits, version de l'image).

## Accords par partenaire, invitations et annonces en attente — 24/12/2026 (lot B5, migration 0060)

- **Accord par partenaire nommé** (A06-1). Tables `partners`, `lead_consents`, `consent_texts`. Le formulaire montre les partenaires de la rubrique et le texte
  (`GET /api/consents/partners`) ; une case par partenaire, décochée. Preuve : partenaire et nom montré, texte exact, date, origine, retrait. Chaque partenaire a son texte et
  son empreinte (`version`), qui couvre aussi le nom ; elle revient avec l'accord (`consentVersion`). Texte ou nom changé entre-temps : 409 `CONSENT_TEXT_CHANGED` (U2). Un accord général ancien (`partner_consent_at`) reste en historique et ne permet plus aucune transmission.
- **Transmission**. L'étape et l'activité « Transmis au partenaire » exigent un accord valable : `partnerId`, facultatif s'il n'y en a qu'un (`PARTNER_REQUIRED`
  sinon). Partenaire ajouté plus tard : l'équipe demande l'accord, une fois par jour et par partenaire.
- **Professionnel choisi après la demande** (Aménagement, Travaux). Transmis avec la ville et le besoin structuré ; coordonnées, message et pièces s'ouvrent quand le
  praticien accepte ce professionnel, et se referment à son retrait. Il voit donc les professionnels sollicités, sauf ceux qui ont décliné.
- **Retrait**. Depuis l'espace client, ou par le lien signé de l'accusé de réception pour un visiteur. Il arrête toute transmission ; ce qui a été transmis n'est pas repris,
  l'équipe est chargée de prévenir le partenaire. Le lien prouve l'accès à la boîte de la demande : il permet toujours de retirer, et de donner un accord pendant 30 jours.
- **Invitations dans une structure** (A07-7). 7 jours, usage unique, liées à l'adresse, jeton haché. Réponse, e-mail et écritures identiques, que l'adresse ait un compte ou
  non ; exception, une personne déjà membre (409). Limites : réglage `organizations.invitationLimits`. L'équipe Wisal invite aussi, sauf le premier propriétaire. Départ ou
  rétrogradation de l'auteur : ses invitations tombent. Invitation finie : effacée après 30 jours.
- **Annonce en attente** (R3, T1 à T15). État dans `listings.held_at` et `held_organization_id`. Hors modération, elle répond comme une annonce introuvable, partout, liens
  signés compris : une réponse différente désignerait la cession de la personne partie. Jamais purgée ni remise en ligne par la corbeille ; attribuée, elle en sort et reste
  retirée. Attribution refusée à un compte inactif. Une cession choisie pour une structure sans responsable actif attend aussi.
- **Journal d'audit** (T3). Aucun nom de fichier : il désigne souvent une personne.
- **Compte supprimé** (T12). Tout le dossier part, y compris les pièces ajoutées par l'équipe dans la demande, le projet ou la cession du client. Celles du laboratoire et le
  PDF d'un devis restent à leur auteur. [juriste]
- **Attribution d'une demande** (T9). Droit commercial lu après le verrou. À la main, la demande peut toujours être confiée à tout membre actif, qui ne voit qu'elle
  (décision du 17/12/2026) ; elle lui reste quand ses autres accès changent.
- **Partenaire déjà accepté** (U1). Dès le premier accord, même retiré, son nom et sa structure ne changent plus : 409 `PARTNER_ACCEPTED`, créer un autre partenaire et
  désactiver l'ancien. Seconde barrière : les coordonnées ne s'ouvrent que si la structure actuelle est celle gardée dans l'événement de l'accord. Un professionnel jamais
  accepté suit le nom de sa structure ; ensuite, le nom accepté reste affiché. Une structure qui change de
  nom ouvre un second partenaire : voir « Structure renommée » (lot B8, migration 0061).
- **Liens signés** (U3). Le journal des e-mails garde la demande concernée, jamais le jeton. Reprise ou renvoi : lien recalculé, seulement vers l'adresse actuelle de la
  demande. Invitation dans une structure et confirmation de la newsletter : contenu jamais gardé, donc non renvoyable depuis le journal. Ce ne sont pas des codes de
  10 minutes : elles partent même en retard, et ne suivent pas un changement d'adresse.
- **Invitations** (U5 à U7). Valables tant que leur auteur est actif et pourrait encore les envoyer, relu à l'ouverture et à l'acceptation. Annulées au transfert de
  propriété (administrateurs) et à la désactivation du compte. Renvoi impossible ce jour-là : l'ancien lien reste bon ; l'écran ne le dit pas, ce serait révéler d'autres
  invitations.
- **Compte supprimé** (U8). Les notifications de l'équipe sur ses demandes, et celle de la personne qui l'avait invité, perdent la ligne où figurait son nom.
- **Ancienne marque d'attente** (U9). `scripts/structures-reprise.ts` passe `details.decisionEnAttente` dans les colonnes de la migration 0060 (`enAttente` au rapport).

## Performance de l'API — 24/12/2026 (lot PERF, corrections sans migration)

Mesures avant correction : 50 000 annonces, 30 000 demandes, machine GitHub de 4 cœurs, 20 utilisateurs simultanés.

- **Recherche par pertinence** (Immobilier, Cession). Les index servaient déjà : le temps partait dans `word_similarity`, calculée pour chaque annonce trouvée, parfois deux fois, puis dans une seconde lecture pour
  le total. Une seule lecture donne maintenant la page et le total, et la proximité n'est calculée que si elle peut changer la page. Mêmes annonces, même ordre, même total : `tests/recherche-equivalence.test.ts` compare
  avec la requête simple d'avant, gardée dans `tests/recherche.reference.ts`. Toute modification du tri se fait dans les deux.
- **Suggestions**. Les annonces récentes sont regardées d'abord ; la recherche complète ne part que s'il en faut d'autres. Les villes sont lues dans l'index, puis comptées. Résultats identiques, même test.
- **Compilation à la volée (JIT) coupée** pour toutes les connexions de l'API, du worker et des scripts (`src/db/client.ts`), pas sur le serveur : rien à régler à la mise en ligne. Tri du CRM par délai de réponse : 769 ms
  avec, 186 ms sans ; aucune des 38 routes n'est nettement plus lente sans.
- **Demande sans compte** : le compte est cherché sur `lower(email)`, comme à la connexion, donc par l'index unique.

## Cadence des e-mails — 24/12/2026 (lot PERF)

- **5 e-mails par seconde** au lieu de 2, réglable de 1 à 10 par `EMAIL_RATE_PER_SECOND` (5 si absente ou vide) ; annule « Worker limité à 2 envois/s » plus haut. Resend accepte 10 requêtes par seconde et par équipe, toutes
  clés réunies ([documentation](https://resend.com/docs/api-reference/introduction), lue le 24/12/2026) ; en moyenne, la moitié reste libre pour la recette ou un autre outil de la même équipe.
- 5 000 e-mails partent en 17 minutes au lieu de 42. Les codes et reçus passent toujours avant. Un refus 429 est repris sans perte, comme avant.
- **Moyenne, pas plafond glissant** (précisé le 26/12/2026) : BullMQ compte par seconde fixe, ouverte par le premier envoi. À cheval sur deux secondes, jusqu'à deux fois le réglage moins un
  peuvent commencer en moins d'une seconde : 9 pour 5, sous la limite de Resend ; 19 pour 10. À partir de 6, un refus 429 est donc possible : l'e-mail repart 2 à 10 secondes plus tard.
- **Autant d'envois à la fois que par seconde** : avec 2 à la fois, la cadence n'était tenue que pour un envoi de moins de 0,4 s.

## Suites des accords, vérifications et conservation — 24/12/2026 (lot B5, seconde remise, sans migration)

- **Partenaire lié à une structure du site** (W1). Le client lit le nom de la structure qui recevra ses coordonnées ; si le nom choisi par l'équipe diffère, les deux
  (« Banque Atlas, structure Studio B »). Partenaire désactivé : ni proposé, ni accepté (W3). Noms normalisés : espaces, caractères invisibles ; alphabets mêlés refusés (W7).
- **E-mails** (W2, W4, W5). Pas de lien dans l'objet d'un modèle. Une invitation de structure n'est plus envoyée après 7 jours. Compte supprimé : ses e-mails en attente
  quittent la file tout de suite ; demandes d'accord et avis de changement partis à une ancienne adresse sont anonymisés aussi.
- **Formation** (A03-4). Avant l'inscription, le site montre à qui vont les coordonnées ; texte, nom de l'organisme et date sont gardés. Facultatif tant que l'ancien site est en service.
- **Cession**. Motif de vente (dont « santé ») retiré de toute réponse publique : donné avec le dossier, une fois le dossier ouvert (A20, C5). `prequalified_at` et `revoked_at` distinguent
  un accès fermé (`closedBy` : cédant ou équipe) d'un refus, même quand le journal est purgé. Adresse IP et navigateur du repreneur ne sortent plus de l'API.
- **Demande « céder mon cabinet »** : au nom de qui, vérifié par l'API. Le nom envoyé par le navigateur n'est jamais repris.
- **Identité vérifiée puis modifiée** (H1). Structure : nom, ville. Praticien : prénom, nom, numéro, ville d'exercice (celle du premier cabinet dont il est propriétaire). Changée par la
  personne : à vérifier de nouveau, badge et publication directe retirés, annonces en ligne gardées. Un laboratoire ne reçoit plus de nouveau bon jusqu'à la décision, comme avant sa
  première vérification. Correction par l'équipe : rien n'est relancé. L'identité d'avant est gardée dans l'avis à l'équipe, donc effaçable avec le compte, et non au journal d'audit.
- **Précisions sur l'identité vérifiée** (A21, X1 à X5). Casse, accents seuls et espaces en trop : même identité, la nouvelle écriture est gardée. La ville compte pour un praticien, un
  cabinet et un laboratoire ; pour une autre structure, le badge reste et l'équipe est avisée. Première ville connue (premier cabinet d'un praticien vérifié) : badge gardé, équipe
  avisée. Un champ venu d'une autre table (ville du cabinet, nom de la structure, nom du vendeur) change aussi la version de la fiche en attente. Noms de structure mêlant deux
  alphabets refusés partout, équipe comprise.
- **Équipe**. Liste des annonces filtrable « en attente d'attribution » (`held`), avec la structure concernée. Une invitation de structure se renvoie ou s'annule aussi depuis l'admin,
  avec les mêmes limites et la même réponse ; le renvoi accepte la clé d’envoi.
- **Suites** (Y1 à Y5). Verrous dans le même ordre partout : personnes, partenaires de la structure, structure, fiches ; un avis n'attend plus une personne verrouillée. La date de modification d'un compte ne change
  qu'avec un champ montré à l'équipe : ni mot de passe, ni double authentification, ni enregistrement identique. Un changement fait par un collègue change la version, sans rien
  relancer. Toute fiche professionnelle suit sa structure, suspendue comprise. Signes ajoutés sur les lettres retirés, lettres décoratives refusées, pour une structure et une
  personne. Différence d'accent seul : badge gardé, équipe avisée.
- **Version lue** (409). `updatedAt` facultatif : structure, praticien, laboratoire, fiche professionnelle, formation, produit d'équipement, publicité, « À la une ». `revision` : codes promo et
  ventes flash. Une connexion, un affichage ou un clic ne changent plus la date de modification.
- **Conservation à 3 ans** : purge écrite et DÉSACTIVÉE (`privacy.retention`). L'activer demande la référence d'un avis juridique et un essai à blanc de moins de 7 jours. [juriste] : point
  de départ, bons de laboratoire, preuve d'accord effacée avec la demande.
- **CRM**. L'étape « Transmise » est refusée en lot (400 `TRANSFER_ONE_BY_ONE`) : une transmission nomme son partenaire. Un membre à qui une demande est confiée lit les étapes et les
  motifs de perte ; les modifier reste réservé au droit commercial.
- **Champs vidés** : `null` vide un champ facultatif d'une offre d'emploi. Une modification sans aucun champ répond 400.
- **Annonce créée par l'équipe au nom d'une structure** : le compte choisi en est propriétaire ou administrateur au moment de l'écriture, comme
  s'il publiait lui-même. Une annonce déjà rattachée reste modifiable. Même contrôle, dans la transaction, pour une demande de cession.
- **Noms** : les lettres des vraies langues sont acceptées (vietnamien, turc, azéri, amazighe, langues d'Afrique de l'Ouest) ; ε et γ grecs
  dans un nom latin deviennent ɛ et ɣ. Dans une structure, un symbole grec isolé est accepté (« α-Dent »), sauf si le nom se lit alors comme
  celui d'une structure vérifiée. Restent refusés : lettres décoratives, alphabets mêlés. Un nom inchangé n'est jamais recontrôlé.
- **Nom donné par Google** : même règle que l'inscription ; absent ou refusé, la personne le saisit, sans compte bloqué.

## Durcissement de la base, compte des e-mails et clé d'envoi — 24/12/2026 (lot B8, migration 0061)

- **12 contraintes CHECK** (A08-6), posées directement : toutes les migrations en attente passent dans une seule transaction, donc `NOT VALID` puis `VALIDATE` garderait
  les mêmes verrous. La même règle sert au schéma, au contrôle et à la base (`src/db/durcissement.ts`). Une ligne fautive arrête la mise à jour **avant** la première
  instruction, avec sa table, sa règle et son identifiant ; rien n'est modifié, l'API en place continue. Mesuré sur 50 000 annonces, 200 000 e-mails et 20 000 comptes :
  2,3 s ; annonces bloquées 0,3 s, comptes en écriture et journal des e-mails 1,3 s. À lancer hors sauvegarde. Un verrou occupé plus de 5 s (`lock_timeout` dans la 0061) ou un
  interblocage annule tout ; `migrate` attend et recommence, cinq fois au plus, puis s'arrête en le disant (B8-7).
- **Compte de chaque e-mail** : `email_deliveries.user_id`. Chaque appel de `sendMail` ou `inscrireMail` fournit `userId`, ou `null` (visiteur, équipe, invité) ; un test
  le vérifie. L'ancienne déduction (modèle, journal d'audit) ne sert plus qu'aux lignes d'avant la 0061. Commande : compte seulement si elle part à son adresse. L'avis de
  changement d'adresse reste à l'ancienne adresse, et s'efface avec le compte.
- **Partenaires** : un seul partenaire **actif** par structure (index unique partiel).
- **Clé d'envoi** (J1, pratique de Stripe) : en-tête `Idempotency-Key`, 16 à 128 caractères `A-Z a-z 0-9 - _`, une par geste, gardée pour les nouveaux essais. Même
  compte, route, clé et contenu : la première réponse, avec `Idempotent-Replayed: true`. Autre contenu : 422 `IDEMPOTENCY_KEY_REUSED`. Premier envoi en cours : 409
  `IDEMPOTENCY_IN_PROGRESS`. Mal formée : 400 `IDEMPOTENCY_KEY_INVALID`. Absente : comme avant. Gardée 24 heures, purgée chaque heure, effacée avec le compte.
  - `GET /api/auth/csrf` rend `idempotency: true` : l'écran n'envoie l'en-tête que sur ce signe, une API plus ancienne le refuserait (CORS).
  - La clé et l'effet sont écrits dans **une seule transaction** (`src/shared/envoi-unique.ts`) ; la clé en cours est un verrou de PostgreSQL, rendu même si l'API
    s'arrête. Un refus (4xx, 5xx) ne garde pas la clé.
  - Après la validation, il ne reste que la mise en file. Arrêt à cet instant : un e-mail dont le contenu est au journal est repris. Un code ou un lien d'invitation n'est
    jamais gardé : tant qu'il n'est pas parti, la clé reste « à terminer » (`idempotency_keys.state`). Un second envoi reçoit 409, puis refait le geste avec un code neuf,
    sans attendre le délai entre deux codes ; il ne répond jamais « fait » à tort (B8-3). Une invitation perdue est aussi signalée à l'équipe après 15 minutes.
  - Aucun appel réseau dans la transaction : le droit se contrôle avant `envoiUnique`, la transaction relit l'accès et le statut en base (B8-1). Un oubli fait échouer les tests.
  - Ne sont jamais gardés : le contenu envoyé (seulement son empreinte), ni une réponse qui aurait un champ jeton, secret ou mot de passe (refusée).
  - Achats par carte (packs, « À la une » en ligne) : non couverts, leur réponse contient le formulaire signé de la banque ; un second envoi ne fait qu'une commande non payée.
  - Nouvelle route : `cleEnvoi` puis `envoiUnique` ; le service n'écrit qu'avec la base reçue, et remet à `apresValidation` ce qui sort de la base ou dont l'échec est toléré.

## Pannes de la base et d'OpenFGA, structure renommée — 24/12/2026 (lot B8, seconde partie)

- **Base coupée ou figée** (T4) : 503 `SERVICE_UNAVAILABLE` sur toute route, jamais 500 ni silence. L'API borne chaque connexion et chaque requête par
  `DATABASE_TIMEOUT_MS` (10 s par défaut) ; une connexion sans réponse est fermée, pas rendue au pool. Ni le worker ni les migrations ne sont bornés.
- **Déconnexion, base coupée** : cookies effacés et 503. Ce navigateur est déconnecté ; la session n'est pas fermée côté serveur, et expire à son terme (30 jours) ou par « déconnecter partout ».
- **OpenFGA arrêté** : une action protégée répond 503, plus 403 ni 404 (la personne croyait avoir perdu ses droits). L'accès reste refusé. Les pages publiques qui montrent
  seulement plus à l'équipe (produit, formation) sont servies comme à un visiteur (`peut`).
  Un client s'inscrit à une formation sans OpenFGA : « vous gérez cette formation » se lit en base (B8-6).
  `GET /api/auth/me` d'un membre de l'équipe répond aussi 503, jamais une liste de droits vide ; un client n'en dépend pas.
- **Ce 503 arrive vite** (26/12/2026). Avec les reprises par défaut du SDK, chaque contrôle de droits attendait environ 2 s OpenFGA arrêté, et 42 s
  OpenFGA figé (mesuré). Une lecture (`lireFga` : contrôle, liste d'objets, relecture avant acquittement) fait maintenant trois essais au plus, de 4 s
  chacun, et s'arrête à 6 s en tout, même si OpenFGA demande d'attendre plus (« Retry-After »). Une coupure de moins d'une demi-seconde, un 429 ou un 5xx isolé
  restent repris sans que personne le voie. Au-delà : 503, jamais un refus ni un accès. Une coupure de 1 à 2 s, que les anciennes reprises pouvaient couvrir, donne
  désormais un 503. Les écritures ne changent pas : un essai, repris par l'outbox.
- **`/health/ready`** : `checks.openfga`, `ok` ou `ko` (arrêté, figé, clé refusée, magasin absent), sans effet sur `status` ni sur le code HTTP.
- **Droits refusés par OpenFGA** (T2) : la demande est coupée en deux jusqu'à isoler le droit invalide. Cent droits dont un refusé : quinze appels au plus, au lieu de 101. Un arrêt
  demandé pendant un message rend la main tout de suite, sans compter d'échec.
- **Adresse corrigée alors qu'une invitation attend** (T3) : l'invitation repart à la nouvelle adresse avec un code neuf ; si c'est impossible, l'équipe est prévenue.
- **Structure renommée après un accord** : quand le nouveau nom est vérifié (décision de l'équipe, ou correction faite par elle), l'ancien partenaire est désactivé et un nouveau s'ouvre au
  nom actuel, dans les mêmes rubriques. Les accords donnés ne changent pas et valent toujours pour leur demande, car la structure est la même : coordonnées ouvertes, rien n'est
  redemandé, et le retrait les referme quel que soit le nom. Jamais accepté : renommé sur place. Nom commercial choisi par l'équipe : inchangé. Désactivé par l'équipe : le reste.
  Structure approuvée renommée par son responsable : à vérifier de nouveau (H1) ; jusqu'à la décision, le client lit les deux noms. Autre écriture du même nom (accents) : suivie tout de suite.
  Demande renvoyée sous le nouveau nom : l'ancien accord est daté, sans annonce ni fermeture (B8-4). Retrait d'un nom : il vaut pour la structure, sous tous ses noms.
  Retour à l'ancien nom : le premier partenaire est rouvert. Second partenaire actif pour une structure : 409 `ORGANIZATION_HAS_PARTNER`.

## Mesures de performance — 24/12/2026 (lot PERF)

- **Mesurer avant de corriger.** Un index ou une réécriture n'est proposé qu'avec une mesure avant et après, sur des volumes réalistes (50 000 annonces, 20 000 produits, 30 000 demandes, 20 000 comptes).
- **Où.** Workflow « Mesures », lancé à la main sur une machine GitHub, services aux limites de mémoire de la production. Jamais sur une PR, jamais exigé pour fusionner. Mode d'emploi : `e2e/mesures/README.md`.
- **Données.** Synthétiques et reproductibles, refusées hors d'une base locale dont le nom contient « mesures ». Aucune donnée réelle.
- **Objectifs** (`e2e/mesures/objectifs.mjs`) : proposés, à valider par le client. Un objectif sans mesure est dit « non mesuré ».

## Confidentialité avant préproduction — 26/12/2026 (lot confidentialité)

- **Prix de cession masqué** : le prix joint à une demande de financement (`askingPrice`, `askingPriceVisible`) n'est écrit que par le serveur. Envoyé par le navigateur sur
  `POST /api/leads`, il est ignoré : une demande recopiée avec un prix deviné rejoignait la vraie, donc rendait la même référence, seulement quand le prix était juste.
- **CV, adresse signée** : le droit est relu à chaque téléchargement. Candidature retirée, départ, rôle changé, CV remplacé : l'adresse déjà reçue est refusée tout de suite. Pour les CV,
  cela remplace le risque accepté le 24/12/2026 (R9, cinq minutes). Il reste accepté pour les autres pièces (dossier de cession, projet, financement, laboratoire).
- **Départ et rôle changé** : les droits tenus d'une structure (annonces, dossier de cession, candidatures) sont confirmés en base après OpenFGA. Le retrait compte tout de suite, même si
  la file qui prévient OpenFGA est en retard ou arrêtée.
- **Compte supprimé, e-mails partis chez d'autres** (recruteur, équipe) : le contenu gardé 30 jours pour un renvoi est effacé s'il porte son nom ou son adresse. Deux suppressions
  simultanées du même compte n'en font qu'une.
- **Médiathèque** : enregistrer une page, un brouillon ou une publicité retient les médias cités ; le ménage et la suppression recomptent sous verrou. Média choisi puis supprimé avant
  l'enregistrement : 409 `MEDIA_GONE`, rien n'est écrit.

## Paiement CMI : formulaire sans valeur détournable — 26/12/2026 (lot argent)
- La signature du CMI couvre les valeurs, pas les noms des champs. Le code pays « 504 » (`BillToCountry`), ou un nom ou une adresse réduits à un nombre, pouvaient être renommés « amount » par le client : 504 MAD payés pour une commande de 4 000 MAD. Le code pays n'est plus envoyé, et une coordonnée sans deux lettres qui se suivent est laissée de côté.
- À vérifier en mode test du CMI avant la mise en ligne : paiement accepté sans `BillToCountry`, rappel reçu et accepté.

## Accès et valeurs refusées par la base — 26/12/2026 (lot droits)

- **Une étape de connexion suit le mot de passe.** Code e-mail ou application demandés avec un mot de passe changé depuis : à recommencer. Une session ne s'ouvre que si le mot de passe et le compte sont encore ceux qui ont été vérifiés.
- **Adresse changée par l'équipe** : les codes déjà envoyés à l'ancienne et ses appareils de confiance ne servent plus.
- **Membres d'une structure** : toute lecture avant changement passe par `lockMembers` (verrou de la structure, puis liste).
- **Personne partie ou compte supprimé pendant un changement de rôle par l'équipe** : refusé (`INVITE_FIRST`, `USER_NOT_ACTIVE`). On ne redevient membre que par une invitation acceptée (A07-7).
- **Code, mot de passe ou compte Google vérifié pendant que l'équipe change l'adresse ou désactive le compte** : refusé, le compte est relu dans l'écriture qui suit.
- **Valeur que la base refuse** : 400 `INVALID_VALUE` ; lien vers une ligne absente : 409 `LINKED_ITEM_MISSING`. Jamais « Erreur interne ». Journalisé en avertissement.
- **Journaux** : une erreur de base garde la requête, le code et la contrainte, jamais les valeurs.
- **Route ajoutée** : essayée d'office par `tests/matrice-droits.test.ts` (rôles, CSRF) et `tests/acces-croise.test.ts` (données d'un autre compte).

## Pannes jouées pour de vrai — 26/12/2026 (lot « pannes », sans migration)

- **Fichiers reçus : 240 Mo au plus en même temps** pour toute l'API (`shared/middlewares/reception.ts`, `MEMOIRE_MO.envois`). Rien ne bornait les envois simultanés : quarante documents de 24 Mo montaient l'API à 1,7 Go pour 1 Go permis. Chaque envoi réserve la taille qu'il annonce ; budget plein, il attend 90 secondes au plus, puis 503 `SERVICE_BUSY`. Une route qui reçoit un fichier utilise `memoireBornee()`, jamais `multer.memoryStorage()` (vérifié par un test).
- **Mémoire rendue après les photos :** `MALLOC_ARENA_MAX=2` dans l'image (API et worker). Quarante photos de 12 Mpx laissaient l'API à 800 Mo ; 430 Mo ensuite, à vitesse égale.
- **Mémoire de l'API, contre-expertise :** API seule dans un vrai conteneur de 1 Go : tuée (code 137) quand des photos, des vidéos et des PDF arrivaient ensemble, malgré les deux points précédents. Deux causes. La mesure d'audience gardait la requête finie, avec ses fichiers, tant qu'une connexion ouverte pendant ce temps le restait (208 Mo gardés au repos) : elle l'oublie à la fin de la réponse. glibc gardait la mémoire des photos : `MALLOC_MMAP_THRESHOLD_` et `MALLOC_TRIM_THRESHOLD_` dans l'image. Même essai ensuite : 700 Mo au plus, 250 au repos, jamais tuée.
- **Arrêt de l'API (mise en ligne) :** dès SIGTERM, chaque réponse porte `Connection: close`. Traefik et le site gardent leurs connexions ouvertes : l'arrêt durait quinze secondes, puis coupait des écritures.
- **Stockage plein, en lecture seule ou absent :** 503 « envois momentanément suspendus » pour les photos comme pour les documents, au lieu d'une erreur interne.
- **Panne de la base ou de la messagerie : aucun essai d'e-mail consommé.** Cinq essais ne duraient que deux minutes et demie : une panne plus longue perdait tout ce qui attendait. L'e-mail est reporté (dix secondes, puis jusqu'à cinq minutes) pendant 23 heures, durée de la clé d'unicité de Resend. Un refus (4xx) reste compté ; un code périmé n'est jamais envoyé. Messagerie muette : abandon de l'appel après 20 secondes.
- **Demande enregistrée : son accusé et l'alerte de l'équipe le sont avec elle**, dans la même transaction. API arrêtée ou base coupée juste après la validation, ils étaient perdus ; l'accusé est maintenant repris depuis le journal des e-mails.
- **Redis arrêté :** une ligne de journal par minute et par connexion, au format structuré.
- **Rejouer :** `e2e/pannes/` (mode d'emploi dans `e2e/README.md`).

## Envois en double et volume — 26/12/2026 (réunion des lots, migration 0062)

- **Bon de laboratoire et alerte de recherche** : la clé d'envoi (`Idempotency-Key`) est lue. Réponse perdue puis nouvel essai : le même bon, jamais une seconde fabrication.
- **Signalement d'une annonce** : même personne, même annonce, même motif, encore à traiter : un seul à la modération. (Visiteur sans compte : voir le 27/12/2026.)
- **Statistiques du CRM** : regroupement sans recopie. Avant, 60 000 demandes sur la période figeaient l'API 4,7 s.
- **Relecture indépendante de la réunion.** Annonce reprise par la structure : la personne partie ne peut plus la supprimer. Formation et bon de laboratoire : le droit tenu d'une structure
  est relu en base, comme pour les annonces. Compte supprimé pendant un geste de l'équipe : refusé (`ERASED`), rien n'est rétabli. Inscription payée : la demande est liée dans sa propre
  transaction et chaque e-mail a sa clé, donc la reprise après un arrêt n'envoie que ce qui manque.
- **Ordre des verrous, partout** : personnes, partenaires, adhésions, structure, annonces et fiches, puis journal des e-mails (une suppression de compte à la fois).
- **Migration 0062** : trois index de lecture (annonces en ligne par ville, membres par structure, contenu de la file des droits), aucune donnée modifiée. Mesuré à 50 000 annonces : 20 → 2,5 ms pour l'immobilier ;
  export de 6 000 structures : 1 170 → 13 ms.

## Accueil par projet et listes plus denses — 26/12/2026 (demande de Marouane, migration 0063)

- **Accueil** : après le bandeau, « Quel est votre projet ? » (s'installer, reprendre ou céder, recruter, s'équiper), puis les dernières annonces, les 12 rubriques en grille dense et
  « Pourquoi passer par Wisal ? ». Les chiffres clés, déjà dits dans le bandeau, sont retirés. Un accueil modifié par l'équipe n'est pas touché.
- **Bloc « Cartes »** : icône = clé d'une rubrique avec un lien, carte au ton de la rubrique ; icône `verifie`, `confidentiel`, `coordonnees` ou `rappel` sans lien, engagement ; sinon, carte simple.
- **Engagements** : seulement ce que l'API et l'équipe tiennent déjà. Ni témoignage, ni partenaire, ni chiffre inventé.
- **Listes sur téléphone** : filtres et tri sur une ligne. Cession sans photo : plus de grand cadre vide.

## Avant la production : trois points de sécurité tranchés — 26/12/2026 (demande de Marouane, sans migration)

- **Pièces privées, toutes** : le droit est relu à chaque ouverture d'une adresse signée (`documents.access.ts`), avec la règle qui délivre le lien. Accès fermé, accord retiré, départ :
  refusé tout de suite. Fin du risque de cinq minutes (R9). Un type de dossier nouveau est refusé tant qu'il n'y est pas décrit.
- **Compte supprimé : ses photos publiques aussi.** Annonces, reventes, fiches de laboratoire et de professionnel d'une structure laissée sans personne : lignes et fichiers, toutes tailles, avec
  la reprise de nuit déjà en place. Gardées : ce qui passe à une structure qui a encore quelqu'un, et une annonce en attente de décision. La nuit reprend aussi les comptes déjà supprimés.
  Une annonce ou une revente restaurée de la corbeille ne revient pas en ligne si son auteur a supprimé son compte.
  Reste : une copie réduite peut vivre quelques heures dans le cache d'images du site, puis disparaît.
- **Compte supprimé : ses reventes de matériel quittent le site.** Elles restaient en ligne, sans vendeur pour répondre.
- **Fournisseur de cartes et plafonds Google** : `can_manage_settings` (super administrateur), car ils engagent une dépense. Toute l'équipe garde la lecture de l'usage.
- **Connexions inactives** : l'API les garde 95 s, plus longtemps que Traefik (90 s). Avec les 5 s de Node, un formulaire envoyé au mauvais instant recevait une erreur 502.
- **Charge** : workflow « Mesures », `montee` (50 à 400 utilisateurs) et `endurance` (une heure), API à 1 Go comme en production.

## Projet de cabinet : l'API — 27/12/2026 (migration 0065, déjà écrite)

- **Un dossier de liens, aucune copie.** `/api/cabinet-projects` relie demandes, annonces, produits, professionnels, commandes et simulations. États des étapes et prochaines actions
  calculés à chaque lecture. Détail : `docs/rubriques/projet-cabinet.md`.
- **Formulaires** : `cabinetProjectId` facultatif, vérifié dans la transaction de la demande. Projet d'un autre, archivé, ou visiteur sans compte : 404, rien n'est créé.
- **Partage avec sa structure** : lecture seule. Cession et financement sont retirés avant tout calcul, donc ni un état ni un compteur ne les trahit. Adhésions relues en base.
- **Céder son cabinet** se rattache au projet mais ne compte pas comme une recherche de local.
- **Visiteur** : une demande envoyée sans connexion avec l'adresse du compte est proposée (`sentAsGuest`), jamais rattachée seule.
- **Adresses** : `/espace/projets/<id>` est désormais la page d'un projet de cabinet. Une demande d'aménagement ou de travaux est à `/espace/projets/demandes/<id>`, aussi dans les
  notifications et les e-mails ; le site redirige les anciens liens.
- **Statistiques** : étape abandonnée = commencée, sans marque, dans un projet actif sans mouvement depuis 60 jours.

## Suivi des demandes : une seule vérité entre la demande et le CRM — 27/12/2026 (lot suivi, migration 0065)

- **Aménagement et travaux** : la demande du praticien et sa fiche CRM changent ensemble, dans la même transaction. Premier devis : étape « Devis / offre » si le CRM est en amont. Perdu = annulée, gagné =
  terminée, dans les deux sens. Rouverte à la main dans le CRM : la demande reprend où elle en était. Annulée par le praticien : perdue, sans relance, et l'équipe ne peut pas la rouvrir.
- **Relance automatique d'un motif** : elle rouvre la fiche CRM pour l'équipe, rien d'autre. La demande du praticien reste close, ses coordonnées fermées, et ni lui ni les professionnels ne sont prévenus. La fiche le
  dit : `clientRequestClosed: true` dans `GET /api/admin/crm/leads/:id`, et dans l'historique. L'équipe la rouvre par un geste : `POST /api/admin/crm/leads/:id/project-reopen`.
- **Demande rouverte par l'équipe** (ce geste, ou une carte sortie de « Perdu » ou « Gagné ») : le praticien et les professionnels sollicités sont prévenus. Les accords d'avant la clôture prennent fin, sauf celui du
  professionnel retenu ; le praticien accepte de nouveau les autres. Pas d'accord nouveau tant que la demande est close.
- **Deux clôtures en même temps** : la première compte, la seconde est refusée (`CLOSED`, `ALREADY_CLOSED`). Verrous toujours dans cet ordre : demande (`leads`), projet, transmissions.
- **Motif obligatoire** aussi pour annuler depuis l'écran Aménagement (`lostReason`, 400 `LOST_REASON_REQUIRED` sinon). Le praticien ne voit jamais ce motif ; il voit la note, si elle est écrite pour lui.
- **Choix d'un devis** : `POST /api/projects/mine/:id/choose`. Le choix peut changer jusqu'à la clôture ; il n'ouvre pas les coordonnées, l'accord reste à part.
- **Client sans compte** : l'équipe enregistre son choix (`POST /api/admin/crm/leads/:id/project-choice`, note obligatoire : comment il l'a dit), avec les mêmes effets, son auteur et une trace au journal d'audit.
  Refusé si le client a un compte actif (`CLIENT_HAS_ACCOUNT`). Ce n'est pas un accord : ses coordonnées restent fermées.
- **Responsable prévenu** de chaque devis, refus et choix. Sans responsable : centre de notifications, et e-mail aux destinataires réglés pour « Nouveaux leads » (« Rappels en retard » pour un rappel échu).
- **« Transmise »** n'est montré au praticien que si l'équipe a enregistré un envoi à un partenaire accepté, ou si un professionnel a reçu ses coordonnées avec son accord. Déplacer la carte ne suffit plus.
- **Rappels datés et priorité** d'une demande ouverte ; la tâche `leads-follow-up` (toutes les 5 minutes) annonce chaque rappel une fois. La clôture retire le rappel.
- **Fiche CRM** : les pièces et les PDF de devis demandent le droit CRM, comme sur l'écran Aménagement. Une personne à qui la demande est seulement confiée voit les montants, pas les fichiers.
- **Mesures** : définitions exactes dans `docs/rubriques/statistiques.md` (section 3 bis). Le délai d'alerte (« en retard ») s'arrête toujours avec l'étape ; les taux, eux, ne comptent qu'un contact enregistré.
- **Demandes d'avant cette version** : aucune reprise des données. Une demande déjà close d'un seul côté le reste jusqu'au prochain geste de l'équipe.

## Accords, limites et sessions — 27/12/2026 (lot sécurité, migration 0064)

- **Accord coché par un visiteur à l'adresse d'un compte existant** : jamais enregistré. Il est proposé au titulaire dans son espace, qui le confirme lui-même. L'équipe lit les coordonnées
  **saisies** (champ `contact` de la demande, `source: form`), jamais celles du compte. Un doublon se décide sur ce que le visiteur a envoyé, comme pour une adresse inconnue : la réponse ne révèle pas que le compte existe. Il ne retire jamais non plus un accord du titulaire.
- **Envois d'e-mail sans connexion** (inscription, code renvoyé, mot de passe oublié, lettre d'information) : 30 par heure et par adresse IP, toutes routes réunies. Une limite par e-mail ne
  freine pas qui en invente. Connexion par mot de passe : 100 par heure et par IP. Signalement sans compte : 10 par heure, un seul ouvert par annonce et par adresse (empreinte, jamais l'adresse).
- **Quota d'e-mails** : chaque envoi est compté avant de partir, donc plus de dépassement en simultané. Les e-mails ordinaires s'arrêtent à 90 % du plafond, les codes d'inscription à 95 % ; le
  reste est gardé pour les connexions, les mots de passe et les reçus. Un code d'inscription refusé ainsi est en échec au journal, pas reporté : il serait périmé.
- **Limite globale par quart d'heure** : 3 000 lectures et 600 écritures, comptées à part, par compte connecté, sinon par adresse IP. Hypothèse : une visite fait une trentaine de lectures ; 3 000 laissent
  donc passer une centaine de visites derrière une même adresse, là où une vingtaine suffisait à tout bloquer. C'est aussi 200 lectures par minute au plus pour un aspirateur ; les limites propres à la recherche,
  aux tags et aux cartes restent. Les 600 écritures ne changent pas. À revoir avec des mesures réelles.
- **Site et admin ouverts ensemble** : les deux renouvellent la session au même instant avec le même jeton. Avant, le second était compté comme un rejeu et le quatrième en 24 h déconnectait tout. Augmenter ce
  plafond, ou ignorer les rejeux d'une même adresse IP, aurait laissé un voleur du même réseau suivre la session. À la place, le premier essai avec un jeton tout juste remplacé ne reçoit **aucun jeton** : l'API attend une
  demi-seconde et répond 307. Le navigateur relit alors ses cookies : s'il a le jeton neuf, la session est déjà bonne et rien n'est rendu ni compté. Qui n'a que l'ancien (voleur, réponse perdue) le
  présente encore : compté, trois fois au plus, puis tout est révoqué, comme avant. Ni le site ni l'admin ne changent.
- **Paiement CMI** : `CMI_ENABLED`, coupé par défaut, exigé en plus des clés. Mode test ou passerelle de test refusés avec `NODE_ENV=production` ; `CMI_TEST_AUTORISE=true` ne sert qu'à la recette. Paiement fermé
  par erreur de réglage : dit au démarrage. Coupé, un rappel de la banque est refusé aussi (résultat « closed » sur le paiement) : ne pas couper avec des paiements en cours.
- **Repreneur et cédant** : le cédant ne lit le nom et le message qu'avec un accord daté, propre à cette demande, retirable. Sinon : « Repreneur (nom non communiqué) » et le type de compte. **Demandes antérieures :
  anonymes** tant que le repreneur n'a pas accepté, car on ne le lui a jamais demandé. Le journal des lectures du dossier suit la même règle et ne montre plus d'adresse IP au cédant.
- **Contact immobilier** : le texte par défaut ne dit plus que les coordonnées vont à l'annonceur ; elles vont à l'équipe seule.
- **Compte supprimé** : ses accords sont retirés par le même chemin qu'un retrait ; l'équipe est chargée de prévenir chaque partenaire déjà servi.
- **Formation** : sans la preuve que la personne a lu à qui vont ses coordonnées (ancien site), l'inscription reste valable mais l'organisme ne voit que le nom.
- **Compte suspendu** (recruteur, responsable de formation) : plus aucun e-mail qui nomme un candidat ou un inscrit. La candidature reste enregistrée.
- **Gestes rejoués** : signalement déjà traité, étape ou responsable inchangés : la première décision reste, rien n'est ajouté à l'historique.

- **CVthèque (décision de Marouane, 27/12/2026)** : **10 crédits offerts** à l'inscription, 1 crédit par CV. Au-delà, le recruteur achète un pack ou contacte l'équipe Wisal (carte coupée tant que CMI
  n'est pas confirmé : virement). Pas d'accord candidat par candidat : le candidat choisit lui-même « Visible dans la CVthèque », lit que ses coordonnées s'ouvrent au déblocage, et voit qui l'a
  débloqué. Exception assumée à « un accord par partenaire », validation juridique confirmée par Marouane. Le nombre se change dans Admin → Paramètres → Crédits ; un nombre déjà enregistré là reste prioritaire.

- **Projet de cabinet, assistant de progression (27/12/2026)** : l'étape suit le plus récent entre ce que dit la personne (en cours, bloqué, terminé, pas concerné) et ce que disent ses demandes : une réponse reçue
  n'est jamais cachée par une marque plus ancienne. La raison d'un blocage est lue par l'équipe Wisal seulement si une demande est liée au projet, et la personne le lit avant de l'écrire ; un membre de sa structure n'en voit rien.
  Budget en quatre natures jamais additionnées. Aucune durée ni délai annoncés.
- **Étape « Démarches et autorisations »** : présente pour les quatre types de projet (l'écarter d'office dirait qu'il n'y a aucune démarche). Son contenu **n'est pas publié** : il attend la validation d'un professionnel
  compétent au Maroc, puis se publie dans Admin → Paramètres → Projets de cabinet. D'ici là, l'écran le dit et renvoie aux organismes compétents.
- **Une seule entrée** : « Mon projet de cabinet » ouvre la page publique pour un visiteur ; connecté, la création, le projet en cours, ou la liste s'il y en a plusieurs. Un brouillon par type de projet et par compte.
- **CVthèque, règles tenues partout** : un candidat suspendu ou en cours de suppression est introuvable aussi par son adresse directe, et ne peut plus être débloqué. Débit, ouverture, journal et avis au
  candidat se font ensemble ou pas du tout. Compte supprimé : le titre de son profil quitte l'historique des crédits des recruteurs (le débit reste) ; la nuit reprend les comptes déjà supprimés.
- **Coefficient de prix des catégories d'équipement** : réservé à l'équipe. `GET /api/equip/meta` le donnait à tout visiteur, donc la marge.
- **Fiches d'annonce** (immobilier, cession, emploi) : `Cache-Control: private, no-store`, car l'annonceur y lit plus que le public.
- **Carte coupée** : `canPay` est faux aussi pour une commande ou une inscription déjà en attente.
- **Alertes de recherche et relances de candidatures** : une tâche lancée deux fois en même temps n'écrit qu'une fois.
- **Garde-fous** : `cession-prix-independance` (rien ne change quand le prix masqué change), `routes-publiques-sensibles` (toute route publique du contrat), `accords-tous-chemins` (tout ce qu'un tiers lit ou reçoit).
## Confiance : photo, illustration, exemple — 27/12/2026 (lot UX confiance, migration 0068)

- **Origine de chaque image** de catalogue (annonces, équipement, fournitures, professionnels, laboratoires, inspirations) : photo, photo d'un partenaire, capture, document, illustration. Le site ne montre et
  ne compte que les deux premières ; sinon « Photo à venir ». L'API la fixe à l'envoi, l'équipe la corrige (`PATCH /api/admin/images/<type>/<id>`, trace au journal). Les dessins des exemples sont repris en
  illustrations, et le chargement des exemples n'en crée plus. Publier demande une vraie photo.
- **Exemple** : le contenu, son compte ou sa structure. Une seule règle (`modules/confiance/confiance.ts`) : jamais « vérifié », « contrôlé » ni « sponsorisé », et hors du filtre « vérifiés ». L'admin montre la décision réelle.
- **« Sponsorisé »** : payé en ligne ou saisi comme payé par l'équipe (virement) ; une commande non payée ne le donne pas.
- **Un seul compte** : l'accueil, le total d'une liste et les annonces visibles suivent la même condition. Le total comprend l'encart « À la une » (`featuredTotal`) ; `featured=false` : une page sans encart reçoit tout.
  Cession, Emploi et les pages ville, type et métier perdaient ces annonces : exclues de la liste sans être montrées.
- **Une mise en avant avant les résultats**, les autres après. **Carte** : sans fournisseur, ou sans réponse en 12 s, pas de colonne ; quartier et ville en texte.
- **E-mails** : un exemple n'est pas annoncé comme une nouveauté (lettre mensuelle, réactivation) ; une alerte le dit « Exemple ».
## Navigation, tarifs et éditeur identifiable — 27/12/2026 (audit UX, migration 0070)

- **Un seul menu** : « Rubriques », rangé par besoin, avec les descriptions. Une rubrique de l'ancienne liste « Plus » qu'un menu modifié par l'équipe ne range nulle part reste dans ce panneau.
- **« Publier une annonce »** demande d'abord le type (`/publier`). `GET /api/account/usages` dit ce que le compte peut publier, avec les mêmes règles que les routes (`publication.ts`), et ce qu'il utilise :
  le menu de l'espace montre d'abord ces entrées, le reste sous « Autres services ». Ce n'est pas un contrôle d'accès.
- **Tarifs** (`/tarifs`) : `GET /api/site/pricing` lit les réglages ; aucun montant dans le site. API muette : la page le dit, sans montant. « Gratuit pour les praticiens » disparaît : ouvrir un CV
  coûte un crédit. On écrit « Compte et demandes gratuits ».
- **Qui sommes-nous** : page du CMS publiée par la migration, modifiable aussitôt. L'éditeur vient des réglages, comme dans les mentions légales. Lien avec l'éditeur, équipe, partenaires, chiffres et
  témoignages : vides (`optional` dans le registre), donc invisibles, jusqu'à ce que l'équipe les remplisse dans Libellés et listes. Rien n'est inventé.
- **Annonce absente** : l'API répond `LISTING_ENDED` (toujours 404) seulement pour une annonce immobilière ou d'emploi qui était en ligne et dont la durée est finie. Retirée, refusée, retenue, cession ou
  inconnue : même réponse, mot pour mot.
- **Bouton WhatsApp** : jamais dans un formulaire, un parcours ou l'espace, quel que soit le réglage ; ailleurs, il s'efface devant toute commande.
- **Personnalisations** : la migration ne touche ni un menu ni un accueil modifiés par l'équipe.
## Demandes : une seule suite, un seul délai, rien d'exigé trop tôt — 27/12/2026 (lot demandes, migration 0069)

- **Une seule suite** pour le client et pour l'équipe : reçue, prise en charge par Wisal, accord demandé, transmise avec accord, réponse reçue, clôturée ou annulée. Une seule table de mots, `statut.demande`
  (Libellés et listes > Statuts). `journey` dans `GET /api/leads/mine/:id`, `GET /api/projects/mine/:id` et `GET /api/admin/crm/leads/:id` : même calcul (`leads.parcours.ts`), donc même vérité des deux côtés.
- **Chaque étape faite est un évènement enregistré**, avec sa date et les noms. Déplacer une carte ne transmet rien. « Transmise » vient d'un envoi noté par l'équipe, ou de l'accord et de la présentation au même
  professionnel (au plus tard des deux). Retiré ensuite, un accord n'efface pas ce qui a déjà été transmis. `status` (cinq valeurs) reste pour les sites d'avant.
- **« Présenter » n'est pas « transmettre »** : un professionnel sollicité lit la ville et le besoin, sans coordonnées. Les textes et l'historique le disent ainsi ; « transmise » est réservé à l'accord nommé.
- **Un seul délai de rappel** : `leads.responseHours` (Paramètres → CRM). Les textes le citent par `{rappel}` et `{rappel_court}`, remplis par l'API, y compris dans les blocs des pages ; `callbackBy` donne la date
  limite d'une demande. Par défaut : 2 h, 7 j/7 de 9 h à 19 h, hors jours fériés, comme décidé le 21/12/2026 ; la mesure suivait encore lundi-vendredi 9 h-18 h. Un réglage déjà enregistré reste. Un texte
  réécrit par l'équipe reste aussi. API injoignable : le site ne promet aucun délai. Le délai d'alerte interne par rubrique (`leads.slaMinutes`) ne change pas.
- **Financement** : aucun montant par défaut. Le simulateur n'envoie que ce que la personne a réglé ; la demande dit ce qui est repris. Durées en années, les mois en complément ; les calculs restent en mois.
- **Aménagement et travaux** : surface et fauteuils demandés seulement quand le local est choisi. Règle unique dans l'API (`SIZE_RULES`), donnée au site par `GET /api/pros/meta`.
- **Deux personnes sur la même fiche** : l'attribution et le rappel acceptent ce qui était affiché (`seenAssigneeId`, `seenAt`) ; changé entre-temps : 409, rien n'est écrasé.

## Liens et ressources du projet

**Source de vérité :** le dossier `docs/` du dépôt [bicher20/wisal-backend](https://github.com/bicher20/wisal-backend), avec un fichier `AGENTS.md` dans chaque dépôt pour qu’une autre IA ou un autre développeur puisse reprendre le projet. Ce journal en est la version lisible ; en cas d’écart, le dépôt fait foi.

| Ressource | Lien |
| --- | --- |
| Offre et avenant (ancien ordre des phases) | [Wisal — Proposition d’extension](https://claude.ai/artifact/PnMLoJwUwjNYmK5Stbwx7L) |
| Cahier technique développeur (ancien ordre des phases) | [Wisal — Cahier technique](https://claude.ai/artifact/KUrVsk1BE5639ZH41HrC47) |
| Vidéo des 12 rubriques | [Animation Wisal](https://claude.ai/artifact/RMkDYj3DdJgHy1utdQq3E4) |
| Maquettes DSPACE (Stitch) | [Projet Stitch](https://stitch.withgoogle.com/projects/17147890858498180759) |
| Projet de référence | [allmedicaldental.ma](https://allmedicaldental.ma/) |
