# Projet de cabinet

Le dossier qui relie les démarches d'un praticien (27/12/2026). Module `src/modules/projets/`, routes `/api/cabinet-projects`, tables `cabinet_projects*` (migration 0065). À ne pas confondre avec `project_requests`, une demande d'aménagement ou de travaux, qui se rattache à un projet comme toute autre demande.

## Principe
Le projet ne garde que des **liens** : `leads.cabinet_project_id` pour les demandes, un identifiant pour les éléments (annonce, produit, professionnel, commande, offre d'emploi). Titre, prix et état sont relus à chaque affichage avec les règles du site public. Annonce retirée : l'élément reste, `available: false`, sans rien de son contenu.

| Fichier | Rôle |
|---|---|
| `projets.constants.ts` | étapes, types, étape d'une rubrique |
| `projets.steps.ts` | états et prochaines actions : fonctions pures, rien n'est stocké |
| `projets.load.ts` | lecture en un nombre fixe de requêtes, et ce qu'un membre voit |
| `projets.attach.ts` | verrou, rattachement, élément, fin de partage : utilisé par les autres modules |
| `projets.service.ts` | routes, export du compte, `projectForStaff(db, id)` pour le CRM |
| `projets.stats.ts` | section de l'écran Statistiques |

## Règles
- **Étape** : marque du praticien (`done`, `skipped`), sinon réponse à donner (`answered`), sinon demande ou commande en cours (`waiting`), sinon élément gardé ou demande close (`active`), sinon `todo`. Une demande de type `cession_cabinet` se rattache et s'affiche, mais ne fait pas avancer l'étape « local » : céder n'est pas chercher.
- **Démarche close** : menée à bien (ou commande livrée), l'action est `marquer_etape_reglee` ; annulée ou sans suite, `relancer_demande`. L'API ne marque jamais une étape elle-même.
- **`inProgress`** (étape et demande, facultatif) : proposition retenue ou chantier commencé ; l'étape reste `waiting`, sans réponse attendue.
- **Création** : clé d'envoi (`Idempotency-Key`) lue, un nouvel essai rend le même projet.
- **Projet plein** : un achat ou une demande passe toujours ; la commande n'y est alors pas gardée.
- **Formulaires** : `cabinetProjectId` facultatif. Vérifié et verrouillé dans la transaction de la demande : pas de compte, projet d'un autre ou archivé, 404 et rien n'est créé. Envoi répété : la demande rejointe est rattachée au projet du dernier envoi ; sans projet, elle garde le sien. La commande est gardée comme élément de l'étape équipement ; sa demande au CRM n'est pas rattachée, pour ne pas compter deux fois.
- **Ordre des verrous** : personne, adhésions, projet, puis demande.
- **Limites** : 10 projets non archivés, 200 éléments par projet.

## Partage avec une structure
Lecture seule, vide par défaut, relue en base à chaque appel : lecteur et propriétaire membres, compte du propriétaire actif. Un membre ne voit ni cession ni financement, retirés **avant** le calcul des états : ils ne changent ni un état, ni un compteur, ni une date. L'étape financement est rendue `todo` avec `hidden: true`. Demandes montrées : aménagement, travaux, équipement (référence et statut). Départ du propriétaire : le partage tombe et ne revient pas. Compte supprimé : projets effacés ; ils figurent dans l'export.

## Statistiques (`GET /api/admin/stats/funnels`, champ `projets`)
Chiffres de la base, exacts même si la mesure d'audience est coupée. Un projet supprimé n'est plus compté.
- **`crees`, `parType`** : projets créés pendant la période.
- **`etapesCommencees`** : projets où l'étape a commencé pendant la période. Début : la première demande rattachée, le premier élément encore gardé, ou la marque « réglé » (date du geste, ou de création du projet si elle y est posée ; une note ne change rien). Une demande antérieure au projet compte à la date du projet. Une étape compte une fois par projet.
- **`abandon`** : à ce jour, quelle que soit la période. `projets` : projets actifs sans mouvement depuis `jours` (60). Mouvement : modification du projet, ou d'une de ses demandes (équipe comprise). `etapes` : parmi eux, étapes commencées sans marque « réglé » ni « pas concerné ».

Évènements : `projet_cree`, `projet_etape`, `projet_demande_rattachee` (voir `statistiques.md`).

## Textes
Phrases du dictionnaire : `projet.action.<clé>`, `projet.historique.<clé>`, `projet.date.<clé>` (`content.registry.projets.ts`). Une clé nouvelle dans l'API s'y ajoute.
Page du projet sur le site : `/espace/projets/<id>` ; détail d’une demande d’aménagement ou de travaux : `/espace/projets/demandes/<id>` (`projets.steps.ts`).
