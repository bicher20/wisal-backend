# PostGIS — stratégie de migration et recherche géographique

Décision de Marouane (17/12/2026) : PostGIS, pour faire de la recherche géographique une capacité centrale de Wisal (rayon, quartier, polygone dessiné, zone de la carte).

## 1. État constaté (inspection du 17/12/2026)

| Élément | Constat |
|---|---|
| PostgreSQL | **16** partout : développement local (Ubuntu 16.15), CI (`postgres:16-alpine`), déploiement (`postgres:16-alpine`). **Aucune base de production n'existe encore** (VPS non commandé). |
| ORM | Drizzle ORM 0.45 + drizzle-kit 0.31. Drizzle fournit un type `geometry` mais **pas `geography`** : on utilise un `customType` (lecture du format EWKB renvoyé par PostgreSQL). |
| Migrations | Migrateur Drizzle : fichiers SQL appliqués dans l'ordre du journal, une table `drizzle.__drizzle_migrations` (hash + date). **Pas de migration « down »** : les retours arrière sont des scripts SQL explicites dans `drizzle/rollback/`. |
| Coordonnées existantes | Une seule table : `listings` (`lat`, `lng` en `double precision`, position exacte saisie par l'annonceur ; l'API publique arrondit à ~500 m et masque tout pour Transfer). Écrites par `createListing` / `updateListing` (validation Zod Maroc : lat 20→36,5, lng −17,5→−0,9). Lues par `publicCard` et `getListingBySlug`. Aucune autre entité géographique pour l'instant. |
| Image PostGIS | `postgis/postgis:16-3.5-alpine` : même PostgreSQL 16, même base Alpine (musl) que `postgres:16-alpine` → même format de données **et mêmes règles de tri (collation)**. Ne jamais passer d'une image Alpine à une image Debian sur le même volume (collations différentes = index texte à reconstruire). |
| Environnement de test | PostGIS 3.4 installé dans l'environnement de développement (paquet `postgresql-16-postgis-3`) : la migration est testée ici sur une vraie base, puis en CI avec l'image `postgis/postgis:16-3.5-alpine`. |

## 2. Principes

1. **Aucune mise à jour de PostgreSQL** : on reste en 16 ; PostGIS est une extension ajoutée à la même version.
2. **Rien n'est supprimé** : `lat` et `lng` restent la source saisie et sont toujours renvoyés par l'API (contrats inchangés).
3. **Synchronisation garantie par la base** :
   - `location` (`geography(Point,4326)`, position exacte) et `location_public` (même point arrondi à la grille de 0,005°, ≈ 500 m) sont des **colonnes générées stockées** calculées depuis `lat`/`lng`. Toute écriture (API, script, SQL manuel, futur module) les met à jour : impossible de les désynchroniser. C'est plus sûr qu'un déclencheur, qui peut être contourné ou oublié.
   - `location_flag` (colonne générée) : `missing`, `invalid` (hors bornes −90/90, −180/180 → `location` reste vide), `outside_morocco` (point valide mais hors du cadre Maroc), `ok`.
   - `neighborhood_id` : calculé par un **déclencheur** (une colonne générée ne peut pas interroger une autre table) à chaque insertion ou changement de `lat`/`lng`. Un **second déclencheur sur `neighborhoods`** réaffecte les annonces de la zone touchée quand un quartier est créé, déplacé ou supprimé, même hors de l'admin (import OpenStreetMap, SQL). Filet de sécurité : **recalcul par lot** chaque nuit (3 h 30) et à la demande depuis l'admin.
   - Côté application : validation Zod des bornes (déjà en place) et messages d'erreur clairs.
4. **Anonymat préservé** : les recherches publiques (rayon, zone, polygone) portent sur `location_public`, le même point arrondi que celui affiché. Sinon, en déplaçant le bord d'une zone mètre par mètre, on pourrait retrouver l'adresse exacte. La position exacte ne sert qu'à l'affectation au quartier. Transfer (annonces anonymes) n'expose aucun filtre géographique.
5. **Séparation carte / base** : l'API renvoie des données ; le rendu (MapLibre, PMTiles) reste côté site.

## 3. Modèle

- `listings` : + `location`, `location_public`, `location_flag` (générées), `neighborhood_id` (→ `neighborhoods`, mise à `NULL` si le quartier est supprimé). Index **GiST** sur `location` et `location_public`, index B-tree sur `neighborhood_id`.
- `neighborhoods` : `id`, `city`, `slug` (unique par ville), `name_fr`, `name_ar`, `geom geometry(MultiPolygon,4326)` (un Polygon est converti en MultiPolygon), `source` (ex. `osm`, `manuel`), `created_at`, `updated_at`. Index GiST sur `geom`. Géométries invalides corrigées par `ST_MakeValid` puis refusées si toujours invalides ou vides.
- Affectation : `ST_Covers(geom, point)` (un point **sur la frontière** appartient au quartier) ; si deux quartiers se chevauchent ou partagent une frontière, le **plus petit** (surface) gagne, puis l'identifiant (résultat déterministe).
- Les contours réels des quartiers viendront d'OpenStreetMap (import séparé, attribution ODbL). Les tests utilisent des polygones simples inventés.

## 4. Recherche (API Immo, paramètres optionnels — sans eux, comportement inchangé)

| Recherche | Paramètres | Requête |
|---|---|---|
| Rayon | `nearLat`, `nearLng`, `radiusM` (200 m → 50 km) | `ST_DWithin(location_public, point::geography, radius)` |
| Quartier | `neighborhood` (slug, avec `city`) ou `neighborhoodId` | `neighborhood_id = …` |
| Zone de la carte | `bbox=minLng,minLat,maxLng,maxLat` (taille plafonnée) | `location_public && ST_MakeEnvelope(…, 4326)::geography` |
| Polygone dessiné | `polygon` (GeoJSON Polygon, ≤ 200 sommets, surface ≤ 2 500 km²) | `ST_Intersects(location_public, polygone::geography)` |
| Tri par distance | `sort=distance` (avec un rayon) | `location_public <-> point` |

Pagination, tris et filtres existants inchangés ; ces filtres se combinent avec eux. Points d'intérêt : interface `PoiProvider` prête, aucune donnée pour l'instant (renvoie une liste vide).

## 5. Retour arrière (Drizzle n'a pas de migration « down »)

Script `drizzle/rollback/0022-0024_postgis.down.sql` : supprime les déclencheurs (annonces et quartiers), les fonctions, les colonnes ajoutées, la table `neighborhoods`, puis la ligne correspondante de `drizzle.__drizzle_migrations`. L'extension PostGIS est conservée (sans effet si inutilisée) ; la supprimer est une étape séparée et explicite. `lat`/`lng` n'étant jamais modifiés, le retour arrière ne perd aucune coordonnée.

## 6. Procédure quand une vraie base existera (production)

1. **Sauvegarde vérifiée** : `wisal-sauvegarde` (dépôt wisal-deploy ; à l'époque `deploy/backup.sh`), puis restauration de l'archive dans une base temporaire et comparaison du nombre de lignes des tables principales. Ne rien faire tant que la restauration n'a pas réussi.
2. **Changement d'image** sur le même volume : `postgres:16-alpine` → `postgis/postgis:16-3.5-alpine` (même version majeure et même base Alpine). Arrêt de `api` et `worker`, redémarrage de `postgres` seul, contrôle `SELECT version()` et `SELECT count(*)` sur les tables principales.
3. **Migration** : le service de migration applique `CREATE EXTENSION IF NOT EXISTS postgis` puis les colonnes, index et déclencheur. L'utilisateur PostgreSQL de Wisal est propriétaire du serveur dans notre déploiement Docker, donc il a le droit de créer l'extension. Sur une base gérée (cloud), il faudrait le rôle équivalent ou demander l'activation à l'hébergeur.
4. **Contrôles** : `location_flag` par catégorie, comparaison `ST_X/ST_Y(location)` = `lng/lat`, `EXPLAIN ANALYZE` des recherches.
5. **Retour arrière** : script `drizzle/rollback/…`, puis si besoin retour à l'image `postgres:16-alpine` (possible uniquement après suppression de l'extension, sinon PostgreSQL ne démarre plus faute de bibliothèque PostGIS : d'où l'ordre script → `DROP EXTENSION postgis` → changement d'image).

## 7. Risques connus

- L'ajout d'une colonne générée stockée réécrit la table `listings` (verrou pendant quelques secondes pour quelques milliers d'annonces) : migration à lancer hors heures de pointe une fois en production.
- Les polygones en `geography` suivent la courbure terrestre (arêtes géodésiques) ; pour des quartiers urbains l'écart est négligeable (quelques centimètres).
- Image Alpine ↔ Debian : ne jamais changer de famille sur un volume existant (collation).
