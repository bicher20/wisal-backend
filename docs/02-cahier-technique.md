# Wisal — Cahier technique développeur (extension par phases)

Dec 15, 2026 @Marouane

## Contexte et principes

Ce cahier décrit les 7 lots de l'avenant Wisal (A à G) à développer sur la base de la V1 (BC-MADAR-2026-001). Les lots sont livrés en 4 phases : 1 (Career + Academy), 2a (Immo, Transfer, Finance, Equip), 2b (Design, Build, Supply), 3 (Campus, Lab, Media).

**Déjà livré ou en cours dans la V1, à réutiliser tel quel :** comptes et rôles, contexte cabinet, formulaires progressifs avec OTP et consentement, CRM (leads, pipeline, tâches, relances), routage configurable, crédits (portefeuille et journal des mouvements), parrainage, recherches sauvegardées et alertes, régie publicitaire, CMS, analytics, FR/AR en RTL. Côté rubriques : recrutement et CVthèque, catalogue et devis, financement par formulaire, immobilier, techniciens.

**Quatre règles de conception :**

1. **Une rubrique = une configuration, pas un nouveau module.** Une rubrique se déclare dans le back-office : nom, slug, phase, statut, catégories, formulaire, règles de routage. Elle n'appelle du code spécifique que si un écran l'exige (comparateur, annonce anonyme).
2. **Toute demande crée un lead.** Chaque formulaire passe par le même service `LeadService.create()`, qui conserve la source, la campagne, la page d'arrivée et le contexte cabinet.
3. **Le contexte cabinet est saisi une seule fois.** Les formulaires sont préremplis depuis le profil et l'historique, et ne demandent que ce qui manque (profilage progressif).
4. **Ouvrir une rubrique = activer un drapeau.** Une rubrique hors phase s'affiche « Bientôt disponible » avec un formulaire de liste d'attente ; l'activer ne demande aucun déploiement.

La pile technique reste celle choisie pour la V1. Ce cahier n'impose ni langage ni framework.

## Architecture

Les rubriques ne sont que des écrans et des configurations : toute la logique métier (profil, formulaires, leads, notifications) vit dans le socle de la V1.

*Diagram: Chaque rubrique se branche sur le même socle et produit des leads (architecture Wisal · rubriques par phase, socle commun, partenaires)*

Une nouvelle rubrique réutilise le profil cabinet, passe par les formulaires progressifs et envoie ses demandes au moteur de leads, qui les transmet aux partenaires après consentement.

## Modèle de données

L'avenant ajoute 11 entités et en modifie 6 de la V1. Les noms ci-dessous sont fonctionnels : à adapter aux conventions du code existant.

| Entité | Statut | Champs clés | Phase |
| --- | --- | --- | --- |
| Rubrique | Nouvelle | slug, nom\_fr, nom\_ar, groupe (étape de carrière), phase, statut (masquée, bientôt, ouverte), formulaire\_id, règles\_routage\_id, ordre | 1 |
| ListeAttente | Nouvelle | rubrique\_id, contact (email ou téléphone), cabinet\_id (optionnel), ville, consentement, créée\_le | 1 |
| Partenaire | Modifiée (généralisée) | type (fournisseur, banque, agence immo, organisme de formation, architecte, entreprise travaux, distributeur, école, labo, agence media), villes couvertes, catégories, abonnement (niveau, dates), quota de leads, contacts de routage | 1 |
| Lead | Modifiée | + rubrique\_id, sous\_type, partenaires\_destinataires\[\], valeur\_estimée, consentement\_partage (liste des partenaires, horodatage) | 1 |
| OffreEmploi | Modifiée | + type\_contrat (CDI, CDD, stage, collaboration, collaboration en vue de cession), + formation\_requise | 1 |
| Candidat | Modifiée | + statut (étudiant, diplômé, en reconversion), + badges\[\] (« formé via Wisal »), + disponibilité | 1 |
| Formation | Nouvelle | organisme\_id, titre, thème, public (assistante, praticien), ville ou en ligne, dates, durée, prix affiché, places, statut | 1 |
| PreInscription | Nouvelle (sous-type de Lead) | formation\_id, participant (soi ou membre de l'équipe), cabinet\_id, statut (envoyée, confirmée, terminée), badge\_attribué | 1 |
| AnnonceCession | Nouvelle | ville, quartier (masqué au public), surface, fauteuils, tranche de chiffre d'affaires, tranche de prix, motif, documents privés, statut de modération | 2a |
| AccordConfidentialite | Nouvelle | annonce\_id, utilisateur\_id, version du texte, accepté\_le, IP | 2a |
| OffreFinancement | Nouvelle | partenaire\_id, produit (crédit, leasing), objets éligibles, taux indicatif, durées min/max, montants min/max, apport minimum, frais de dossier, validité, mentions légales | 2a |
| SimulationFinancement | Nouvelle | cabinet\_id, objet (équipement, local, reprise, travaux), montant, durée, apport, offres\_affichées\[\], offres\_choisies\[\], lead\_ids\[\] | 2a |
| Equipement / Annonce immo | Modifiées | + bouton « Financer », qui ouvre une SimulationFinancement préremplie (objet, montant) | 2a |
| FichePrestataire | Nouvelle | partenaire\_id, rubrique\_id, description, réalisations (images), spécialités, badge vérifié, mise en avant (dates) | 2b |
| ListeBesoins | Nouvelle | cabinet\_id, lignes (produit\_id, quantité), fréquence, prochaine relance, dernier lead | 2b |
| Etablissement | Nouvelle | type (faculté publique, école privée, institut d'assistantes), ville, diplômes, conditions d'accès, contact de routage | 3 |

## Moteur de leads

Toutes les rubriques passent par le même moteur, celui de la V1, étendu sur trois points : plusieurs partenaires destinataires par lead, consentement de partage par partenaire, et suivi de la transmission.

**Cycle de vie d'un lead** (pipeline de la V1, inchangé) :

1. Nouveau : créé par un formulaire, avec source, campagne, page d'arrivée et contexte cabinet.
2. Contacté.
3. Qualifié.
4. Devis.
5. Négociation.
6. Gagné ou Perdu.

Un champ séparé, `statut_transmission`, suit l'envoi aux partenaires : à transmettre, transmis, ouvert par le partenaire, refusé, facturé. Il est séparé du pipeline pour que l'équipe Wisal puisse qualifier un lead avant de le transmettre, ou le transmettre directement selon la rubrique.

**Règles de routage** (configurables par rubrique dans le back-office ; les valeurs ci-dessous sont des valeurs par défaut proposées) :

| Règle | Comportement par défaut |
| --- | --- |
| Critères de correspondance | Ville ou région couverte, catégorie, type de demande, montant (financement), objet |
| Nombre de destinataires | 1 à 3 partenaires selon la rubrique (financement : ceux que le cabinet a choisis) |
| Priorité | Partenaires abonnés d'abord, puis rotation pour répartir équitablement |
| Quotas | Un partenaire au quota mensuel atteint est sauté |
| Consentement | Aucune donnée envoyée à un partenaire sans accord explicite du cabinet pour ce partenaire, horodaté |
| Qualification préalable | Option par rubrique : le lead attend la validation d'un commercial Wisal avant transmission (par défaut pour Transfer et Finance) |
| Dédoublonnage | Même cabinet, même rubrique, même objet sur une période configurable : rattaché au lead existant au lieu d'en créer un nouveau |
| Solution de repli | Aucun partenaire ne correspond : le lead va dans une file « à traiter » de l'équipe Wisal, avec une alerte |
| Simulation | Le back-office montre, pour une demande fictive, quels partenaires la recevraient (fonction prévue au BC) |

**Transmission au partenaire :** email récapitulatif (et WhatsApp si configuré), avec uniquement les champs nécessaires au partenaire (principe de confidentialité du BC). L'ouverture est tracée (lien unique) pour alimenter `statut_transmission`. Un espace partenaire en libre-service n'est pas prévu : voir les points ouverts.

## Spécifications par phase

### Phase 1 — Recruter et former (lots A et D)

**Lot A — Marque et navigation**

- Renommage MADAR / DSPACE en Wisal : design system (tokens couleurs, typo, logo), libellés FR et AR, emails transactionnels, métadonnées SEO.
- Navigation par étape de carrière, alimentée par l'entité Rubrique : Recruter et se former (Career, Academy, Campus), S'installer (Immo, Transfer, Finance, Equip), Aménager et approvisionner (Design, Build, Supply), Se développer (Lab, Media).
- Page « Bientôt disponible » générique pour toute rubrique au statut `bientôt` : présentation en 3 lignes, formulaire « Prévenez-moi » (contact + ville + consentement), qui crée une ListeAttente et un lead de source `waitlist`.
- Back-office : liste des rubriques, changement de statut (masquée, bientôt, ouverte), export CSV des listes d'attente par rubrique.

**Career (V1, ajustements)**

- Types de contrat ajoutés : stage, collaboration, collaboration en vue de cession (ce dernier type crée aussi une entrée visible dans Transfer en phase 2a).
- Profil candidat : statut (étudiant, diplômé, en reconversion), disponibilité, badges ; filtre « formée via Wisal » dans la CVthèque.
- Sur une offre qui exige une formation absente du profil : lien vers les formations Academy correspondantes.

**Lot D — Academy**

- Catalogue public : filtres thème, public, ville ou en ligne, dates, prix ; tri par date.
- Fiche formation : programme, organisme, dates, lieu, prix affiché, places restantes, bouton « Se pré-inscrire ».
- Pré-inscription : pour soi ou pour un membre de son équipe, préremplie depuis le profil ; crée une PreInscription et un lead routé vers l'organisme.
- Rappels par email (WhatsApp si consentement) : confirmation immédiate, puis rappel avant la date de début.
- Fin de formation : l'admin Wisal (ou l'organisme, via un lien sécurisé) marque la formation comme terminée ; le badge « formée via Wisal » s'ajoute au profil candidat.
- Back-office : saisie des formations et des organismes par l'équipe Wisal.

### Phase 2a — S'installer (lots C et F)

**Equip et Immo (V1, ajustements)** : bouton « Financer » sur chaque produit et chaque annonce, qui ouvre le simulateur prérempli (objet et montant).

**Lot F — Comparateur de financement**

- Saisie : objet (équipement, local, reprise ; travaux en 2b), montant, durée, apport.
- Calcul, pour chaque OffreFinancement éligible (objet, montant et durée dans ses bornes), de la mensualité indicative selon la formule d'annuité constante, avec M la mensualité, P le montant financé (montant moins apport), r le taux mensuel et n le nombre de mois :

```latex
M = P \cdot \frac{r}{1 - (1 + r)^{-n}}
```

- Affichage de 2 à 4 offres triées par mensualité, avec frais de dossier, coût total indicatif et la mention « simulation indicative et non contractuelle ».
- Le cabinet coche les offres qui l'intéressent, donne son accord explicite pour chaque partenaire, et un lead est créé par partenaire choisi.
- Back-office : saisie et validité des offres ; une offre expirée n'est plus affichée.

**Lot C — Transfer**

- Dépôt d'une annonce de cession par un praticien (formulaire progressif, documents privés), modérée par Wisal avant publication.
- Liste publique anonyme : ville, surface, fauteuils, tranches de chiffre d'affaires et de prix ; jamais le nom ni l'adresse.
- « Demander le dossier » : connexion avec code OTP, acceptation en ligne de l'accord de confidentialité (AccordConfidentialite), puis lead qualifié par Wisal avant mise en relation.
- Accès aux documents par lien signé et temporaire, uniquement après validation par Wisal.

### Phase 2b — Aménager et approvisionner (lots B et G)

**Lot B — Brique « annuaire + demande »** (développée une fois, configurée par rubrique)

- Fiches prestataires : logo, ville, spécialités, réalisations (galerie), badge « vérifié », mise en avant pour les abonnés.
- Recherche par ville et catégorie ; formulaire de demande dont les questions sont configurées par rubrique ; envoi à 1 à 3 prestataires selon le routage.
- Phase 2b : instances Design (architectes d'intérieur) et Build (entreprises de travaux). Le simulateur de financement accepte l'objet « travaux ».

**Lot G — Supply**

- Consommables ajoutés au catalogue (catégorie dédiée).
- « Ajouter à ma liste », liste enregistrée (ListeBesoins) avec quantités, demande de devis envoyée à plusieurs distributeurs.
- Relance mensuelle automatique (email, WhatsApp si consentement) : « Renouveler ma demande » en un clic, qui crée un nouveau lead.
- Pas de panier ni de paiement en ligne.

### Phase 3 — Se développer (lots B et E)

- **Lab et Media :** nouvelles instances de la brique « annuaire + demande » (laboratoires de prothèse, agences de communication). Lab ne traite aucune donnée patient : uniquement une demande de collaboration.
- **Lot E — Campus :** fiches des établissements (public, privé, instituts d'assistantes), guide d'orientation publié via le CMS, demande d'information routée vers l'établissement.

## Événements analytics

Ces événements alimentent les tableaux de bord prévus au BC et les conditions de passage d'une phase à l'autre (seuil d'inscrits, volume de leads par rubrique). Chaque événement porte `rubrique`, `ville`, `source`, `campagne` et `cabinet_id` quand il existe.

| Événement | Quand | Propriétés propres | Phase |
| --- | --- | --- | --- |
| `rubrique_vue` | Affichage d'une page rubrique | statut de la rubrique | 1 |
| `liste_attente_inscrit` | Formulaire « Prévenez-moi » envoyé | — | 1 |
| `cabinet_cree` | Profil cabinet créé | nombre de fauteuils | 1 |
| `offre_publiee` | Offre d'emploi publiée | type de contrat | 1 |
| `candidature_envoyee` | Candidature déposée | offre\_id | 1 |
| `cv_debloque` | CV débloqué avec des crédits | crédits dépensés | 1 |
| `formation_vue` | Fiche formation affichée | formation\_id | 1 |
| `preinscription_envoyee` | Pré-inscription envoyée | formation\_id, pour soi ou équipe | 1 |
| `badge_attribue` | Badge « formée via Wisal » ajouté | formation\_id | 1 |
| `lead_cree` | Tout lead créé | sous\_type, valeur\_estimée | 1 |
| `lead_transmis` | Lead envoyé à un partenaire | partenaire\_id | 1 |
| `lead_statut_change` | Changement de pipeline ou de transmission | ancien et nouveau statut | 1 |
| `simulation_lancee` | Simulation de financement calculée | objet, montant, nombre d'offres affichées | 2a |
| `nda_accepte` | Accord de confidentialité accepté | annonce\_id | 2a |
| `devis_demande` | Demande de devis (équipement, travaux, consommables) | nombre de destinataires | 2a |
| `liste_besoins_enregistree` | Liste de consommables sauvegardée | nombre de lignes | 2b |
| `relance_supply_cliquee` | « Renouveler ma demande » cliqué | — | 2b |

## Exigences transverses

**Langues et RTL**

- Tous les libellés des nouvelles rubriques passent par le système de traduction de la V1 ; noms arabes des rubriques fournis par Wisal (`nom_ar`).
- Chaque nouvel écran est vérifié en arabe (RTL) : ordre des colonnes, icônes directionnelles inversées, chiffres et montants lisibles.

**Données personnelles et consentement**

- Aucune donnée n'est transmise à un partenaire sans accord explicite et horodaté du cabinet pour ce partenaire.
- Consentements séparés et révocables : partage avec un partenaire, alertes par email, alertes par WhatsApp.
- La conformité à la loi marocaine sur les données personnelles (loi 09-08) et les déclarations éventuelles auprès de la CNDP sont à confirmer par Wisal ; l'application doit permettre l'export et la suppression des données d'un utilisateur.
- Documents de cession, CV et coordonnées privées : accès par rôle, liens signés et temporaires, journal des accès.

**Sécurité et anti-abus**

- OTP sur les formulaires sensibles (inscription, demande de dossier de cession, demande de financement), limite de fréquence par IP et par compte, champ piège anti-robot.
- Modération avant publication pour les annonces de cession et les fiches prestataires.

**Référencement et performance**

- Pages publiques rendues côté serveur et indexables : offres par ville, formations, annonces, annuaires par rubrique et par ville.
- Plan du site généré automatiquement, balises title et description par page, URL lisibles (`/career/assistante-dentaire/rabat`).
- Priorité mobile : la majorité des utilisateurs viendront d'un téléphone ; images compressées et chargement différé.

**Accessibilité** : contrastes suffisants, navigation au clavier, libellés sur tous les champs de formulaire, états d'erreur explicites (états déjà listés au BC : chargement, vide, aucun résultat, erreur, verrouillé, en attente, accès refusé).

## Critères d'acceptation

Une phase est recettée quand tous ses critères passent, en français et en arabe, sur ordinateur et sur mobile.

**Phase 1**

- [ ] Les 12 rubriques s'affichent dans la navigation, groupées par étape ; changer le statut d'une rubrique dans le back-office suffit à l'ouvrir ou la masquer, sans déploiement.
- [ ] Une inscription « Prévenez-moi » crée une ListeAttente et un lead de source `waitlist`, exportables par rubrique.
- [ ] Une offre de type stage ou collaboration se publie, se filtre et reçoit des candidatures.
- [ ] Une pré-inscription Academy crée un lead routé vers l'organisme, envoie la confirmation, puis le rappel avant la date.
- [ ] Marquer une formation comme terminée ajoute le badge au profil candidat, visible et filtrable dans la CVthèque.
- [ ] Aucune donnée n'est envoyée à un organisme sans consentement enregistré.

**Phase 2a**

- [ ] Le bouton « Financer » d'un produit ou d'une annonce ouvre le simulateur avec l'objet et le montant préremplis.
- [ ] Pour un montant, une durée et un apport donnés, la mensualité affichée correspond à la formule, à l'arrondi près, pour chaque offre éligible ; une offre expirée ou hors bornes n'apparaît pas.
- [ ] Un lead est créé par partenaire coché, et seulement pour ceux-là.
- [ ] Une annonce de cession n'est publiée qu'après modération et n'affiche jamais le nom ni l'adresse.
- [ ] Les documents d'une annonce ne sont accessibles qu'après OTP, acceptation de l'accord de confidentialité et validation Wisal.

**Phase 2b**

- [ ] Une rubrique de type « annuaire + demande » se crée en configuration seule (catégories, questions, routage), sans code spécifique.
- [ ] Une demande Design ou Build part vers 1 à 3 prestataires selon les règles de routage, avec repli vers l'équipe Wisal.
- [ ] Une liste de consommables enregistrée déclenche la relance mensuelle ; « Renouveler ma demande » crée un nouveau lead.
- [ ] Le simulateur accepte l'objet « travaux ».

**Phase 3**

- [ ] Lab et Media fonctionnent comme instances de la brique « annuaire + demande » ; Lab ne propose aucun champ de données patient.
- [ ] Une demande d'information Campus est routée vers l'établissement choisi.

## Hors périmètre et points ouverts

**Hors périmètre technique :** paiement en ligne (catalogue, Supply, Academy, Transfer) ; marketplace multi-vendeurs avec commandes et stocks ; connexion temps réel aux systèmes bancaires ; données patient et suivi de commandes de prothèses ; applications natives iOS et Android ; espace annonceur en libre-service.

**Points ouverts, à trancher avec le client avant le développement de la phase concernée :**

| Point | Phase | Impact technique |
| --- | --- | --- |
| Modèle de facturation des partenaires (lead, abonnement, commission) | 1 | Champs de facturation sur Lead et Partenaire, statut `facturé`, exports |
| Qui qualifie les leads chez Wisal, et pour quelles rubriques | 1 | Valeur par défaut de l'option « qualification préalable » |
| Espace partenaire en lecture (voir ses leads, changer leur statut) | 1 | Aujourd'hui email + lien unique ; un espace dédié serait un chiffrage à part |
| Techniciens / SAV conservés, et sous quelle rubrique | 1 | Rattachement de la rubrique V1 dans la navigation |
| WhatsApp : fournisseur et coût des messages | 1 | Service tiers non inclus au BC |
| Liste des banques et sociétés de leasing, format de leurs taux | 2a | Contenu de OffreFinancement |
| Commission ou frais d'annonce sur Transfer | 2a | Champs et états de facturation de l'annonce |
| Seuil d'inscrits qui déclenche la phase 2a | 1 | Indicateur à afficher dans le tableau de bord |
