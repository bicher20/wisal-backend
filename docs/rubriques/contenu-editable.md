# Contenus éditables — « rien en dur » (18/12/2026)

Exigence de Marouane (18/12 11:47) : tout ce que voit l'utilisateur se modifie depuis l'admin, sans code. Seule la logique
(machine à états, valeurs acceptées par l'API) reste dans le code ; ses libellés sont éditables.

Audit complet et priorités : `AUDIT` de l'agent (copié dans le rapport de PR). Ce document décrit le mécanisme.

## Benchmark (sources)
- **Storyblok / Sanity / Webflow** : pages composées de *blocs typés* (héros, liste d'avantages, étapes, chiffres, FAQ, bandeau
  CTA, logos), réordonnables, avec aperçu avant publication ; le rédacteur ne touche jamais au HTML ni au JSON.
- **Shopify (thèmes, « sections » autour du contenu principal)** : les blocs éditoriaux se placent *autour* d'un emplacement
  fonctionnel fixe (fiche produit, panier). Repris ici avec le bloc « Contenu de la rubrique » (simulateurs, annuaire).
- **Shopify « Navigation » / WordPress menus** : un lien de menu pointe vers un objet (collection, page) dont il suit le nom ;
  repris ici : un lien de menu pointe vers une rubrique et suit son nom.
- **Lokalise / Crowdin / Shopify « Langue du thème »** : dictionnaire clé → texte, recherche par clé et par texte, filtre par
  groupe, valeur d'origine affichée, retour au texte d'origine, variables `{x}` protégées.

## 1. Blocs de page (CMS existant étendu)
- Même table `cms_pages` (versions, publication, aperçu) ; nouveaux blocs : `rubric_grid` (grille de rubriques avec badge),
  `steps` (étapes), `intro` (étiquette + h1 + texte), `notice` (mention), `main` (emplacement du contenu propre à la rubrique,
  déplaçable, jamais supprimable — exactement un par page `rubrique-<clé>`, contrôlé par l'API) ; `hero` gagne étiquette,
  recherche par ville (exemple, bouton, cible), arguments, tuiles de rubriques ; `listings` gagne « tout voir » et texte vide.
- Pages branchées : **accueil** (`page/accueil`) et **Financement** (`page/rubrique-finance`). Reprise à l'identique par la
  migration `0037_contenu_seed` (captures avant/après identiques à 390 et 1440 px). Les pages `rubrique-*` ne vont pas dans le
  plan du site (ce sont des sections de `/finance`…).
- Repli : si la page n'est pas publiée ou si l'API ne répond pas, le site affiche les blocs par défaut du code
  (`wisal-front/src/lib/content/defaults.ts`) — jamais de page cassée.
- **Aperçu avant enregistrement** : boutons « Aperçu » et « Aperçu mobile » (390 px) dans l'éditeur ; les blocs compressés
  (deflate-raw, base64url) partent dans l'adresse de `/apercu` sur le site, qui les fait valider et nettoyer par
  `GET /api/admin/cms/preview` avec la session du rédacteur (lecture seule, droit `can_edit_content`). Un visiteur ou un lien
  fabriqué n'affiche rien. `/apercu` : noindex, exclue des robots.

## 2. Libellés et listes (dictionnaire)
- Déclaration dans le code : `src/modules/content/content.registry.ts` (clé, groupe, description pour l'équipe, valeur par
  défaut = texte actuel du site, longueur maximale, variables obligatoires, page où le texte apparaît).
  Une clé déclarée apparaît d'elle-même dans l'admin ; la base (`content_entries`) ne garde que les textes **modifiés**,
  l'historique complet dans `content_entry_versions` (50 versions par clé ; `null` = retour au texte par défaut).
- Textes : `{ fr, ar? }` (arabe facultatif, repli sur le français), texte brut (`<` et `>` refusés), variables `{x}` vérifiées.
- Listes : `mode` = `labels` (statuts, valeurs validées par l'API : libellés et descriptions seulement), `hideable`
  (+ masquer une option ; « Autre » jamais masquable), `free` (ajout, retrait, ordre).
- Lecture publique : `GET /api/content/dictionary?locale=fr|ar` (une requête, `Cache-Control: public, max-age=60`).
  Côté API, `listLabels(clé, CONSTANTE)` applique les libellés modifiés aux `/meta` (Career : expérience, temps de travail,
  période de salaire, avantages, statuts de candidature ; Transfer : tranches de CA), aux notifications et e-mails (statut de
  candidature, étapes des bons Lab). Cache mémoire rafraîchi toutes les 30 s au plus (intermédiaire non bloquant) et aussitôt
  après une modification dans le processus.
- Revalidation : chaque modification demande au site de revalider l'étiquette `content-dictionary` (mécanisme
  `SITE_REVALIDATE_URL` existant) ; les `/meta` Career et Transfer du site portent aussi cette étiquette.
- Repli côté site : chaque appel `t(clé, texte du code)` / `labels(clé, TABLE_DU_CODE)` garde la valeur du code si la clé
  manque ou si l'API ne répond pas ; la couleur des statuts (charte) reste dans le code.

## 3. Menus et pied de page
- Table `cms_menus` existante (jamais lue par le site jusqu'ici) ; clés `header`, `header_more`, `header_actions`, `footer`.
- Lien = `{ rubric }` (nom, description, adresse suivent la liste « rubriques » ; nom court facultatif) ou `{ label, href }` ;
  colonne du pied de page = `{ label, children }`. Historique et retour (`/api/admin/cms/menus/:clé/versions`), audit,
  revalidation `cms-menus`. Menu jamais enregistré (`exists: false`) → menu par défaut du site (identique à l'ancien).

## 4. Droits, audit
- Droit OpenFGA existant `can_edit_content` (rôle « rédacteur » `editor`, super admin) pour les trois écrans ; aucune
  relation ajoutée. Journal d'audit : `content.updated`, `content.reset`, `content.restored`, `cms.menu_updated`.

## 5. Ce qui reste dans le code (et pourquoi)
- Logique : étapes des machines à états, valeurs acceptées par l'API, couleurs des statuts (charte), icônes.
- Messages d'erreur techniques de validation (consigne) et messages d'erreur métier `AppError` (~400, à migrer par lots).
- Restant à migrer (voir l'audit) : textes de Campus, Career (encadrés), en-têtes des pages de recherche (Immo, Transfer,
  Academy, Lab, Media), états vides des listes, 13 e-mails construits par `layout()` et les notifications in-app, textes
  des PDF (reçus, devis, bons Lab), listes de villes (4 copies), budgets des filtres, fil d'Ariane des autres pages.
