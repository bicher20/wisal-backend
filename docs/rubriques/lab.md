# Wisal Lab — laboratoires de prothèse (version simple, 17/12/2026)

## Décisions de Marouane (fait foi)
- **Version simple d'abord** : annuaire des laboratoires + bon de travail numérique + suivi des étapes. **Pas de devis en ligne ni de flux de retouches** (phase 2, voir plus bas).
- Types de travaux au lancement : prothèse fixe, prothèse amovible, orthodontie/gouttières, numérique (CFAO), complétés par benchmark.
- Laboratoires : **inscription libre + vérification** par l'équipe (badge « Vérifié »).
- Pièces jointes et visibilité du patient : tranchées par benchmark (ci-dessous) — **à valider**.

## Benchmark (sources)
- Glidewell (envoi de cas numérique) : fichiers **STL ou PLY** envoyés directement, photos jointes ; gamme : couronnes et bridges, facettes, provisoires, implantaire (piliers personnalisés), complètes et partielles, gouttières, contentions, orthèses de sommeil, protège-dents. https://glidewelldental.com/send-case/submit-digital-case
- ODL Ortho : seuls les **.STL** sont acceptés pour les empreintes numériques. https://help.odlortho.com/odlhelp/what-file-types-do-you-accept-for-your-digital-submissions
- 3Shape Communicate : plateforme d'échange cabinet ↔ laboratoire (empreintes + informations du cas), conformité HIPAA/RGPD et données stockées dans la région du propriétaire. https://www.3shape.com/services/communicate
- Logiciels de laboratoire (LabStar, gestion de cas type CareStack) : suivi du cas par étapes et échanges rattachés au cas. https://carestack.com/dental-software/features/lab-case-management
- Pratique marocaine : bon de travail papier joint aux empreintes physiques (d'où le **PDF imprimable**).

## Choix tranchés par benchmark (à valider)
1. **Pièces jointes** : STL et PLY (empreintes optiques), photos (JPEG, PNG, WebP), PDF. Pas de fichiers Office. **50 Mo par fichier**, 15 fichiers par bon. Une arcade STL pèse typiquement 5 à 40 Mo. Détection par le **contenu** (STL binaire : taille exacte 84 + 50 × n ; STL texte : `solid … facet normal … endsolid` ; PLY : en-tête `ply` + `format`), jamais par l'extension ; antivirus sur chaque fichier.
   - ⚠️ Déploiement : ClamAV analyse par défaut jusqu'à 25 Mo (`StreamMaxLength`). Pour les fichiers jusqu'à 50 Mo, monter un `clamd.conf` avec `StreamMaxLength 60M` dans le conteneur clamav (à faire à l'intégration ; sinon l'API renvoie 503 « analyse indisponible » pour les gros fichiers).
2. **Patient pseudonymisé** : le bon ne contient qu'une **référence interne du cabinet** (ex. « AB-0142 »), jamais le nom (loi 09-08 : minimisation des données de santé). L'API refuse une référence qui ressemble à un nom complet (deux mots alphabétiques ou plus). Les emails ne contiennent aucune référence patient. Les grandes plateformes US demandent le nom du patient (HIPAA) ; au Maroc, la pseudonymisation évite d'exposer des données de santé nominatives au laboratoire et à Wisal.
3. **Annuaire** : les fiches publiées apparaissent dès l'inscription, les laboratoires vérifiés en tête avec le badge ; **seuls les laboratoires vérifiés peuvent recevoir des bons de travail** ; téléphone et site affichés seulement après vérification ; laboratoires refusés masqués.
4. **Étapes** : envoyé → reçu → en fabrication → essayage (retour possible en fabrication) → expédié → livré ; annulé. Seul le laboratoire fait avancer le bon ; le praticien peut annuler tant que la fabrication n'a pas commencé ; une annulation par le laboratoire doit être motivée.
5. **Paiement** : hors plateforme dans cette version (affiché sur le site et sur le PDF).
6. **Teintiers** : VITA classical (16 teintes) et VITA 3D-Master (29 teintes). Numérotation des dents **FDI** (permanentes et temporaires).

## API (`/api/lab`)
| Méthode | Route | Accès |
|---|---|---|
| GET | `/meta` | public — types de travaux, matériaux, teintiers, étapes, dents, villes, règles de fichiers |
| GET | `/labs?city&workType&material&digital&verified&q&page` | public — annuaire |
| GET | `/labs/:slug` | public — fiche |
| GET | `/my-labs` | connecté — mes laboratoires |
| GET/PUT | `/my-labs/:orgId/profile` | gestionnaire du laboratoire |
| POST/DELETE | `/my-labs/:orgId/photos[/:photoId]` | gestionnaire du laboratoire |
| POST | `/orders` | praticien — `{ labOrganizationId, patientRef, workType, teeth[], material, shadeSystem, shade, dueDate, notes, details }` → `{ id, reference }` (30/h) |
| GET | `/orders?as=dentist\|lab&labOrganizationId&status&page` | connecté |
| GET | `/orders/:id` | praticien, laboratoire, équipe (lecture) — bon, étapes, fichiers, transitions permises |
| POST | `/orders/:id/status` `{ status, note? }` | laboratoire |
| POST | `/orders/:id/cancel` `{ reason }` | praticien (avant fabrication) |
| GET/POST | `/orders/:id/messages` | praticien et laboratoire (l'équipe lit seulement le bon) |
| POST | `/orders/:id/files` (multipart `file`) | praticien et laboratoire |
| DELETE | `/orders/:id/files/:docId` | côté qui a déposé la pièce (cabinet ou laboratoire), bon ouvert |
| GET | `/files/:docId/link` | praticien et laboratoire ; lien signé 5 min, lié à l'utilisateur ; téléchargement journalisé |
| GET | `/orders/:id/pdf` | bon de travail imprimable |

Droits : type OpenFGA `lab_order` (`dentist`, `lab` → `member from lab`, `staff from platform`) ; le praticien est contrôlé directement en base (accès immédiat), le reste via OpenFGA ; 404 pour tout bon non accessible.

## Phase 2 (non construite)
Devis en ligne du laboratoire et acceptation, flux de retouches/reprises, paiement CMI des travaux, évaluations après livraison, échange direct avec les logiciels de CFAO (3Shape, exocad), historique par patient (référence).
