# Roadmap Wisal — après l'audit du 22/12/2026

Établie à partir de [`WISAL_PROJECT_AUDIT.md`](WISAL_PROJECT_AUDIT.md) et du registre [`OPEN_SOURCE_REGISTER.md`](OPEN_SOURCE_REGISTER.md). Priorité : **Wisal Discover** (douze rubriques publiques, conversion en leads, CRM interne). Wisal Practice n'est pas développé ; seul son questionnaire de recherche de marché est prévu (L11).

Règles : un lot = une PR par dépôt concerné, tout vert en local avant de pousser ; un lot ne démarre que si ses dépendances sont fusionnées ; toute décision qui engage le projet est datée dans `docs/00-decisions.md`.

## Lots et dépendances

| Lot | Titre | Dépôts | Modules | Contenu et critère de fin | Décision requise | Dépend de |
|---|---|---|---|---|---|---|
| L1 | Fusionner l'intégration du 21/12 | wisal-backend, wisal-front, wisal-admin, wisal-Deploy | tous (statistiques, juridique) | Relire puis fusionner `integration-2026-12-21` dans les trois applications ; le backend perd `deploy/` et gagne `env.schema.json` ; `versions.sh proposer` puis contrôle `verifier-env-api.py` complet (plus de mode dégradé). Fin : CI verte des trois dépôts, `wisal-Deploy` CI verte sur les nouvelles versions | Non (travail déjà validé par Marouane le 21/12, à confirmer) | — |
| L2 | Dépôts publics : mise en conformité | wisal-backend, wisal-front, wisal-admin, wisal-Deploy | — | Décision du 22/12/2026 : publics assumés. Mettre à jour `AGENTS.md` et les README (« privés »), activer la détection de secrets de GitHub, ajouter gitleaks et osv-scanner à la CI, retirer le runner auto-hébergé (`RUNNER=self-hosted`) ; le texte de `LICENSE` reste à la main d'ALL MEDICAL | **Oui**, pour la licence seulement | — |
| L3 | Intégrer les correctifs à faible risque du 22/12 | wisal-front, wisal-admin | — | Rebaser puis fusionner `fix/portabilite-tests-et-dependances` (site) et `fix/test-mfa-et-dependances` (admin) | Non | L1 |
| L4 | Tests de parcours des tunnels de leads | wisal-backend, wisal-front, wisal-admin | Immobilier, Cession, Financement, Équipement, Emploi, Academy, Aménagement, Travaux, Fournitures, Laboratoires | Exécuter les scripts `e2e/` du backend en CI (services PostGIS, Redis, OpenFGA, faux CMI) ; un test Playwright par formulaire de demande du site (12 tunnels) ; tests d'écran du CRM (pipeline, fiche, configuration) ; Testcontainers pour lancer les tests d'API sur un poste sans Compose. Fin : un tunnel cassé fait échouer la CI | Non | L1 |
| L5 | Galerie unifiée et plein écran | wisal-front | Immobilier, Cession, Équipement, Fournitures, Laboratoires, Aménagement, Travaux | Un composant `MediaGallery` (miniatures, compteur, plein écran, clavier, balayage, légendes, états vide/erreur) adossé à `yet-another-react-lightbox` ; remplace `immo/gallery.tsx`, `equip/gallery.tsx`, les grilles des profils pros et de Laboratoires ; Cession affiche toutes ses photos ; `priority` → `preload` sur l'image visible seulement. Fin : toutes les photos accessibles au clavier et au toucher, test Playwright de la galerie | Non (licence MIT vérifiée) | L4 |
| L6 | Réalisations et avant/après | wisal-backend, wisal-front, wisal-admin | Aménagement, Travaux | Paires d'images « avant/après » sur les réalisations des pros (modèle : vérifier d'abord `inspirations` et `pro_photos`), saisie et modération dans l'admin, comparateur accessible (`img-comparison-slider`) avec lecture sans interaction (les deux images côte à côte). Fin : réalisation publiée de bout en bout | Non | L5 |
| L7 | CRM : relances, tâches, pipeline | wisal-backend, wisal-admin | CRM interne (toutes rubriques) | Rendre `recontactAfterDays` effectif (tâche BullMQ planifiée à la perte) ; tâches datées par lead avec rappel au responsable ; total et tri serveur sur `/api/admin/crm/leads` ; pipeline paginé au-delà de 100 ; `/credits` et `/quartiers` ajoutés à `SECTION_PERMISSIONS`. Fin : un lead perdu avec relance réapparaît à J+N, testé | Non | L4 |
| L8 | Recherche PostgreSQL | wisal-backend, wisal-front | Immobilier, Cession, Équipement, Emploi, Fournitures, Laboratoires, Actualités | Migration `pg_trgm` + `unaccent` ; colonnes tsvector générées et indexées (GIN) ; tri par pertinence quand `q` est présent ; un endpoint de recherche transversal avec suggestions ; mesures avant/après (`EXPLAIN ANALYZE` sur 10 000 annonces fictives). Fin : « clinique dentere » trouve « cabinet dentaire » à Casablanca en < 50 ms | Non (extensions PostgreSQL standard) | L4 |
| L9 | Supervision avant la mise en ligne | wisal-Deploy | — | Sonde de disponibilité auto-hébergée (Gatus, configuration versionnée) sur le site, l'API (`/health/live`), l'admin, les médias ; alerte disque 80 % ; alerte par e-mail Resend ; procédure dans `docs/09-deploiement.md` § 14 | Non (licence Apache-2.0) | L1 |
| L10 | Mise en ligne et recette | wisal-Deploy | toutes | Guide « Mise en ligne en 10 étapes » ; `wisal-doctor` → WISAL PRÊT ; vérifications J0 ; restauration de sauvegarde testée ; CMI en mode test. Fin : recette § 17 du guide entièrement cochée | **Oui** (serveur, domaine, coûts, mise en production) | L2, L3, L9 |
| L11 | Questionnaire de recherche de marché Wisal Practice | wisal-backend, wisal-front, wisal-admin | — | Formulaire public court (logiciel actuel, taille du cabinet, difficultés, fonctions attendues, tâches chronophages, intérêt, pilote, budget) enregistré comme lead d'une rubrique interne (sur le modèle de `account`) ; export dans l'admin. Aucun CRM patient | Non | L7 |
| L12 | Campus : rôle propre | wisal-backend, wisal-front | Campus, Emploi, Academy | Définir ce que Campus apporte en plus d'Emploi (stages) et d'Academy ; filtres propres et événements avec inscription si validé | **Oui** (périmètre) | L8 |
| L13 | Academy : partie pédagogique | wisal-backend, wisal-front, wisal-admin | Academy | Décider entre (a) lien externe actuel, (b) intégration LTI d'un LMS existant (Moodle, GPL), (c) modules et progression dans Wisal. Enrichir dès maintenant les fiches (date, tarif, reste à charge, programme) | **Oui** (licence, coût, périmètre) | L10 |
| L14 | Pilote de stockage S3 | wisal-backend, wisal-Deploy | Actualités, Immobilier (médias) | Pilote S3 compatible et tests MinIO en CI, comme le prévoit la décision du 17/12 ; bascule au seuil défini | Non (décision existante) | L10 |
| L15 | Tableau de bord commercial | wisal-backend, wisal-admin | toutes | Période choisie, séries temporelles, conversion par rubrique et par commercial (l'API accepte déjà `from`/`to`), données d'audience Umami de L1 | Non | L7 |
| L16 | Simulateur de budget d'installation | wisal-backend, wisal-front | Financement, Équipement, Aménagement | Fourchette de budget par type de cabinet puis demande qualifiée ; **hypothèses de coût fournies et datées par Wisal**, jamais inventées | **Oui** (données de référence) | L4 |
| L17 | Actualités et contenus | wisal-front, wisal-admin | Actualités | Questionnaire d'orientation par profil (accueil), rapport annuel du marché, ressources segmentées (guides, vidéos) ; textes de `llms.ts` et de l'accueil de repli déplacés dans le CMS | Non | L4 |

Ordre conseillé : **L1 et L2 immédiatement** (en parallèle), puis L3, L4 et L9 ; ensuite L5, L7, L8 (en parallèle, dépôts et fichiers distincts) ; L10 dès que L2, L3 et L9 sont fermés ; le reste selon les décisions.

## Plan par module (douze rubriques)

| Module | État (audit § 4-5) | Prochaine action | Lots |
|---|---|---|---|
| Immobilier | opérationnel ; photos inaccessibles au-delà de 3 sur ordinateur | Galerie unifiée, recherche indexée | L5, L8 |
| Cession | opérationnel ; une seule photo | Galerie, deux parcours « créer / reprendre » (référence idealpractices.com) | L5, L8 |
| Financement | opérationnel, peu testé | Tests du tunnel, simulateur de budget si hypothèses fournies | L4, L16 |
| Équipement | opérationnel ; vignettes sans clavier | Galerie, kits par type de cabinet | L5, L8 |
| Emploi | opérationnel | Tests de parcours, recherche | L4, L8 |
| Academy | catalogue opérationnel, pas de LMS | Décision LMS, fiches enrichies | L13 |
| Aménagement | opérationnel ; pas d'avant/après | Réalisations avec avant/après | L5, L6 |
| Travaux | opérationnel ; pas d'avant/après | Réalisations avec chronologie avant/pendant/après | L5, L6 |
| Fournitures | opérationnel (commande, CMI test) | Galerie, recherche ; CMI réel à la mise en ligne | L5, L8, L10 |
| Campus | vitrine posée sur Emploi | Clarifier le rôle | L12 |
| Laboratoires | opérationnel ; données patient pseudonymisées | Galerie des installations ; déclaration CNDP | L5, L10 |
| Actualités | opérationnel, seule recherche plein texte | Index tsvector, contenus | L8, L17 |

## Suivi

| Date | Lot | État |
|---|---|---|
| 22/12/2026 | Audit, registre, roadmap | Branche `docs/audit-v4` (backend), PR #47 |
| 22/12/2026 | L3 (préparé) | Branches `fix/portabilite-tests-et-dependances` (site) et `fix/test-mfa-et-dependances` (admin, avec l'alignement des droits `/credits` et `/quartiers` tiré de L7), vertes en local, non poussées ; fusion sans conflit sur `integration-2026-12-21` |
| 22/12/2026 | Poussée et PR | Autorisées par Marouane : site #32 et #33, admin #28 et #29, backend #47 et #48, wisal-deploy #3 ; aucune fusion faite par l'IA |
| 22/12/2026 | L2 (en PR) | Décision : dépôts publics. CI « Sécurité » (gitleaks + osv-scanner) verte dans les 4 dépôts ; CI de wisal-deploy enfin verte (jeton de lecture devenu facultatif, filtre `systemd-analyze` corrigé) ; reste : texte de `LICENSE` (ALL MEDICAL) |
| 22/12/2026 | CI | Les CI de `main` du 20/12 n'avaient pas démarré (facturation GitHub Actions bloquée tant que les dépôts étaient privés) ; sur dépôts publics elles tournent gratuitement. Le job `deploiement` du backend échoue encore sur l'ancien dossier `deploy/` (même filtre `systemd-analyze`) : il disparaît avec L1 |
| 22/12/2026 | L1 (contrôlé) | `integration-2026-12-21` : lint, typecheck et build réussis dans les trois applications ; seuls échecs de tests = ceux que corrige L3 ; tests d'API à exécuter en CI |
