# Automatisations (#55)

Décision de Marouane (18/12/2026 14:33) : toutes les automatisations qui ont une vraie valeur business, réglables
dans l'admin (« rien en dur »), en gardant le quota gratuit de Resend (100 e-mails/jour, 3 000/mois) pour ce qui rapporte.

## 1. Principes

- **Une règle = un sujet, une relance au plus.** Chaque déclenchement est inscrit dans `automation_sends` avec une clé
  unique (règle, sujet) **avant** tout envoi : un worker qui redémarre ou deux tâches simultanées ne relancent jamais
  deux fois le même lead, panier ou devis (au pire une relance est perdue si la panne tombe entre l'inscription et l'envoi).
- **Canal** réglable par règle : e-mail, cloche (espace utilisateur ou centre de notifications de l'équipe), les deux, ou
  aucun (règle d'action, ex. répartition des leads).
- **Budget e-mails** (offre gratuite Resend) :
  - priorité `business` (leads, devis, panier, paiement, annonce qui expire, candidats, sauvegardes) : e-mail autorisé
    même en offre gratuite, reporté seulement si le plafond du jour est atteint (politique de l'agent EMAILS) ;
  - priorité `engagement` (brouillon, profil, accueil, avis) : **cloche seulement** tant que le « mode Pro » (E-mails →
    Plafonds) n'est pas activé ; l'e-mail s'ajoute automatiquement en mode Pro ;
  - priorité `marketing` (newsletter) : brouillon préparé automatiquement, **validé par l'équipe**, envoyé en mode Pro.
- **Garde-fous** (Admin → Automatisations → Garde-fous) : plafond par utilisateur et par semaine (3 par défaut) pour les
  relances non indispensables (`capped`), fenêtre de mesure des conversions (14 jours par défaut).
- **Préférences** : chaque règle « utilisateur » appartient à une catégorie (Demandes et devis, Panier et paiements, Mes
  annonces, Recrutement, Formations, Conseils et avis, Newsletter) réglable par canal sur `/espace/notifications`.
  La désinscription en un clic (lien des e-mails) coupe tous les e-mails non essentiels (liste de suppression) ;
  la page propose « Reprendre les e-mails ». Les messages liés au compte (codes, commandes, reçus, réponses) ne sont pas réglables.
- **Statistiques** (30 jours) : déclenchés, e-mails, cloches, ignorés (préférences, plafond, canal), ouverts (suivi des
  ouvertures désactivé chez Resend pour la délivrabilité des codes : affiché « non suivi »), **convertis** = l'action
  attendue a eu lieu après la relance (lead contacté, commande passée, annonce renouvelée…).
- **Textes** : chaque e-mail est un modèle modifiable `auto_<règle>` (Admin → Automatisations, ou Contenus → E-mails
  automatiques), variables `{{nom}}` échappées ; les variables `…Html` sont des fragments construits et échappés par le
  moteur (listes, tableaux). Le texte de la cloche est modifiable dans la règle. Bouton « Aperçu » : même gabarit et même
  pied de page que l'envoi réel.

## 2. Les automatisations

| Automatisation | Déclencheur (par défaut) | Canal par défaut | Priorité | Réglable |
|---|---|---|---|---|
| Lead non traité | lead sans premier contact 24 h après création → commercial attribué (ou catégorie « Rappels en retard ») | e-mail + centre | business | délai, canal, textes |
| Répartition automatique des leads | lead sans commercial depuis 10 min (7 jours max) → tour de rôle selon CRM → Configuration → Attribution | action | — | délai de grâce, âge max ; règles rubrique/ville dans le CRM |
| Relance devis Fournitures | devis sans commande 3 jours après, encore valable | e-mail + cloche | business | délai, canal, textes |
| Relance devis Aménagement et travaux | projet « devis reçus » sans décision 3 jours après le dernier devis | e-mail + cloche | business | délai, canal, textes |
| Relance devis du CRM (Équipement, Financement…) | lead à l'étape « Devis / offre » depuis 3 jours → commercial | e-mail + centre | business | délai, étapes concernées, canal, textes |
| Panier Fournitures abandonné | panier d'un client connecté sans commande 24 h après le dernier ajout | e-mail + cloche | business | délai, âge max, canal, textes |
| Paiement échoué ou abandonné | paiement CMI refusé/abandonné, sans paiement réussi 30 min plus tard → lien « Payer » | e-mail + cloche | business | délai, âge max, canal, textes |
| Annonce bientôt expirée | annonce publiée expirant dans 3 jours → « Renouveler en un clic » (`/espace/annonces?renouveler=<id>`) | e-mail + cloche | business | délai, canal, textes |
| Mise en avant bientôt terminée | « À la une » sponsorisée qui finit dans 3 jours → prolonger | e-mail + cloche | business | délai, canal, textes |
| Candidature reçue | à chaque candidature (module Emploi) | e-mail + cloche | business | texte (modèle `career_application_new`), relance « sans réponse » dans les réglages Emploi |
| Candidats correspondants | nouveaux profils CVthèque (24 h) avec ≥ 1 tag commun avec une offre publiée → résumé quotidien au recruteur (sans coordonnées) | e-mail + cloche | business | tags communs min., profils listés, canal, textes |
| Rappel de formation | session confirmée : J-7 (optionnel) et J-1 | e-mail | business | délais, premier rappel on/off |
| Brouillon d'annonce abandonné | brouillon non modifié depuis 24 h (30 jours max) | cloche (e-mail en mode Pro) | engagement | délai, canal, textes |
| Profil candidat incomplet | candidat inscrit depuis 2 jours sans CV, compétences, résumé ou expérience | cloche (e-mail en mode Pro) | engagement | délai, canal, textes |
| Accueil J+3 / J+7 | 3 et 7 jours après l'inscription, conseil selon le type de compte | cloche (e-mail en mode Pro) | engagement | délais, conseils et liens par profil, textes |
| Demande d'avis | commande livrée depuis 5 jours, sans avis | cloche (e-mail en mode Pro) | engagement | délai, canal, textes |
| Newsletter mensuelle | le 1er du mois : brouillon (articles, nouvelles annonces, formations) ; envoi après validation, en mode Pro | e-mail | marketing | jour, éléments par section, texte du brouillon |
| Pré-tri des annonces | annonce en attente (nouvelle ou modifiée) : doublon, coordonnées dans le texte, mots interdits → score, file de modération triée par score, alerte à partir de 60 | centre | — | liste de mots interdits, seuil d'alerte, période des doublons |
| Vérifications en attente | structures, praticiens, fiches pros en attente depuis 48 h (une fois par jour) | centre | — | délai, canal |
| Comptes inactifs (loi 09-08) | aucune connexion depuis 24 mois → avertissement ; anonymisation 30 jours après sans reconnexion | e-mail | business | **actif depuis le 21/12/2026** (24 mois + 30 j) ; délais, nombre max par jour |
| Rapport hebdomadaire | lundi 8 h : inscriptions, leads, leads gagnés, commandes, paiements, conversions, e-mails (vs semaine précédente) | e-mail + centre | — | canal, destinataires (Paramètres → Notifications → Rapport hebdomadaire) |
| Contrôle des sauvegardes | chaque jour : témoin `/sauvegardes/.derniere-reussite` plus vieux que 26 h ou absent | e-mail + centre | — | âge max ; destinataires « Alertes de sauvegarde » |
| Fichiers orphelins | lundi : fichiers stockés de plus de 7 jours dont aucun identifiant n'apparaît en base (journaux exclus) | centre | — | **rapport seulement par défaut** ; mode quarantaine (`storage/quarantaine/<date>`) puis suppression après 30 jours |

Cadences (BullMQ, file `leads`) : `automations-frequent` toutes les 15 min, `automations-daily` 9 h 10, `automations-weekly`
lundi 8 h, `automations-monthly` chaque jour 7 h 30 (brouillon le jour réglé, envoi des brouillons validés en mode Pro).
« Annonce bientôt expirée » tourne avec le cycle de vie des annonces (3 h) ; « Rappel de formation » avec les rappels Academy.

Nouvelles catégories de notifications de l'équipe (Paramètres → Notifications) : **Rapport hebdomadaire**, **Alertes de
sauvegarde**, **Modération et vérifications** (destinataires du « Résumé quotidien » tant qu'elles ne sont pas réglées).

## 3. Contrat d'API

Admin (`/api/admin/automations`, lecture : équipe ; écriture : `can_manage_notifications`) :

| Méthode | Chemin | Corps | Réponse |
|---|---|---|---|
| GET | `/` | — | `{ items: Rule[], proMode, guards, openTracking: false, prefCategories }` |
| GET | `/:key` | — | `Rule + { template, defaultTemplate, defaultBell, recent }` |
| PATCH | `/:key` | `{ enabled?, channel?, params?, bellTitle?, bellBody? }` | config effective — 400 `INVALID_PARAMS` / `INVALID_CHANNEL`, 409 `MANAGED_ELSEWHERE` |
| DELETE | `/:key` | — | retour aux valeurs par défaut |
| PUT / DELETE | `/:key/template` | `{ subject, body }` | 204 |
| POST | `/:key/preview` | `{ subject?, body?, bellTitle?, bellBody? }` (brouillon non enregistré) | `{ email: { subject, html, text, priority, audience } \| null, bell: { title, body } \| null }` |
| GET | `/:key/sends` | — | 50 derniers déclenchements |
| POST | `/:key/run` | — | exécution immédiate (mêmes garde-fous) |
| GET | `/settings` | — | `{ guards, welcomeTips, backup }` |
| PUT | `/settings/guards` \| `/settings/welcomeTips` | valeur | réglages |
| GET | `/newsletter` | — | brouillons |
| PUT | `/newsletter/:id` | `{ subject, body }` | brouillon (repasse en « draft ») |
| POST | `/newsletter/:id/approve\|discard\|send` | — | `send` hors mode Pro : 409 `PRO_MODE_REQUIRED` (le brouillon reste validé et part au passage en mode Pro) |

Utilisateur :
- `GET/PUT /api/account/notification-preferences` : `{ categories: { <cat>: { email?, inApp? } }, resumeEmails? }` →
  `{ categories: [{ key, label, description, email, inApp, channels }], locked, emailPaused, emailBlocked }`.
  La catégorie `newsletter` inscrit ou désinscrit directement l'adresse vérifiée du compte.
- `GET /api/account/listings/:id`, `POST /api/account/listings/:id/renew` : renouvellement en un clic (toutes rubriques,
  droits de modification de l'annonce). Le lien de l'e-mail ouvre une page avec un bouton : jamais de renouvellement par
  simple ouverture (les antivirus de messagerie ouvrent les liens).

Modération : `GET /api/admin/moderation/listings` renvoie `prescreen: { score, flags[], checkedAt } | null` et trie la file
« en attente » par score décroissant puis par ancienneté.

## 4. Choix tranchés (à valider par Marouane)

- **Page de préférences dédiée `/espace/notifications`** (et non une ancre du profil) : GitHub (Settings → Notifications),
  LinkedIn (Préférences → Communications) et Doctolib séparent les notifications du profil, avec un tableau
  catégorie × canal ; lien « Préférences de notification » de chaque e-mail mis à jour.
- Engagement : cloche d'abord, e-mail seulement en mode Pro (décision du 18/12) ; l'écran admin montre « e-mail coupé
  (offre gratuite) » sur ces règles.
- Comptes inactifs : **actif depuis le 21/12/2026** (durées validées par le client, inscrites dans la politique de
  confidentialité), 24 mois + 30 jours de préavis (loi 09-08, durée à déclarer à la CNDP). Les comptes propriétaires d'une structure
  avec d'autres membres ne sont pas anonymisés (laissés à l'équipe).
- Fichiers orphelins : rapport seulement par défaut ; un fichier dont le chemin ne contient aucun identifiant n'est jamais
  considéré orphelin ; une mention dans un journal (e-mails, audit, automatisations) ne compte pas comme référence.
- Rappel d'expiration : J-3 (au lieu de J-7 auparavant) ; un texte personnalisé de l'ancien modèle `listing_expiry` est
  repris automatiquement (`auto_listing_expiring`).

## 5. Questions

- Comptes inactifs : durées validées et automatisation activée le 21/12/2026 (voir docs/legal/NOTE-VALIDATION.md).
- Les cessions (Transfer) n'ont pas encore d'écran « mes demandes d'accès » côté site : les notifications de demande
  d'accès mènent à `/espace/annonces?annonce=<id>` en attendant.
