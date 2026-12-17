# Brief : maquettes Wisal dans Google Stitch

Tu as accès au serveur MCP Stitch. Crée un nouveau projet Stitch nommé **« Wisal — Maquettes V1 »** et génère tous les écrans listés ci-dessous, dans l'ordre. Travaille de façon autonome, sans me demander de validation entre les écrans. À la fin, donne-moi la liste des écrans créés avec leur identifiant.

## 1. Contexte produit

Wisal est une plateforme web (responsive desktop et mobile, en français, avec une version arabe RTL prévue) pour les professionnels du dentaire au Maroc. Elle réunit 12 rubriques, classées par étape de carrière. Le cabinet et le candidat utilisent la plateforme gratuitement. Chaque demande (devis, financement, préinscription…) crée un **lead** transmis à un partenaire, et c'est ce partenaire qui paie.

- **Étape 1 « Recruter et se former » :** Career (emploi, stages, CVthèque), Academy (formation continue), Campus (orientation).
- **Étape 2 « S'installer » :** Immo (locaux), Transfer (cession de cabinets), Finance (comparateur de financement), Equip (équipement).
- **Étape 3 « Aménager et approvisionner » :** Design (architectes), Build (travaux), Supply (consommables).
- **Étape 4 « Se développer » :** Lab (laboratoires de prothèse), Media (image du cabinet).

Ordre de lancement : phase 1 = Career + Academy ; phase 2a = Immo, Transfer, Finance, Equip ; phase 2b = Design, Build, Supply ; phase 3 = Campus, Lab, Media.

## 2. Direction visuelle (identique sur tous les écrans)

- **Objectif : la simplicité et une expérience utilisateur évidente.** Une action principale par écran, beaucoup d'espace, peu de couleurs.
- **Style de composants : shadcn/ui** (cartes sobres, bordures fines, coins arrondis à 12 px, ombres très légères, boutons pleins pour l'action principale et contour pour l'action secondaire).
- **Typographie :** Inter (titres en gras, texte courant en 16 px).
- **Couleurs :** fond #F4F6FB, texte #0E1F3A, couleur principale #2D5BFF (bleu cobalt), accent #FF7E57 (corail, avec parcimonie : badges, éléments nouveaux), succès #14A889.
- **Logo :** mot « wisal » en minuscules et en gras, précédé de deux anneaux entrelacés (corail et cobalt).
- **Navigation principale :** les 4 étapes de carrière ; les rubriques pas encore ouvertes portent un badge « Bientôt ».
- **Contenus :** textes réalistes en français, noms et chiffres fictifs, villes marocaines (Casablanca, Rabat, Marrakech, Tanger, Fès, Agadir). Pas de logo de marque réelle.
- **États :** montrer au moins un état vide et un état de succès dans le projet.

## 3. Organisation du projet

- Nomme chaque écran avec ce format : `W-<section>-<numéro> <Nom>`, par exemple `W-P1-03 Fiche offre`.
- **Chaque section commence par un écran d'explication** (`-00`), avec : le titre de la section, à quoi elle sert, pour qui, le parcours en 3 à 5 étapes, et le lead produit (qui le reçoit, qui paie).
- Génère en desktop (1440 px) par défaut, et en mobile les écrans marqués **[M]**.

## 4. Écrans à générer

### Section G — Socle commun
- W-G-00 Guide : présentation du design system (couleurs, typographie, boutons, cartes, badges, champs de formulaire, états).
- W-G-01 Accueil Wisal : accroche « Tout le dentaire, connecté. », recherche, les 4 étapes avec leurs rubriques, bloc « Comment ça marche ». [M]
- W-G-02 Inscription avec code OTP par SMS. [M]
- W-G-03 Onboarding du cabinet (ville, nombre de fauteuils, spécialités), étape 2 sur 3 avec barre de progression.
- W-G-04 Tableau de bord du cabinet : demandes en cours, alertes, crédits, prochaines actions, suggestions contextuelles (« Vous recrutez : un 2e fauteuil est-il prévu ? »). [M]
- W-G-05 Page « Bientôt disponible » (modèle) avec formulaire « Prévenez-moi ».

### Section P1 — Career
- W-P1-00 Explication Career.
- W-P1-01 Liste des offres avec filtres (ville, contrat dont stage et collaboration, expérience, badge « formée via Wisal »). [M]
- W-P1-02 Fiche offre avec bouton « Postuler ».
- W-P1-03 Publier une offre (formulaire progressif prérempli avec le profil du cabinet).
- W-P1-04 CVthèque : profils floutés, bouton « Débloquer (1 crédit) ».
- W-P1-05 Profil candidat débloqué, avec le badge « formée via Wisal ».
- W-P1-06 Shortlist et candidatures reçues.
- W-P1-07 Portefeuille de crédits et historique.

### Section P1 — Academy
- W-P1A-00 Explication Academy.
- W-P1A-01 Catalogue des formations (thème, public, ville ou en ligne, date, prix). [M]
- W-P1A-02 Fiche formation.
- W-P1A-03 Préinscription (pour soi ou pour un membre de l'équipe).
- W-P1A-04 Confirmation de préinscription (état de succès).

### Section P2a — S'installer
- W-P2a-00 Explication S'installer.
- W-P2a-01 Immo : liste des locaux avec carte, bouton « Créer une alerte ».
- W-P2a-02 Immo : fiche d'un local avec bouton « Financer ce projet ».
- W-P2a-03 Transfer : annonces de cession anonymes (ville, surface, fauteuils, fourchettes de prix).
- W-P2a-04 Transfer : fiche d'une annonce et demande de dossier.
- W-P2a-05 Transfer : accord de confidentialité à accepter.
- W-P2a-06 Finance : simulateur (objet, montant, durée, apport). [M]
- W-P2a-07 Finance : comparaison de 3 offres indicatives (mensualité, frais, coût total), mention « simulation indicative et non contractuelle ».
- W-P2a-08 Finance : choix des partenaires et consentement explicite pour chacun.
- W-P2a-09 Equip : catalogue des fauteuils.
- W-P2a-10 Equip : comparateur de 3 équipements.
- W-P2a-11 Equip : demande de devis groupée.

### Section P2b — Aménager et approvisionner
- W-P2b-00 Explication Aménager et approvisionner.
- W-P2b-01 Design : annuaire des architectes par ville.
- W-P2b-02 Fiche prestataire (réalisations, spécialités, badge « vérifié »).
- W-P2b-03 Demande de devis envoyée à 3 prestataires.
- W-P2b-04 Build : annuaire des entreprises de travaux.
- W-P2b-05 Supply : ma liste de consommables et demande de devis mensuelle.
- W-P2b-06 Supply : email de relance « Renouveler ma demande ».

### Section P3 — Se développer
- W-P3-00 Explication Se développer.
- W-P3-01 Campus : liste des facultés et écoles.
- W-P3-02 Campus : fiche d'un établissement et demande d'information.
- W-P3-03 Lab : annuaire des laboratoires de prothèse.
- W-P3-04 Media : annuaire des agences de communication.

### Section BO — Back-office et CRM (équipe Wisal)
- W-BO-00 Explication Back-office.
- W-BO-01 Rubriques : liste et statut (masquée, bientôt, ouverte), listes d'attente.
- W-BO-02 Pipeline des leads (Nouveau, Contacté, Qualifié, Devis, Négociation, Gagné/Perdu).
- W-BO-03 Fiche lead : source, cabinet, consentements, transmission aux partenaires.
- W-BO-04 Règles de routage avec simulation (« qui recevrait cette demande ? »).
- W-BO-05 Partenaires : abonnement, zones, quotas.
- W-BO-06 Offres de financement (taux indicatifs, validité).
- W-BO-07 Modération des annonces de cession et des fiches prestataires.
- W-BO-08 Analytics : inscrits, leads par rubrique, conversion.

### Section V — Variante à comparer
- W-V-01, W-V-02, W-V-03 : les écrans W-G-01, W-P1-01 et W-P2a-06 en mobile, cette fois dans le style **Material Design 3**, avec les mêmes couleurs, pour les comparer au style shadcn/ui.
- W-V-04 : l'écran W-G-01 en arabe (RTL).
