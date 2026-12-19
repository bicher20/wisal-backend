# Reliquats 4 (19/12/2026) — #51, #52, #56 à #61

Choix tranchés par benchmark (consigne « fais mieux si possible »), à valider par Marouane.

## #56 Suppression d'une annonce et commande « À la une » non payée
- Seule une commande **payée** (ou un paiement `paid`/`refunded`) bloque la suppression. Une commande en attente,
  abandonnée ou refusée est annulée à la suppression, avec ses paiements en attente (`cancelPendingPayments` : un rappel
  tardif de la banque reçoit `FAILURE`, la pré-autorisation n'est pas capturée). Audit `listing.deleted` → `cancelledOrders`.
- Verrous dans l'ordre du rappel CMI (paiement → commande → annonce) : pas d'interblocage ; un paiement validé juste
  avant bloque la suppression (tout est annulé par la transaction).
- Les contacts « Contacter » (leads) ne bloquent pas ; le lead reste dans le CRM (test).
- Détail : `espace-annonces.md`.

## #57 `?promouvoir=` d'une offre d'emploi
- Rappel de fin de mise en avant et relance de paiement échoué : lien vers la liste de l'espace qui contient l'annonce
  (`ownerPromotePath` : Emploi → `/espace/career/offres?promouvoir=<id>`, Cession → `/espace/cessions`, sinon
  `/espace/annonces`). Notification « mise en avant payée » → page de l'annonce dans l'espace.
- « Mes offres » : offre visée mise en évidence et amenée à l'écran, choix de formule « À la une » ouvert ; formule
  proposée sur chaque offre en ligne (comme Immo et Cession).
- Une relance de paiement pour une commande annulée ou effacée n'est plus envoyée.

## #58 E2E organisme de formation
`e2e/e2e-reliquats-4.mjs` : création (site), suppression définitive, suppression refusée et expliquée avec une
inscription, retrait depuis l'explication, 409 côté API.

## #59 Acceptation des CGU (comptes créés par l'équipe, nouvelle version)
- Benchmark Airbnb / LinkedIn / Doctolib (mise à jour des conditions) : écran simple, mention + liens + un bouton
  « Accepter et continuer » ; « Se déconnecter » en lien secondaire. `/conditions/accepter` (noindex).
- Déclenché si aucune acceptation n'est enregistrée (compte créé par l'équipe, connexion par mot de passe, code ou
  Google) ou si la **version réglée** a changé : réglage `legal.termsVersion` (Paramètres > Annonces et sécurité >
  Conditions d'utilisation). La version enregistrée devient `cgu:<version>;conditions:vX;confidentialite:vY` (preuve du
  texte exact) ; une acceptation antérieure sans `cgu:` vaut version « 1 ». L'équipe Wisal n'est pas concernée.
- `GET /api/auth/me` → `termsRequired`, `termsAcceptedAt` ; `POST /api/auth/accept-terms` (date, version, audit
  `auth.terms_accepted`). Le site redirige après connexion et à l'entrée de l'espace.
- Choix prudent assumé : le blocage est fait par le site (espace) ; l'API ne refuse pas les autres actions d'un compte qui
  n'a pas encore accepté. **Question** : faut-il aussi bloquer côté API (ex. contacter une annonce depuis une fiche publique) ?

## #60 Purge des données d'exemple
Corbeille et signalements orphelins retirés dans la même transaction ; journal d'audit et paiements jamais touchés
(détail : `docs/demo-donnees-exemple.md`).

## #61 Admin : épingle non confirmée
Brouillon local (localStorage, 7 jours) par fiche, retrouvé à la réouverture (à reconfirmer), effacé quand la position
enregistrée est la même ou quand l'épingle est retirée ; avertissement du navigateur avant de quitter la page et fenêtre
« Rester sur la fiche / Fermer quand même » avant de fermer la fiche.

## #51 Pages catégories
- Existaient déjà : Fournitures (`/supply?categorie=`), Actualités (`/media/categorie/…`), pages ville et pages tag.
- Ajout : `/immo/type/<adresse>`, `/career/metier/<adresse>`, `/equip/categorie/<adresse>` (sous-catégories
  comprises), `/academy/theme/<adresse>` ; adresses = slugs de l'écran « Catégories » (titre et description SEO,
  description = texte d'introduction). Sans texte rédigé : modèles du dictionnaire (`categorie.<rubrique>.*`, groupe
  « Pages de recherche et listes »).
- `GET /api/seo/categories?rubric=` (décompte sans exemples ni contenus expirés), section `categories` du plan du site,
  noindex et hors plan du site sous le seuil réglable `seo.categoryMinItems` (3 par défaut ; admin : Référencement >
  Pages catégories). Fil d'Ariane + JSON-LD `BreadcrumbList` et `ItemList` ; vrai 404 pour une catégorie inconnue.
- Benchmark : Indeed (« emplois <métier> »), Leboncoin / SeLoger (type de bien), Doctolib (spécialité) : pages
  catégories indexables, jamais vides dans l'index.

## #52 Correspondance CV ↔ offres (sans IA externe)
- Déjà livré (automatisations) : résumé quotidien « candidats correspondants » par tags communs (e-mail du recruteur).
- Ajout visible : fiche offre du recruteur → **Profils correspondants** (`GET /api/career/my-jobs/:id/matches`) ;
  espace Emploi du candidat → **Offres pour vous** (`GET /api/career/recommended-jobs`, hors offres déjà postulées).
- Tri : tags communs, puis même ville (ou ville de mobilité), expérience demandée, même métier, plus récent. Au moins un
  tag commun ou le même métier. Pas de score opaque : chaque critère rempli est affiché (benchmark LinkedIn « X
  compétences sur Y », Indeed « correspondance »).
- Visibilité CVthèque respectée : profils `searchable` de comptes actifs, version anonyme, déblocage par crédits
  identique à la CVthèque.
