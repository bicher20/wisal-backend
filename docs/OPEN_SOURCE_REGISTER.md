# Registre des solutions open source

Ce registre indique quelles parties de Wisal reposent (ou reposeront) sur des projets externes, avec la licence **vérifiée** et les raisons des choix. Il complète l'audit ([`WISAL_PROJECT_AUDIT.md`](WISAL_PROJECT_AUDIT.md) § 11).

**Méthode (22/12/2026)** — pour chaque candidat :
- **GitHub** : licence SPDX déclarée par l'API (`/repos/{owner}/{repo}`), dépôt archivé ou non, date du dernier push, dernière release ;
- **npm** (pour les bibliothèques) : dernière version et date, licence publiée, dépendances paires (compatibilité React 19), nombre de dépendances, taille, scripts d'installation ;
- **OSV.dev** : vulnérabilités connues sur la dernière version npm ;
- **fichier LICENSE lu** quand GitHub répond `NOASSERTION` (licence composite ou non reconnue) ;
- le nombre d'étoiles n'est jamais un critère de choix.

Catégories de licence : **1** permissive (MIT, BSD, Apache-2.0, ISC, PostgreSQL) · **2** obligations à analyser (GPL, LGPL, AGPL, MPL) · **3** absente ou inconnue (on n'en reprend pas le code) · **4** commerciale ou « source-available » (BUSL, FSL…).

Données brutes de l'évaluation : `outils/resultats/p*.json` dans l'espace de travail de l'audit ; script `outils/evaluer-candidats.mjs`. La colonne « Licence » de chaque tableau est contrôlée automatiquement contre GitHub (`outils/verifier-registre.mjs`).

## Composants retenus

Aucun composant n'est encore intégré : les lignes ci-dessous sont des **recommandations** à appliquer dans les lots de la roadmap ; « Version » et « Commit » seront figés au moment de l'intégration (version exacte du `package-lock.json`).

| Nom | Fonction dans Wisal | Licence | Version évaluée | Dépôt Wisal | Mode | Dépendances ajoutées | Obligations | Risques | Maintenance | Lot |
|---|---|---|---|---|---|---|---|---|---|---|
| yet-another-react-lightbox | Plein écran, zoom, clavier, balayage des galeries | MIT (cat. 1) | 3.33.2 (11/12/2026) | wisal-front | Paquet npm (option A) | 1 paquet, 0 dépendance transitive | Conserver la notice MIT (incluse dans le paquet) | Mainteneur principal unique | Renovate/`npm outdated` mensuel, changelog relu avant mise à jour majeure | L5 |
| img-comparison-slider | Comparateur avant/après accessible | MIT (cat. 1) | 8.0.7 (29/01/2026) | wisal-front | Paquet npm (Web Component) | 1 paquet, 0 dépendance | Notice MIT | Peu de releases en 2026 : surveiller | Idem | L6 |
| Gatus | Sonde de disponibilité et alertes, configuration en fichier versionnée | Apache-2.0 (cat. 1) | v5.38.0 (28/10/2026) | wisal-Deploy | Image Docker officielle épinglée par version | 1 service (~30 Mo de mémoire annoncés, à mesurer) | Notice Apache-2.0 si redistribuée (non redistribuée ici) | Service de plus à surveiller | Version épinglée dans le Compose, mise à jour avec Dokploy | L9 |
| gitleaks | Détection de secrets dans la CI | MIT (cat. 1) | v8.30.1 (21/03/2026) | les 4 dépôts | Binaire en CI | aucune dans les applications | — | Faux positifs sur les valeurs `FACTICE` : liste d'exceptions | Version épinglée dans le workflow | L2 |
| osv-scanner | Vulnérabilités des dépendances (lockfiles) en CI | Apache-2.0 (cat. 1) | v2.8.1 (22/12/2026) | les 4 dépôts | Binaire en CI | aucune | — | — | Version épinglée | L2 |
| @playwright/test | Tests de parcours des tunnels de leads | Apache-2.0 (cat. 1) | 1.66.1 (17/12/2026) | wisal-front, wisal-admin, wisal-backend (e2e) | Dépendance de développement | 1 dépendance (navigateurs téléchargés à part) | — | Navigateurs à mettre en cache en CI | Mise à jour mensuelle | L4 |
| testcontainers | Démarrer PostGIS, Redis et OpenFGA pour les tests d'API sans Compose | MIT (cat. 1) | 12.2.3 (14/12/2026) | wisal-backend | Dépendance de développement | 15 dépendances | — | Exige un démon Docker sur le poste | Mise à jour mensuelle | L4 |
| Extensions `pg_trgm` et `unaccent` | Recherche tolérante aux fautes et aux accents | PostgreSQL (cat. 1) | celles de PostGIS 16-3.5 | wisal-backend | Extensions natives (migration Drizzle) | aucune | — | Index GIN à surveiller en écriture | Avec PostgreSQL | L8 |
| stable-diffusion.cpp | Fournisseur d'images auto-hébergé du studio visuel (`VISUELS_FOURNISSEUR=sdcpp`), compatible CPU | MIT (cat. 1) | à figer au déploiement (image ou binaire épinglé) | aucun dépôt Wisal : serveur séparé | **Serveur séparé appelé en HTTP** (`POST /sdapi/v1/txt2img`), jamais embarqué ni modifié dans l'API | aucune dans les applications | Notice MIT si le binaire est redistribué (il ne l'est pas) | Lent sur CPU (plusieurs minutes par image) ; qualité à valider sur un lot de démonstration | Version épinglée, mise à jour manuelle après essai | L-MEDIA |
| FLUX.1-schnell (poids du modèle) | Modèle d'images chargé par stable-diffusion.cpp (4 étapes, guidage 1 : `SDCPP_PARAMETRES`) | Apache-2.0 (cat. 1) | à figer au déploiement (fichier quantifié choisi, empreinte consignée) | aucun dépôt Wisal : fichiers du serveur de génération | Poids téléchargés sur le serveur de génération, jamais dans les dépôts ni l'image de l'API | aucune | Notice Apache-2.0 ; licence à revérifier pour toute variante quantifiée ou dérivée tierce | Les autres modèles FLUX (dev, pro) n'ont pas la même licence : ne pas les substituer sans revue | Empreinte du fichier consignée au déploiement | L-MEDIA |

### Candidats écartés après examen sérieux

- **lightGallery** (GPL-3.0 ou licence commerciale) : la galerie la plus complète, mais la GPL appliquée au code du site est incompatible avec un code propriétaire distribué au navigateur ; la licence commerciale est payante.
- **TruffleHog** (AGPL-3.0) : excellent outil, mais gitleaks (MIT) suffit et évite toute question de licence.
- **Typesense** (GPL-3.0) et **ParadeDB** (AGPL-3.0) : moteurs de recherche puissants mais un service supplémentaire et des obligations de licence, sans besoin démontré à la volumétrie actuelle.
- **Meilisearch** : cœur MIT mais une partie « Enterprise Edition » sous BUSL-1.1 (fichier `LICENSE` lu) ; à réévaluer seulement si PostgreSQL ne suffit plus.
- **Sentry self-hosted** (FSL-1.1, cat. 4) : lourd (dizaines de conteneurs) et non open source au sens strict.
- **react-before-after-slider-component** et **lite-vimeo-embed** : aucune licence déclarée sur GitHub (cat. 3) malgré « MIT » sur npm, et plus maintenus depuis 2023-2024.

### P1 — Galerie photo plein écran et navigation

**Problème.** Sur ordinateur, l'annonce Immobilier n'affiche que 3 photos et la pastille « +N photos » n'est pas cliquable (`wisal-front/src/components/immo/gallery.tsx:27-36`) ; aucune galerie du site n'a de plein écran, de zoom ni de navigation clavier ; Cession n'affiche qu'une photo. **Contraintes** : Next 16 / React 19, rendu serveur des fiches, `next/image` conservé pour les vignettes, poids minimal, accessibilité clavier et lecteur d'écran, aucun coût. **Résultat attendu** : un composant unique réutilisé par sept rubriques.

| Candidat | Dépôt | Licence | Activité | Version npm et compatibilité | Sécurité | Verdict |
|---|---|---|---|---|---|---|
| yet-another-react-lightbox | https://github.com/igordanchenko/yet-another-react-lightbox | MIT | push 21/12/2026, release v3.33.2 (11/12/2026) | 3.33.2 ; dépendance paire React `^16.8 ∥ … ∥ ^19` ; 0 dépendance ; 253 Ko ; plugins Zoom, Thumbnails, Captions, Video ; rend dans un portail, rien côté serveur | 0 vulnérabilité OSV, aucun script d'installation | **Retenu** : seul candidat React natif, modulaire, à jour |
| PhotoSwipe | https://github.com/dimsemenov/PhotoSwipe | MIT | push 04/12/2025, dernière release v5.4.4 (24/05/2024) | 5.4.4 ; JS sans framework (intégration React à écrire) ; 1,2 Mo | 0 OSV | Alternative solide, moins active ; intégration React à maintenir |
| Embla Carousel | https://github.com/davidjerleke/embla-carousel | MIT | push 14/12/2026, release v8.6.0 (04/04/2025) | `embla-carousel-react` 8.6.0 ; React 19 ; 51 Ko | 0 OSV | Carrousel seulement (pas de lightbox) : utile si l'on veut un défilement à gestes dans la fiche, en complément |
| Swiper | https://github.com/nolimits4web/swiper | MIT | push 02/12/2026, release v14.5.0 (27/11/2026) | 14.5.0 ; 3,8 Mo | 0 OSV | Écarté : lourd pour le besoin, carrousel plus que lightbox |
| lightGallery | https://github.com/sachinchoolur/lightGallery | GPL-3.0 | push 04/11/2026, release 3.0.0 (09/10/2026) | npm : `GPL-3.0-only OR LicenseRef-Commercial` | 0 OSV | **Écarté** : licence (cat. 2 / 4) |

**Intégration prévue (L5)** : composant `MediaGallery` dans `wisal-front/src/components/media/` ; vignettes en `next/image` (serveur), lightbox chargée à la demande (`dynamic import`) au clic ; remplacement de `immo/gallery.tsx` et `equip/gallery.tsx`, des grilles de `designbuild/pro-profile.tsx` et de `app/lab/[slug]/page.tsx` ; Cession passe à la galerie. Tests : Playwright (ouverture, flèches, Échap, focus rendu), axe ; Lighthouse mobile avant/après. Retour arrière : revert du commit, aucune donnée touchée.

### P2 — Comparateur avant/après

**Problème.** Aménagement et Travaux reposent sur les réalisations ; aucun avant/après n'existe. **Contraintes** : contrôle accessible au clavier et au toucher, lecture possible sans interaction, léger. **Résultat attendu** : comparateur sur les fiches de réalisation, alimenté par des paires d'images modérées.

| Candidat | Dépôt | Licence | Activité | Version npm et compatibilité | Sécurité | Verdict |
|---|---|---|---|---|---|---|
| img-comparison-slider | https://github.com/sneas/img-comparison-slider | MIT | push 04/11/2026, release v8.0.7 (29/01/2026) | 8.0.7 ; Web Component (fonctionne dans React 19), 52 Ko, 0 dépendance, clavier pris en charge | 0 OSV | **Retenu** (le plus léger, indépendant du framework) |
| react-compare-slider | https://github.com/nerdyman/react-compare-slider | MIT | push 16/12/2026, release v4.0.0 (20/03/2026) | 4.0.0 ; React ≥ 16.8 ; 155 Ko ; 0 dépendance | 0 OSV | Alternative équivalente, plus lourde |
| react-before-after-slider-component | https://github.com/smeleshkin/react-before-after-slider-component | AUCUNE | dernier push 16/04/2023 | 1.1.8 (npm « MIT », mais aucune licence dans le dépôt) | 0 OSV | **Écarté** : licence absente (cat. 3), abandonné |

### P3 — Vidéo (façade et lecteur)

**Problème.** Le brief demande des vidéos sans lecteur tiers chargé d'avance. **Constat** : c'est déjà le cas, avec une façade maison YouTube sans cookie / Vimeo `dnt` (`wisal-front/src/components/content/video-facade.tsx:14-19`) et `preload="none"` pour les fichiers (`wisal-front/src/components/content/blocks.tsx:289`). **Décision** : ne rien ajouter ; seule amélioration, passer la vignette par `next/image`.

| Candidat | Dépôt | Licence | Activité | Version npm et compatibilité | Sécurité | Verdict |
|---|---|---|---|---|---|---|
| lite-youtube-embed | https://github.com/paulirish/lite-youtube-embed | NOASSERTION (fichier lu : Apache-2.0) | push 17/12/2026 | 0.4.0 ; Web Component, 24 Ko | 0 OSV | Référence de l'approche « façade » ; inutile, l'équivalent existe |
| react-lite-youtube-embed | https://github.com/ibrahimcesar/react-lite-youtube-embed | MIT | push 21/12/2026, release v3.7.0 | 3.7.0 ; React ≥ 18.2 | 0 OSV | Inutile (YouTube seul, Vimeo déjà géré) |
| lite-vimeo-embed | https://github.com/luwes/lite-vimeo-embed | AUCUNE | dernier push 12/02/2024 | npm 0.1.4 | 0 OSV | **Écarté** : licence absente (cat. 3) |
| Vidstack Player | https://github.com/vidstack/player | MIT | push 07/10/2026 | `@vidstack/react` 1.15.7 ; React 19 ; 3,3 Mo | 0 OSV | À garder en réserve si Wisal héberge des vidéos longues (HLS, chapitres, sous-titres) |

### P4 — Moteur de recherche

**Problème.** `ILIKE '%q%'` sans index ni pertinence ni tolérance aux accents (`wisal-backend/src/modules/listings/listings.service.ts:374-376`), plein texte non indexé dans Médias (`src/modules/media/media.service.ts:92`), pas de recherche transversale. **Contraintes** : un seul VPS, PostgreSQL 16 + PostGIS déjà là, filtres géographiques PostGIS à conserver, coût nul. **Résultat attendu** : recherche pertinente < 50 ms sur 10 000 annonces, suggestions, recherche multi-rubriques.

| Candidat | Dépôt | Licence | Activité | Compatibilité | Sécurité / coût | Verdict |
|---|---|---|---|---|---|---|
| Meilisearch | https://github.com/meilisearch/meilisearch | NOASSERTION (fichier lu : MIT AND OpenLDAP AND BUSL-1.1) | release v1.60.2 (17/12/2026) | Service séparé, index à synchroniser depuis PostgreSQL (outbox existante), filtres géo simples | Fonctions « EE » sous BUSL | Option de second temps si PostgreSQL ne suffit plus |
| Typesense | https://github.com/typesense/typesense | GPL-3.0 | release v30.2 (19/04/2026) | Service séparé, mémoire importante | GPL (service non distribué : usage SaaS possible, à confirmer) | Écarté pour l'instant (service de plus, sans besoin démontré) |
| ParadeDB (pg_search) | https://github.com/paradedb/paradedb | AGPL-3.0 | release v0.28.3 (20/12/2026) | Extension PostgreSQL BM25, exigerait une image PostgreSQL différente | AGPL | Écarté (licence, image à changer) |
| Orama | https://github.com/oramasearch/orama | NOASSERTION (fichier lu : Apache-2.0) | release v3.1.18 (19/12/2025) | Index en mémoire JS (navigateur ou Node) | 0 OSV | Écarté pour les annonces (volume, cohérence) ; envisageable pour une recherche locale dans l'aide ou la FAQ |

**Retenu : développement spécifique sur PostgreSQL (option F)** — extensions `pg_trgm` et `unaccent` (fournies avec PostgreSQL), colonne `tsvector` générée et indexée (GIN) par table recherchable, `ts_rank` + `similarity()` pour l'ordre, combinables avec les filtres PostGIS existants dans la même requête. Aucun service ni coût supplémentaire.

### P5 — Supervision et alertes

**Problème.** Le guide recommande une sonde externe et une alerte disque (`wisal-Deploy/docs/09-deploiement.md:735`) sans outillage. **Contraintes** : auto-hébergé, léger, configuration versionnée dans `wisal-Deploy`, alertes par e-mail.

| Candidat | Dépôt | Licence | Activité | Compatibilité | Sécurité / coût | Verdict |
|---|---|---|---|---|---|---|
| Gatus | https://github.com/TwiN/gatus | Apache-2.0 | release v5.38.0 (28/10/2026) | Binaire Go, configuration YAML versionnable, conditions sur code HTTP, temps de réponse, certificat TLS | Aucune base nécessaire | **Retenu** (configuration en fichier = cohérent avec la logique « tout dans wisal-Deploy ») |
| Uptime Kuma | https://github.com/louislam/uptime-kuma | MIT | release 2.5.13 (01/12/2026) | Configuration par interface web (non versionnable), SQLite | Interface à protéger | Alternative si l'équipe préfère cliquer plutôt qu'éditer un fichier |
| Healthchecks | https://github.com/healthchecks/healthchecks | BSD-3-Clause | release v5.1 (14/12/2026) | Surveille des tâches planifiées (« dead man's switch ») | Django + base | Complément possible pour la sauvegarde nocturne ; le service `sauvegarde` a déjà son propre contrôle (« unhealthy » après 26 h) |
| Sentry self-hosted | https://github.com/getsentry/self-hosted | NOASSERTION (fichier lu : FSL-1.1-Apache-2.0) | release 26.12.1 (18/12/2026) | Suivi d'erreurs complet, mais dizaines de conteneurs | Licence cat. 4, trop lourd pour le VPS | **Écarté** |

### P6 — Secrets et vulnérabilités des dépendances (dépôts publics)

**Problème.** Les quatre dépôts sont publics ; aucun contrôle automatique des secrets ni des vulnérabilités des dépendances en CI. Analyse manuelle du 22/12 : aucun secret réel dans l'historique.

| Candidat | Dépôt | Licence | Activité | Compatibilité | Sécurité / coût | Verdict |
|---|---|---|---|---|---|---|
| gitleaks | https://github.com/gitleaks/gitleaks | MIT | release v8.30.1 (21/03/2026) | Binaire unique, historique Git complet, règles personnalisables (exception `FACTICE`) | Hors ligne | **Retenu** |
| TruffleHog | https://github.com/trufflesecurity/trufflehog | AGPL-3.0 | release v3.100.2 (17/12/2026) | Vérifie si les secrets trouvés sont actifs (appels réseau) | AGPL | Écarté (gitleaks suffit) |
| osv-scanner | https://github.com/google/osv-scanner | Apache-2.0 | release v2.8.1 (22/12/2026) | Lit `package-lock.json`, base OSV | Gratuit | **Retenu** (complète `npm audit`, utilisable aussi sur `wisal-Deploy`) |

### P7 — Tests de parcours des tunnels de leads

**Problème.** Les ~45 scripts `wisal-backend/e2e/` ne tournent pas en CI ; le site n'a aucun test de composant ni de parcours ; les tests d'API exigent PostGIS, Redis et OpenFGA (échec `ECONNREFUSED` sur un poste sans Docker). **Résultat attendu** : un tunnel de demande cassé fait échouer la CI.

| Candidat | Dépôt | Licence | Activité | Compatibilité | Sécurité / coût | Verdict |
|---|---|---|---|---|---|---|
| Playwright | https://github.com/microsoft/playwright | Apache-2.0 | `@playwright/test` 1.66.1 (17/12/2026) | Déjà utilisé par les scripts e2e du backend ; Next 16 documente son usage | 0 OSV, 1 dépendance | **Retenu** |
| Testcontainers for Node.js | https://github.com/testcontainers/testcontainers-node | MIT | 12.2.3 (14/12/2026) | Lance PostGIS, Redis, OpenFGA depuis Vitest | 0 OSV, 15 dépendances, Docker requis | **Retenu** pour les postes de développement |
| Mock Service Worker | https://github.com/mswjs/msw | MIT | 3.0.13 (21/12/2026) | Simulation de l'API dans les tests de composants | 0 OSV | Optionnel : seulement si l'on ajoute des tests de composants au site |

### P8 — Partie pédagogique de l'Academy (LMS)

**Problème.** Le catalogue, les sessions et les inscriptions existent ; aucune leçon, progression ni certificat (`wisal-backend/src/modules/academy/academy.schema.ts:52` : lien externe). Le brief interdit de créer un second système d'inscription ou un second LMS sans décision.

| Candidat | Dépôt | Licence | Activité | Compatibilité | Sécurité / coût | Verdict |
|---|---|---|---|---|---|---|
| Moodle | https://github.com/moodle/moodle | GPL-3.0 | très actif | PHP + base propre, LTI 1.3 et web services pour inscrire depuis Wisal | Service séparé à exploiter | Candidat n° 1 **si** un LMS est décidé : intégration par LTI/web services, Wisal reste maître des inscriptions |
| Open edX | https://github.com/openedx/edx-platform | AGPL-3.0 | très actif | Plateforme lourde (Python, MySQL, MongoDB…) | AGPL, coût d'exploitation élevé | Écarté (disproportionné) |
| Frappe LMS | https://github.com/frappe/lms | AGPL-3.0 | actif | Framework Frappe + MariaDB | AGPL | Écarté (pile technique étrangère à Wisal) |

**Décision requise (lot L13)** : (a) garder le lien externe actuel, (b) intégrer un Moodle auto-hébergé par LTI, ou (c) ajouter modules et progression dans Wisal. Aucune option n'est appliquée sans accord.
