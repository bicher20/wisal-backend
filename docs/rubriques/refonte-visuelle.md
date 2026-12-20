# Refonte visuelle (20/12/2026) — ce qui change côté API

Maquettes validées par Marouane (piste A + emprunts B). Le détail du design est dans `wisal-front/docs/decisions-front.md`.

## Blocs du CMS (`src/modules/cms/cms.schema.ts`)
Champs ajoutés, tous facultatifs avec valeur par défaut (les pages existantes restent valides) :
- `hero.links` : raccourcis en pastilles sous la recherche (6 au plus, `{ label, href }`, mêmes règles de lien que les boutons). `hero.tiles` garde sa valeur ; avec la recherche, ces rubriques deviennent les choix de « Je cherche ».
- `cta.image` (clé de la médiathèque) et `cta.tone` (`soft` par défaut, `navy` = bandeau marine avec image).
- `listings.text` (phrase sous le titre) et `listings.featured` (seulement les annonces « À la une », en grandes photos).
- `rubric_grid.text` (phrase sous le titre).

## Compteurs de la grille des rubriques
`GET /api/seo/counts` (public, `Cache-Control: public, max-age=300`) → `{ counts: { immo, transfer, career, equip, academy, design, build, supply, campus, lab, media } }` : contenus visibles avec les règles des listes publiques (annonces publiées non expirées, produits publiés, formations publiées, professionnels publiés, produits Fournitures actifs, événements Campus à venir, laboratoires publiés, articles et guides publiés). Pas de compteur Financement (service). Aucune donnée personnelle. Tests : `tests/refonte-visuelle.test.ts`.

## Accueil (migration `0052_refonte_accueil`)
Nouvel accueil composé de blocs (textes modifiables dans l'admin) ; appliqué seulement si la page « accueil » est encore celle livrée (comparaison exacte des blocs) : si l'équipe l'a déjà modifiée, rien ne change. Retour arrière : `drizzle/rollback/0052_refonte_accueil.down.sql`.

## Dictionnaire
Clés ajoutées au registre généré (`content.registry.site.ts`) : `site.accueil.*` (« Je cherche », « Rechercher », libellés des compteurs au singulier et au pluriel), `site.commun.facultatif`, `site.immo.ajouter_aux_favoris`, `site.immo.retirer_des_favoris` ; `site.commun.chercher` retirée (bouton remplacé par « Rechercher »).

## e2e
Recherche des champs par libellé : tolère « (facultatif) » et l'ancien astérisque (même normalisation qu'avant pour `*`). `e2e-supply` attend la stabilisation du formulaire de commande hydraté avant de cliquer.
