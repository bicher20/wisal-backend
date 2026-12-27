# Projet de cabinet

Le dossier qui relie les démarches d'un praticien (27/12/2026). Module `src/modules/projets/`, routes `/api/cabinet-projects`, tables `cabinet_projects*` (migrations 0065 et 0067). À ne pas confondre avec `project_requests`, une demande d'aménagement ou de travaux, qui se rattache à un projet comme toute autre demande.

## Principe
Le projet ne garde que des **liens** : `leads.cabinet_project_id` pour les demandes, un identifiant pour les éléments (annonce, produit, professionnel, commande, offre d'emploi). Titre, prix et état sont relus à chaque affichage avec les règles du site public. Annonce retirée : l'élément reste, `available: false`, sans rien de son contenu.

| Fichier | Rôle |
|---|---|
| `projets.constants.ts` | étapes, types, étape d'une rubrique |
| `projets.steps.ts` | états et prochaines actions : fonctions pures, rien n'est stocké |
| `projets.load.ts` | lecture en un nombre fixe de requêtes, et ce qu'un membre voit |
| `projets.attach.ts` | verrou, rattachement, élément, fin de partage : utilisé par les autres modules |
| `projets.service.ts` | routes, export du compte, `projectForStaff(db, id)` pour le CRM |
| `projets.budget.ts` | montants par étape, quatre natures séparées : fonction pure |
| `projets.stats.ts` | section de l'écran Statistiques |

## Règles
- **États** : cinq mots pour la personne (À faire, En cours, Bloqué, Terminé, Pas concerné). Calculés plus finement : `answered` (réponse à donner), `waiting` (demande ou commande en cours ; `inProgress` : rien à répondre), `active` (élément gardé, demande close, ou étape dite « en cours »), `blocked`, `done`, `skipped`, `todo`.
- **Priorité entre ce que dit la personne et ce que disent ses demandes** : le plus récent des deux. `blocked`, `done` et `skipped` tiennent tant que rien n'arrive ; une réponse ou une demande d'accord datée d'après la marque (`marked_at`) passe devant, et l'étape porte `outdated: true`. Un blocage tombe aussi quand une demande part ensuite. `in_progress` ne masque jamais un état calculé. Étape bloquée alors qu'une réponse était déjà là : `reply: true`. Redire la même marque la redate.
- **Raison d'un blocage** : motif proposé (`block_motive`) et texte de 200 signes, facultatifs. Effacés dès que l'étape n'est plus bloquée, jamais écrits dans l'historique. L'équipe Wisal les lit dans la fiche du CRM si une demande est liée au projet (`teamSees`, dit à la personne). Un membre de la structure ne voit ni « en cours » dit par la personne, ni « bloqué », ni l'étape des démarches (`hidden`).
- Une demande de type `cession_cabinet` se rattache et s'affiche, mais ne fait pas avancer l'étape « local » : céder n'est pas chercher.
- **Prochaine étape** (`nextActions`, trois au plus, la première est mise en avant) : 1. réponses à donner ; 2. pièces d'un dossier de financement envoyé sans aucune pièce ; 3. étapes bloquées, avec une action qui aide selon le motif ; 4. étapes à faire, dans l'ordre du type de projet ; 5. étapes que la personne dit mener elle-même. Jamais une étape terminée ou écartée. `reason` : clé de la phrase, choisie sur des faits ; `since` : date du fait ; `prepare` : pièces de `finance.documentsChecklist`, le seul module qui en demande. Aucune durée : aucune source ne la donne.
- **Tout attend** (`waiting`) : la plus ancienne démarche en cours et sa date, sans délai annoncé.
- **Étapes par type** : une définition, `USEFUL` et `ORDER`, servie par `GET /api/cabinet-projects/model` (public). Le site en garde une copie d'attente ; un essai de chaque côté fixe les mêmes valeurs.
- **Démarches et autorisations** (`formalities`) : utile aux quatre types, projets existants compris. Contenu : réglage `projects.formalities` (Admin → Paramètres → Projets de cabinet), **non publié par défaut**. Publier exige un relecteur et, par point, organisme, lien officiel, date de vérification et types concernés. Sans liste publiée, l'étape se suit quand même et l'écran dit que la liste est en cours de validation.
- **Budget** : déclaré (budget total, montant prévu par étape), estimation indicative (simulation, prix affiché), devis reçu, montant confirmé (devis retenu, commande). Aucun total ne mélange deux natures. Un prix de cession masqué n'entre pas dans le calcul : la réponse est la même quel que soit ce prix.
- **Depuis la dernière visite** (`sinceLastVisit`) : évènements réels dus à d'autres que la personne. La visite s'écrit par `POST /:id/visits`, jamais par une lecture ; moins de 30 minutes après la précédente, c'est la même.
- **Pièces d'une étape** (`requiredDocuments`) : demandées, nombre de fichiers envoyés, `toComplete` seulement si aucun ne l'est (un fichier ne dit pas à quelle pièce il répond).
- **Démarche close** : menée à bien (ou commande livrée), l'action est `marquer_etape_reglee` ; annulée ou sans suite, `relancer_demande`. L'API ne marque jamais une étape elle-même.
- **`inProgress`** (étape et demande, facultatif) : proposition retenue ou chantier commencé ; l'étape reste `waiting`, sans réponse attendue.
- **Création** : clé d'envoi (`Idempotency-Key`) lue, un nouvel essai rend le même projet.
- **Projet plein** : un achat ou une demande passe toujours ; la commande n'y est alors pas gardée.
- **Formulaires** : `cabinetProjectId` facultatif. Vérifié et verrouillé dans la transaction de la demande : pas de compte, projet d'un autre ou archivé, 404 et rien n'est créé. Envoi répété : la demande rejointe est rattachée au projet du dernier envoi ; sans projet, elle garde le sien. La commande est gardée comme élément de l'étape équipement ; sa demande au CRM n'est pas rattachée, pour ne pas compter deux fois.
- **Ordre des verrous** : personne, adhésions, projet, puis demande.
- **Limites** : 10 projets non archivés, 200 éléments par projet.

## Partage avec une structure
Lecture seule, vide par défaut, relue en base à chaque appel : lecteur et propriétaire membres, compte du propriétaire actif. Un membre ne voit ni cession ni financement, retirés **avant** le calcul des états : ils ne changent ni un état, ni un compteur, ni une date. Les étapes financement et démarches sont rendues `todo` avec `hidden: true`. Demandes montrées : aménagement, travaux, équipement (référence et statut). Départ du propriétaire : le partage tombe et ne revient pas. Compte supprimé : projets effacés ; ils figurent dans l'export.

## Statistiques (`GET /api/admin/stats/funnels`, champ `projets`)
Chiffres de la base, exacts même si la mesure d'audience est coupée. Un projet supprimé n'est plus compté.
- **`crees`, `parType`** : projets créés pendant la période.
- **`etapesCommencees`** : projets où l'étape a commencé pendant la période. Début : la première demande rattachée, le premier élément encore gardé, ou la marque « en cours », « bloqué » ou « terminé » (date du premier geste, ou de création du projet si elle y est posée ; une note ne change rien). Une demande antérieure au projet compte à la date du projet. Une étape compte une fois par projet.
- **`abandon`** : à ce jour, quelle que soit la période. `projets` : projets actifs sans mouvement depuis `jours` (60). Mouvement : modification du projet, ou d'une de ses demandes (équipe comprise). `etapes` : parmi eux, étapes commencées sans marque « terminé » ni « pas concerné ».

Évènements : `projet_cree`, `projet_etape`, `projet_demande_rattachee` (voir `statistiques.md`).

## Textes
Phrases du dictionnaire : `projet.action.<clé>`, `projet.historique.<clé>`, `projet.date.<clé>` (`content.registry.projets.ts`, `content.registry.ux-projet.ts`). Une clé nouvelle dans l'API s'y ajoute.
Page du projet sur le site : `/espace/projets/<id>` ; détail d’une demande d’aménagement ou de travaux : `/espace/projets/demandes/<id>` (`projets.steps.ts`).
