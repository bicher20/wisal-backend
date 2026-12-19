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
  migration `0039_contenu_seed` (captures avant/après identiques à 390 et 1440 px). Les pages `rubrique-*` ne vont pas dans le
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

## 5. Ce qui reste dans le code (et pourquoi) — état au 18/12, voir § 11 pour l'état au 19/12
- Logique : étapes des machines à états, valeurs acceptées par l'API, couleurs des statuts (charte), icônes.
- Messages d'erreur techniques de validation (consigne) et messages d'erreur métier `AppError` (~400, à migrer par lots).
- Restant à migrer (voir l'audit) : textes de Campus, Career (encadrés), en-têtes des pages de recherche (Immo, Transfer,
  Academy, Lab, Media), états vides des listes, 13 e-mails construits par `layout()` et les notifications in-app, textes
  des PDF (reçus, devis, bons Lab), listes de villes (4 copies), budgets des filtres, fil d'Ariane des autres pages.

---

# Lot 2 (19/12/2026, agent RIEN-EN-DUR-2)

## 6. Nouveaux textes et listes du dictionnaire
Déclarés dans `src/modules/content/content.registry.more.ts` (même mécanisme : valeur par défaut = texte d'avant).
- Groupes ajoutés : **Pages de recherche et listes**, **États vides**, **Documents PDF**, **Messages d'erreur**.
- `public: false` : clé utilisée seulement par l'API (PDF, erreurs), jamais servie au site par `/api/content/dictionary`.
- Listes **libres** avec format de valeur (`valuePattern`) : `budget.immo|equip|fournitures|formation|cession`, `option.fauteuils`
  (montants en chiffres, « gratuit » pour les formations), **`villes`** (code = adresse de la page ville).
- Côté API : `textOf(clé, vars)` (PDF), `listItems('villes')` (annuaire Lab), `RUBRIC_LABELS` (proxy sur la liste
  « rubriques » : CRM, e-mails et notifications suivent les noms de l'admin sans changer leurs gabarits).
- Côté site : `free(clé, défaut, valide?)` (listes libres), `useCities()` / `getCities()`, composants communs
  `Breadcrumb` (fil d'Ariane) et `Pagination`, `withLink(texte, variable, lien)` (lien dans un texte modifiable).
- Contrôle : `/home/claude/swarm/rien2/tools/check-front.mjs` vérifie que chaque `t('clé', 'défaut')` du site existe dans
  le registre avec le même texte par défaut, et qu'aucune copie de la liste des villes ni des budgets ne subsiste.

## 7. Messages d'erreur métier
- `scripts/errors-extract.ts` lit tous les `AppError.*(…)` de `src/` (TypeScript) et génère `src/modules/content/errors.generated.ts`
  (clé = `erreur.<empreinte du texte>`, un texte utilisé à plusieurs endroits = une seule clé). Test `rien-en-dur-2.test.ts` :
  échec si le fichier n'est pas à jour → `npx tsx scripts/errors-extract.ts --write` après avoir ajouté un message.
- Message à variables : `fmt('{max} photos maximum.', { max })` (le gabarit est la clé ; l'équipe garde les `{x}`).
  Exception justifiée : commentaire `// erreur-dynamique : raison` sur la ligne précédente (2 cas : validation technique,
  écran équipe).
- Le gestionnaire d'erreurs traduit au moment de répondre (`errorMessage`), `Accept-Language: ar` → texte arabe s'il existe.

## 8. Brouillons (pages et menus)
- `cms_pages.draft` (+ date, auteur) ; versions `kind = draft | published` dans `cms_page_versions` (numérotation commune).
- `PUT /api/admin/cms/pages/:id/draft` (mêmes règles que l'enregistrement : bloc « Contenu de la rubrique » unique, adresse
  libre), `POST …/draft/publish`, `DELETE …/draft`, `GET …/draft/preview` (aperçu, session du rédacteur),
  `POST …/versions/:v/restore?to=draft`. Le `PATCH` existant reste (enregistrement direct, scripts).
- Menus : `cms_menus.draft`, `is_published` (un menu créé en brouillon reste « jamais publié » : le site garde son menu par
  défaut) ; `GET/PUT/POST/DELETE /api/admin/cms/menus/:clé[/draft[/publish]]`. Pas d'aperçu dédié pour les menus (l'aperçu
  sobre de l'écran suffit) : à ajouter si l'équipe le demande.
- Admin : « Enregistrer le brouillon », « Publier » (confirmation), bandeau « Brouillon non publié » avec « Abandonner »,
  « Aperçu du brouillon », versions marquées Brouillon / Publiée, « Charger » une version dans le brouillon.

## 9. Pages par blocs : Espace candidats, Aménagement, Travaux
- Pages `rubrique-candidats`, `rubrique-design`, `rubrique-build` (migration `0043_rien_en_dur_2_contenu`, textes repris y
  compris ceux déjà modifiés dans « Libellés et listes ») ; blocs par défaut dans le site (`defaults.ts`).
- `Blocks` accepte un rendu propre à la page (`render`) : la mise en page d'avant est conservée bloc par bloc (introduction,
  étapes avec icônes selon la position, mention, phrase recruteurs ; bandeau avec second bouton et garanties). Tout autre
  bloc ajouté par l'équipe prend le rendu commun.
- Captures avant/après **identiques au pixel** (390 et 1440 px, contrôle négatif vérifié) ; LCP mobile (médiane de 3,
  réseau 1,6 Mb/s, CPU ×4) : candidats 1772 → 1792 ms, design 1804 → 1728 ms, build 1864 → 1756 ms.

## 10. #50 et #53
- Schémas `equip.category` (2 niveaux, champ `coefficient` dans `taxonomy_terms.extra`), `supply.category` (2 niveaux),
  `media.category` ; usage de type `uuid` (produits, articles) pour les compteurs et la réaffectation lors d'une fusion.
- Reprise sans perte (mêmes identifiants, adresses, ordre, statut ; clés étrangères vers `taxonomy_terms`), anciennes tables
  remplacées par des **vues** de même nom (lecture seule, mêmes colonnes) : requêtes et scripts existants inchangés.
- Une ancienne adresse fusionnée : filtres `?category=` / `?categorie=` suivent la fusion ; `/media/categorie/<ancienne>`
  → **301** vers la nouvelle (proxy du site). Les écrans Équipement / Fournitures / Actualités restent des raccourcis.
- #53 : offres, profils et alertes « assistant » réaffectés à `dental_assistant`, terme archivé avec redirection.

## 11. Ce qui reste dans le code (et pourquoi)
Voir le rapport de l'agent (tableau complet). En résumé : logique (machines à états, valeurs acceptées par l'API, règles des
types de travaux Lab), charte (couleurs, icônes, mise en page), libellés d'interface des formulaires et filtres (« Ville »,
« Prix max », « Sans limite »…), textes d'aide des formulaires de dépôt, métadonnées SEO par défaut (déjà remplaçables par
`seo.rubrics`), textes générés des pages ville (introduction rédigeable dans le CMS), JSON-LD, écrans de l'espace connecté
(hors états vides et statuts), messages de validation technique ; e-mails `layout()` et notifications : agent AUTOMATISATIONS.

---

# Lot 3 (19/12/2026, agent RIEN-EN-DUR-3)

## 12. E-mails : un catalogue unique, tous modifiables
- Plus aucun e-mail construit en dur (`layout()` n'est plus appelé par aucun module ; test qui l'interdit). Catalogue
  `src/modules/emails/emails.catalog.ts` : 39 e-mails (compte et sécurité, demandes, emploi, formation, fournitures,
  laboratoires, aménagement et travaux, messagerie, alertes, équipe) + les modèles des automatisations, chacun avec son
  texte par défaut (= texte envoyé jusqu'ici), ses variables documentées (signification, exemple, obligatoire) et son bouton.
- Moteur commun `src/shared/email/render.ts` (utilisé aussi par les automatisations : aucun second système) :
  `{{nom}}` (échappé ; `…Html` = fragment construit par le code), `{{#nom}}…{{/nom}}` / `{{^nom}}…{{/nom}}` (passage affiché si
  la variable a une valeur / est vide — syntaxe Mustache, comme Postmark, SendGrid, Customer.io), `{{bouton}}` (emplacement
  du bouton : texte modifiable, lien fixé par le code ; à la fin si absent). Paragraphe vide retiré.
- `email_templates` gagne `preheader` et `button_label` (migration `0045_rien_en_dur_3`) ; une ligne = texte modifié ; la
  supprimer = retour au défaut. `button_label` null = modèle enregistré avant ce lot (son lien éventuel reste dans le corps).
- Enregistrement refusé (400 `INVALID_TEMPLATE`) si une variable obligatoire manque (ex. `{{code}}`), si une variable est
  inconnue, si un passage n'est pas refermé, ou `{{bouton}}` dans un modèle sans bouton.
- Éditeur riche « e-mail » : grand titre (H1) et « Note » (petit texte gris, `<p class="note">`, même rendu que l'ancien texte
  gris) ; nettoyage `cleanEmailHtml` (liste blanche).
- API : `GET/PUT/DELETE /api/admin/cms/email-templates[/:clé]` (droit `can_edit_content`) → `{ groups, items: [{ key, group,
  label, when, audience, vars, hasButton, default, custom }] }` ; aperçu `POST /api/admin/emails/previews/template/:clé`
  (brouillon : `{ subject, preheader?, body, buttonLabel? }` → aperçu + `errors`), `GET /api/admin/emails/previews/:clé`.
- Rendu identique vérifié : 879 e-mails envoyés par la suite de tests comparés avant/après (main vs branche, HTML normalisé :
  0 différence) + 13 variantes non couvertes par les tests ; captures 600/375 px clair/sombre comparées au pixel (248
  comparaisons, 0 différence). Seule la version texte brut change : elle est désormais déduite du HTML (comme pour les
  modèles déjà modifiés).
- Morceaux de phrases calculés (lieu d'une session, « Gratuit », « demain »…) : groupe « E-mails (morceaux de phrases) ».

## 13. Notifications (cloche et centre de l'équipe)
- Groupe « Notifications » du dictionnaire (`content.registry.notifications.ts`, `public: false`) : `notif.<nom>.titre` et
  `notif.<nom>.texte`, variables `{x}`. Code : `notifText(db, nom, vars)` → `{ title, body? }`, `teamText(db, nom, vars)` →
  `{ title, summary }`. Quand une notification n'a pas de clé « texte », son texte est une donnée (titre d'annonce, motif).
- Les notifications des automatisations gardent leur texte réglable dans l'écran Automatisations (inchangé).

## 14. Formulaires, filtres et pages ville
- Groupe « Formulaires et filtres » : libellés, aides, placeholders, boutons, messages des formulaires publics (inscription,
  connexion, mot de passe oublié, compte Google, dépôt Immobilier, céder son cabinet, estimation, candidature, proposer une
  formation, bon de travail Lab, demande Aménagement/Travaux) et des filtres (Immobilier, Cession, Emploi, Équipement,
  Formation, Fournitures, Laboratoires) : 495 textes, `tf('form.<zone>.<clé>', 'texte')` côté site.
  `content.registry.forms.ts` est **généré depuis le site** (outil de l'agent, texte par défaut = texte du site).
- Groupe « Pages ville » : titres, phrases d'introduction (aucune / une / plusieurs annonces), titres et descriptions SEO
  par défaut, page /villes ; variables `{ville}`, `{nombre}`.
- Captures 390 et 1440 px avant/après identiques au pixel (19 pages) ; libellés toujours liés à leur champ (e2e).

## 15. Ce qui reste dans le code (et pourquoi)
- Écrans `/espace/*` (profil, offres du recruteur, reventes d'équipement, organisateur Academy hors formulaire) : agent
  ESPACE-ANNONCES, lot ultérieur. Écrans de l'admin (outil interne) hors éditeur des e-mails.
- Listes d'options codées (types de compte, `WORK_TYPES` Lab, états Équipement…) déjà servies par des `/meta` : à passer en
  listes « labels » dans un lot dédié. Textes des étapes (« timeline ») des projets Aménagement/Travaux.
- Logique : valeurs envoyées à l'API, formats de dates et montants, couleurs, icônes.

---

# Lot 4 (19/12/2026, agent RIEN-EN-DUR-4) — dernier lot

## 16. Espace personnel et autres pages du site
- Tous les textes des écrans `/espace/*` (menu, aperçu, profil, notifications, annonces, cessions, reventes, emploi candidat
  et recruteur, CVthèque, formations et espace organisateur, laboratoire, projets et espace pro, messages, commandes, crédits,
  favoris, alertes, demandes), états vides compris : groupe **« Espace personnel »** (clés `espace.<zone>.<clé>`).
- Les autres textes restés dans le code (fiches annonce/produit/formation/labo, panier et commande, paiement, cartes,
  métadonnées des fiches, pages légales…) : groupe **« Fiches, panier et parcours du site »** (clés `site.<zone>.<clé>`).
- `content.registry.site.ts` est **généré depuis le site** (outil `gen-site-registry.mjs` de l'agent, comme le lot 3) :
  défaut = texte affiché jusqu'ici ; pluriels en deux clés (`…_1` / `…_n`, ou `…_pluriel`) ; variables nommées (`{n}`,
  `{numero}`, `{montant}`…).
- Mécanismes du site (un seul système : le dictionnaire) :
  - composants : `tf()` (navigateur, `useDictionary`) ou `await dict()` (serveur) ; métadonnées : `generateMetadata` + `dict()` ;
  - tableaux déclarés hors composant (menus, onglets) : `msg('clé', 'texte')`, affichés par `tm()` ;
  - fonctions hors composant (mise en forme des prix, messages d'envoi de fichiers, validations) : `ct()` lit le
    **dictionnaire courant** (`lib/content/current.ts`, mis à jour par `dict()` et `useDictionary()`) ;
  - tables de libellés du code (statuts, options) : `dictRecord(clé, TABLE)` / `dictLabels(clé, TABLE)` / `dictArray` —
    proxys qui lisent la liste du dictionnaire à chaque accès (les écrans existants gardent `TABLE[valeur]`).
- Repère `// @dictionnaire <clé>` au-dessus d'une table de valeurs par défaut (le texte du code reste le repli) ;
  `// rien-en-dur: <raison>` pour une exception justifiée.

## 17. Listes d'options servies par l'API
- `content.registry.listes.ts` : formats, publics, niveaux, langues (Formation) ; états, affichage du prix, services
  (Équipement) ; types et situations (Financement) + avertissement des simulations ; unité du prix (Immobilier) ;
  spécialités et langues (Emploi) ; matériaux et teintiers (Laboratoires) ; délai, local, unité des tarifs (Aménagement /
  Travaux) ; types de compte ; et les listes affichées par le site seul (patientèle, motif, délai, local, nom court des
  cessions ; format court ; types de demande ; caractéristiques d'un local ; étapes du dépôt ; contenus d'un tag ; noms
  des dents ; motifs de crédits ; données d'une demande ; boutons et étapes courtes des bons de travail ; suggestions ;
  actions de devis ; problèmes de panier ; familles de tags).
- Mode `labels` (libellés et ordre ; valeurs fixées par l'API) pour toutes, sauf **types de compte** (`hideable` : un type
  masqué n'est plus proposé à l'inscription, l'API accepte toujours la valeur pour les comptes existants). Les types de
  travaux Lab et les autres catégories restent dans l'écran « Catégories » (taxonomie, lot 2).
- `listLabels()` rend désormais l'**ordre de l'admin** (puis les valeurs du code absentes) ; chaque `/meta` l'applique
  (cache rafraîchi par requête, 30 s au plus).

## 18. Historiques
- `project_events` et `supply_order_events` gagnent `message_key` + `message_vars` (migration `0046_rien_en_dur_4`) ; les
  phrases écrites en base deviennent des clés `historique.projet.*` / `historique.commande.*` (reprise `0047`, retour
  arrière `drizzle/rollback/0046-0047_rien_en_dur_4.down.sql`) ; l'API compose le texte à la lecture (`historyText`) :
  une modification vaut aussi pour l'historique passé. Une note saisie par l'équipe reste une donnée.
- Messages composés par l'API (confirmations, export CSV des inscrits, comparateur, reçu PDF, page de désinscription,
  notes de crédits, estimation de cession) : groupe « Messages et documents de l’API » (`content.registry.api.ts`).

## 19. Audit final « rien en dur »
- Site : `src/lib/content/__tests__/rien-en-dur.test.ts` (vitest, CI) — AST TypeScript de tout `src/` : texte JSX,
  attributs affichés, chaînes et gabarits affichés ; échec au premier texte en dur. Exceptions : fichiers listés avec leur
  raison, repères `rien-en-dur:`, données structurées JSON-LD (non affichées), jetons techniques. Contrôle négatif inclus.
- API : `tests/rien-en-dur-audit.test.ts` — mêmes règles sur `src/modules` (AppError, journaux, validations Zod et SQL
  ne sont pas des textes visibles ; catalogues éditables et modules de l'équipe listés).
- Admin : outil interne de l'équipe, hors audit (consigne).
- Limites connues : un mot isolé en minuscules sans accent dans une chaîne (« voir ») n'est pas détecté par l'heuristique ;
  les noms de marques (navigateurs, systèmes) et l'attribution des fonds de carte restent dans le code (justifié).
