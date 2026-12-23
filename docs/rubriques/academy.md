# Wisal Academy — formations continues

Rubrique des formations pour chirurgiens-dentistes, assistant(e)s, prothésistes et étudiants au Maroc. Branche `feat/academy`.

## Benchmark (17/12/2026)
- **Catalogues de formation continue en odontologie** (facultés de Montpellier, Paris Cité, Strasbourg, Brest) : une formation = un programme (objectifs, public, durée, intervenants) proposé en **sessions datées** avec lieu, nombre de places et tarif ; inscription avec date limite. → modèle *formation* + *sessions*.
  Sources : [Montpellier](https://odontologie.edu.umontpellier.fr/files/2022/06/Formation-continue-2022-2023-1.pdf), [Université Paris Cité](https://u-paris.fr/odontologie/formation-continue/), [Strasbourg](https://sfc.unistra.fr/wp-content/uploads/2021/03/Odontologie2024Web.pdf), [Brest](https://www.univ-brest.fr/odontologie/sites/odontologie.www.univ-brest.fr/files/2025-11/Programme-formations-courtes-ODONTO-2026---UBO-SUFCA.pdf).
- **Billetterie d'événements** (Eventbrite, Luma) : quand c'est complet, **liste d'attente** et attribution des places libérées, avec email au participant. → liste d'attente automatique, dans l'ordre d'inscription.
  Sources : [Eventbrite – waitlist](https://www.eventbrite.com/features/waitlist/), [Luma – waitlist](https://help.luma.com/p/waitlist).
- **Maroc** : formations portées par les associations et congrès (ex. congrès de l'AMPBD à Marrakech, Ordre national des médecins dentistes) et par les fournisseurs ; pas de place de marché centralisée identifiée → Wisal Academy agrège organismes et associations.
  Sources : [Hespress – congrès AMPBD](https://fr.hespress.com/493870-marrakech-clap-de-fin-sur-la-24%e1%b5%89-edition-du-congres-de-lampbd.html), [Le Matin – congrès de l'Ordre](https://lematin.ma/journal/2017/l-rsquo-ordre-national-des-medecins-dentistes-tient-son-2e-congres/280796.html).

## Décisions
- **Qui publie** : les organismes de formation (compte « Organisme de formation », organisation de type `training_org`) et Wisal (équipe contenus, sans modération, publication directe). Les organismes passent par la **modération** (comme les annonces).
- **Droits** : aucun nouveau type OpenFGA ; gérer une formation = `can_manage` sur l'organisation (propriétaire/admin) ou `can_edit_content` sur la plateforme pour une formation Wisal. Accès refusé = 404 (on ne révèle pas une formation non publiée).
- **Formats** : présentiel (ville obligatoire), en ligne en direct (lien de classe virtuelle), e-learning (sans date, lien d'accès). Les liens ne sont donnés qu'aux inscrits **confirmés** (et à l'organisateur).
- **Inscription** : compte obligatoire (un visiteur est envoyé vers l'inscription avec retour). **Pas de paiement en ligne** : le règlement se fait directement auprès de l'organisateur, c'est écrit sur la fiche et dans les emails.
- **Capacité** : verrou de la ligne de session (`SELECT … FOR UPDATE`) dans la transaction d'inscription + contrainte en base `seats_taken <= capacity` ; contrôle négatif vérifié (sans verrou, 5 confirmés pour 2 places ; avec, 2).
- **Liste d'attente** : automatique quand c'est complet ; une annulation ou une hausse de capacité promeut les premiers en attente (email « Une place s'est libérée »). L'organisateur peut aussi confirmer manuellement s'il reste des places.
- **CRM** : chaque inscription crée un lead `academy / inscription_formation` (suivi Wisal, routage, SLA) ; l'organisme est prévenu (notification + email) et retrouve les coordonnées des inscrits dans son espace, avec **export CSV** (formules neutralisées, compatible Excel).
- **Présence** : l'organisateur pointe présent/absent à partir du début de la session (base des futurs avis vérifiés et attestations).
- **Rappels** : J-7 et J-1 aux inscrits confirmés, tâche horaire, envoi unique garanti par un `UPDATE … RETURNING` ; pas de J-7 si la session commence dans moins de 2 jours.
- **Annulation de session** : tous les inscrits (confirmés et en attente) sont prévenus avec le motif ; remboursement éventuel directement avec l'organisateur.
- **Modification d'une formation publiée** : elle reste en ligne (pas de nouvelle modération) — **à valider par Marouane**.

- **Personnes prévenues** (23/12/2026) : le participant si l'organisateur confirme ou annule son inscription, ou change la date, le lieu ou le lien ; l'organisateur si un participant annule ; l'équipe si une inscription payée en ligne est annulée (remboursement à examiner).
- **Archivage** : refusé tant qu'une session à venir a des inscrits (annuler d'abord la session). **Inscriptions annulées** : absentes de la liste et du CSV de l'organisateur.

## Reporté (à valider)
- **Avis** : reportés ; ils ne seront ouverts qu'aux participants pointés « présents » (la donnée existe déjà).
- **Attestation PDF** : reportée (pas triviale : modèle, signature de l'organisme) ; la présence pointée suffit à la générer plus tard.
- **Modèles d'emails personnalisables** depuis le CMS : les emails Academy utilisent les modèles par défaut (ajouter leurs clés à `EMAIL_TEMPLATE_KEYS` lors de l'intégration).
- **Photos de couverture** des formations : non incluses dans cette version.

## API
Public : `GET /api/academy/meta`, `GET /api/academy/courses` (q, theme, format, audience, city, from, to, maxPrice, free, sort=date|price_asc|recent, page), `GET /api/academy/courses/:slug`, `GET /api/academy/sitemap`.
Participant : `POST /api/academy/sessions/:id/register`, `POST /api/academy/courses/:id/enroll` (e-learning), `GET /api/academy/my-registrations`, `POST /api/academy/registrations/:id/cancel`.
Organisateur : `GET /api/academy/manage/organizations`, `GET|POST /api/academy/manage/courses`, `GET|PATCH /api/academy/manage/courses/:id`, `POST …/:id/submit`, `POST …/:id/archive`, `POST …/:id/sessions`, `PATCH /api/academy/manage/sessions/:id`, `POST …/sessions/:id/cancel`, `GET …/sessions/:id/registrations` (+ `.csv`), `POST /api/academy/manage/registrations/:id/status`.
Équipe : `GET /api/admin/academy/courses?status=`, `POST /api/admin/academy/courses/:id/decision` (`can_moderate`).
