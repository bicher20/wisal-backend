# Rubriques Career et Campus — décisions (17/12/2026)

## Benchmark (sources consultées)
- **Indeed** — recherche de CV « Smart Sourcing » : profils consultables, prise de contact payante par contact débloqué ; candidature simple avec CV. https://www.indeed.com/employers/smart-sourcing · https://www.indeed.com/hire/matched-candidates
- **ReKrute** (n° 1 de l'emploi au Maroc) — CVthèque payante côté recruteur, dépôt de CV et profil côté candidat, suivi des candidatures. https://www.rekrute.com/entreprise_services_15.php?gNetwork=1 · https://www.rekrute.com/cv.html
- **Welcome to the Jungle / LinkedIn Jobs** — fiches offre riches (missions, profil, avantages), pipeline de candidatures par étapes, candidat informé des changements de statut.
- **Emploi.ma**, job boards dentaires spécialisés — types de contrat propres au secteur : remplacement, vacations, collaboration libérale (rétrocession en % des honoraires).

## Choix retenus
1. **Offres = annonces génériques** (`listings`, rubrique `career`) : modération, expiration à 60 jours, rappels, favoris, signalements et écran de modération admin réutilisés sans code nouveau. Pas de photo exigée.
   - `transaction` = type de contrat (CDI, CDD, remplacement, vacations, collaboration libérale, stage) ; `category` = métier ; `price` = salaire minimum, unité dans `details.salaryPeriod` (mois, jour, % des honoraires).
   - Salaire masquable (`details.salaryVisible`), niveau d'expérience et temps de travail filtrables.
2. **Publication** réservée aux structures qui recrutent : praticien/cabinet, laboratoire, fournisseur, organisme de formation (+ équipe Wisal).
3. **Candidature** sur la plateforme uniquement (pas d'email direct) avec CV obligatoire : celui du profil ou un fichier joint (antivirus, 25 Mo). Une candidature par offre. Le CV joint est figé.
4. **Pipeline recruteur** : envoyée → vue (automatique à l'ouverture) → présélectionnée → entretien → proposition → recrutée / non retenue ; le candidat peut retirer sa candidature : le recruteur n'a alors plus accès à ses coordonnées, à sa lettre, à son profil ni à son CV. Le candidat reçoit un email aux étapes importantes (pas pour « vue »). Note privée du recruteur jamais montrée au candidat.
5. **Confidentialité du profil candidat** — 3 niveaux, **défaut le plus protecteur** :
   - `applications_only` (défaut) : visible seulement par les recruteurs auxquels il postule, et par ceux qui l'avaient déjà débloqué (point 6 ; le texte du profil le dit) ;
   - `searchable` (opt-in) : présent dans la CVthèque, **anonyme** (ni nom, ni email, ni téléphone, ni employeurs) jusqu'au déblocage ;
   - `hidden` : n'apparaît plus ; seuls les recruteurs qui l'avaient déjà débloqué le voient encore (point 6 ; le texte du profil le dit).
6. **CVthèque payante en crédits** (`credits.costs.cvUnlock`, réglable) : débloquer un profil coûte N crédits **une seule fois par recruteur**, accès conservé même si le candidat se masque ensuite, et coupé par la suppression de son compte ; idempotent et sans double débit même en cas de clics simultanés (référence unique dans le grand livre). Un candidat qui a postulé chez le recruteur est visible **gratuitement**.
7. **Transparence** : le candidat voit qui a débloqué son profil et reçoit une notification ; chaque déblocage est journalisé (audit).
8. **Équipe de recrutement** : l'admin d'une structure nomme des membres « recruteurs » (relation OpenFGA `recruiter` sur l'organisation → `can_manage_applications` sur les offres) : ils traitent les candidatures sans pouvoir modifier les offres.
9. **Relance automatique** (tâche quotidienne 9 h) : un email au recruteur quand des candidatures restent « envoyées » depuis `career.applicationReminderDays` jours (3 par défaut), une seule relance par candidature.
10. **Alertes emploi** : réutilisent les recherches enregistrées (rubrique `career`).
11. **Recrutement accompagné** : une structure peut confier sa recherche à l'équipe Wisal → lead CRM `recrutement_accompagne`.

## Campus
- **Réutilise Career** : profil candidat avec `isStudent`, école, année de diplôme ; stages (`transaction=internship`) et premiers emplois (`experienceLevel=junior`) sont des filtres de la recherche d'offres.
- **Guides** : pages CMS existantes (`type=guide`, `rubric=campus`), éditées par l'équipe.
- **Événements** (salons, journées portes ouvertes, congrès étudiants) : table `campus_events`, gérée par l'équipe éditoriale (`/api/admin/campus/events`), seuls les événements publiés et à venir sont publics.

## À valider (Marouane / client)
- Coût du déblocage d'un profil (1 crédit par défaut, réglable) et partage éventuel des déblocages entre membres d'une même structure (aujourd'hui : par recruteur).
- Visibilité par défaut du profil candidat (`applications_only`) : plus protecteur, mais une CVthèque moins fournie au lancement.
- Liste des comptes autorisés à publier des offres.
