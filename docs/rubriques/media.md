# Wisal Media — décisions (17/12/2026)

Wisal Media : actualités, articles et guides du dentaire au Maroc, et moteur SEO/GEO du site (contenus qui renvoient vers Immo, Transfer, Finance, Equip).

## Réutilisation du CMS (décision structurante)
Le CMS existant gère déjà les types `article` et `guide`, les blocs (texte riche nettoyé, FAQ, cartes, appel à l'action, image…), le SEO par page, la **publication programmée** (tâche `cms-publish` du worker), l'historique de 30 versions avec retour arrière, le téléversement d'images (sharp → WebP) et l'aperçu des brouillons pour les rédacteurs.
**On ne crée donc pas de second système de contenu.** Wisal Media ajoute seulement :
- `media_categories` : rubriques éditoriales réglables (Actualités, S'installer, Gestion du cabinet, Équipement, Formation, Réglementation par défaut) ;
- `media_article_meta` (une ligne par article/guide du CMS) : rubrique, mots-clés (12 max, minuscules, dédoublonnés), **sources** citées (https uniquement), mise en avant.
Le texte de l'article se rédige dans l'éditeur du CMS ; les métadonnées Media se règlent à côté (`PUT /api/admin/media/articles/:id/meta`). Mêmes droits que le CMS (`can_edit_content`, double authentification obligatoire pour l'équipe).

## Adresses
- Article : `/media/<slug>` ; guide : `/media/guides/<slug>` ; rubrique : `/media/categorie/<slug>` ; flux RSS : `/media/rss.xml`.
- Les adresses `guides`, `categorie`, `recherche` et `rss` sont réservées dans le CMS (refusées à la création).
- Le plan du site global (`GET /api/cms/sitemap`) utilise ces adresses (avant : `/blog/…` et `/guides/…`, jamais construites) et inclut les rubriques non vides ; `GET /api/media/sitemap` donne le sous-ensemble Media.

## API publique (`/api/media`)
| Méthode | Adresse | Rôle |
|---|---|---|
| GET | `/categories` | Rubriques avec nombre d'articles publiés |
| GET | `/categories/:slug` | Une rubrique |
| GET | `/articles?type=article\|guide\|all&category=&tag=&q=&featured=&page=&perPage=` | Liste paginée ; `q` = recherche plein texte française (titre, chapô, contenu) + titre partiel + mot-clé exact |
| GET | `/articles/:type/:slug` | Article publié : blocs, auteur (« Rédaction Wisal » par défaut), rubrique, mots-clés, sources, **FAQ extraite** (pour FAQPage), temps de lecture (220 mots/min), 3 articles liés |
| GET | `/sitemap` | Plan du site Media |

Rédaction (`/api/admin/media`) : rubriques (liste avec compteurs, création, modification, suppression — les articles restent publiés sans rubrique) ; métadonnées d'un article (`GET`/`PUT /articles/:pageId/meta`, refusé pour une page qui n'est ni article ni guide).

**Articles liés** : même rubrique d'abord (+2), puis mots-clés communs (+1 chacun), puis les plus récents.
Brouillons, contenus programmés et archivés : jamais visibles publiquement (liste, recherche, détail, plan du site).

## Site
- `/media` : à la une, liste paginée, filtres par rubrique, recherche ; `/media/categorie/[slug]` ; `/media/[slug]` et `/media/guides/[slug]` : lecture confortable (colonne ~68 caractères), fil d'Ariane, auteur, date, temps de lecture, sources, FAQ, partage, articles liés, inscription à la newsletter (module existant, double opt-in), appels à l'action vers les rubriques.
- Données structurées : `NewsArticle` (article) / `Article` (guide) avec auteur, dates, image, éditeur ; `BreadcrumbList` ; `FAQPage` si le contenu a une FAQ ; balises canoniques et Open Graph ; HTML propre et sémantique (lisible par les moteurs génératifs).

## Benchmark (résumé)
- **Médias dentaires spécialisés** (Le Fil Dentaire, L'Information Dentaire, Dentalespace) : rubriques thématiques, page auteur, « tous les articles » paginé, mise en avant d'un article principal. Repris : rubriques + à la une + pagination.
- **Santé grand public** (Doctissimo) : guides evergreen structurés avec sommaire, FAQ et liens internes forts. Repris : guides + FAQ + cartes de liens vers les rubriques Wisal.
- **Presse marocaine** (Médias24, Hespress) : date et rubrique très visibles, articles liés en fin d'article, partage WhatsApp mis en avant. Repris : date/rubrique en tête, 3 articles liés, partage WhatsApp, LinkedIn, copie du lien.
- **Google — données structurées Article** : https://developers.google.com/search/docs/data-types/article (auteur, dates, image recommandés).

## Contenu de démonstration
`npm run seed:media` (refusé en production) : 1 guide (« Ouvrir son cabinet dentaire au Maroc ») et 2 articles rédigés pour Wisal, **sans chiffres ni références inventés**, couvertures générées, marqués « exemple » (retirés par « Supprimer les exemples »). À remplacer/valider par la rédaction avant la mise en ligne.
