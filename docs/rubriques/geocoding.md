# Géocodage — recherche d'adresse et autocomplétion (décision du 17/12/2026)

**Décision de Marouane : Photon auto-hébergé** sur les données OpenStreetMap du Maroc, derrière une interface indépendante du fournisseur, MapTiler en repli **désactivé** (aucun usage payant sans son accord), Google écarté par défaut (restrictions sur le stockage durable des coordonnées).

## Ce qui est construit

### API (`src/modules/geo/`)
- `geo.types.ts` : contrat `GeocodingProvider` (`search`, `reverse`, `status`) et résultat normalisé `GeocodingResult` (`label`, `name`, `components` pays/région/ville/quartier/rue/numéro/code postal, `lat`, `lng`, `precision`, `bbox`, `source`, `sourceId`). L'application ne voit jamais le format Photon.
- `photon.provider.ts` : client HTTP Photon — filtre pays `countrycode=MA` (et refiltrage défensif des résultats), orientation vers la ville choisie ou la position de la carte (`lat`/`lon`/`zoom`/`location_bias_scale`), langue envoyée seulement si elle a été importée (`GEOCODER_LANGUAGES`), délai court (`GEOCODER_TIMEOUT_MS`, 2,5 s), **disjoncteur** (5 échecs → pause de 30 s sans appeler Photon).
- `maptiler.provider.ts` : emplacement réservé, refuse toute requête tant que Marouane n'a pas validé (coût + conditions de stockage).
- `geo.normalize.ts` : nettoyage des saisies (caractères de contrôle et de direction, tatweel, signes diacritiques arabes, espaces) ; clé de cache canonique (sans accents latins, variantes d'alif/ya/ta marbouta unifiées).
- `geo.cache.ts` : cache Redis 7 jours (réponses vides : 1 h) ; une panne Redis n'empêche jamais la recherche. Autorisé par la licence ODbL d'OpenStreetMap.
- `geo.metrics.ts` : appels, taux d'erreur, de cache et de réponses vides, histogramme de latence ; chaque appel est journalisé (`géocodage` / `géocodage en échec`).
- Routes :
  - `GET /api/geo/search?q=&city=&lang=fr|ar|en&limit=1..8&lat=&lng=` → `{ items: GeocodingResult[], attribution }` ; 3 caractères minimum (`400 QUERY_TOO_SHORT`).
  - `GET /api/geo/reverse?lat=&lng=&lang=` → idem ; position hors du Maroc refusée (`400 OUTSIDE_MOROCCO`).
  - Géocodeur absent, en panne, trop lent ou désactivé → `503 GEOCODER_UNAVAILABLE` avec un message invitant à placer le repère sur la carte.
  - `GET /api/admin/geo/metrics` (équipe Wisal) → état du fournisseur, disjoncteur, indicateurs.
  - Limite : 60 requêtes par minute et par IP (`geoLimiter`).
- Variables : `GEOCODER_PROVIDER` (photon | maptiler | none), `PHOTON_URL`, `GEOCODER_TIMEOUT_MS`, `GEOCODER_CACHE_TTL_S`, `GEOCODER_LANGUAGES`.

### Déploiement
- Service `photon` dans `docker-compose.yml` (à l'époque dans `deploy/` ; aujourd'hui dépôt wisal-deploy, `dokploy/docker-compose.yml`, profil `secours`) (profil `geocoding`, **aucun port publié**, volume `photondata`, healthcheck `/status`, limite mémoire réglable). Image construite depuis le jar officiel (aucune image Docker officielle n'existe), version épinglée `PHOTON_VERSION=1.3.0`.
- Procédure d'import, de mesure, de mise à jour mensuelle et de validation : `photon/README.md` du dépôt wisal-deploy.

### Site (`wisal-front/src/components/geo/`, `src/lib/geo/`)
- `LocationPicker` : ville → quartier (liste issue de l'API des quartiers PostGIS quand elle existera, sinon saisie libre — drapeau `neighborhoodsEndpoint`) → adresse en autocomplétion (attente 250 ms, annulation des requêtes dépassées, 3 caractères minimum, combobox accessible au clavier) → **repère déplaçable sur la carte** → bouton explicite « Confirmer la position ». Les coordonnées ne sont transmises au formulaire qu'après confirmation ; le placement manuel reste toujours possible, même si la recherche d'adresse échoue.
- La carte passe par un petit adaptateur (`PinMap`) : aujourd'hui Leaflet (déjà utilisé sur le site), demain MapLibre sans changer le composant.

## Recherches (sources)
- Photon : Java 21 minimum depuis la 1.0 (moteur OpenSearch), dernière version publiée 1.3.0 au moment de la recherche ; commandes `import`, `update-init`, `update`, `serve` ; écoute par défaut sur 2322 — [README](https://github.com/komoot/photon), [publications](https://github.com/komoot/photon/releases), [usage](https://github.com/komoot/photon/blob/master/docs/usage.md).
- API Photon : `/api` (`q`, `lat`, `lon`, `zoom`, `location_bias_scale`, `bbox`, `countrycode`, `layer`, `limit`, `lang`), `/reverse` (`lat`, `lon`, `radius`), `/status` — [docs/api-v1.md](https://github.com/komoot/photon/blob/master/docs/api-v1.md).
- Extraits : GraphHopper publie chaque semaine des fichiers pour la planète, les continents et certains pays sur `download1.graphhopper.com/public/<continent>/<pays>/` (anciens chemins par code pays abandonnés) ; dumps JSON `photon-dump-*.jsonl.zst` plus petits que les bases `photon-db-*.tar.bz2` ; seuls les extraits de la dernière version sont garantis à jour — [annonce 2025](https://nominatim.org/2025/08/13/photon-exports-renewed.html), [annonce 2020](https://nominatim.org/2020/10/21/photon-country-extracts.html). **Disponibilité d'un extrait Maroc : à vérifier sur le serveur** (le site de téléchargement est inaccessible depuis l'environnement de développement).
- Langues des dumps : anglais, allemand, français et langue locale ; l'arabe n'est donc **pas garanti** dans un extrait — l'import via Nominatim permet `-languages fr,ar,en`.
- Ressources : planète ≈ 95 Go de disque, 64 Go de RAM conseillés (planète) ; aucune valeur publiée pour un pays → **à mesurer sur le serveur**. Nominatim : PostgreSQL 13+, PostGIS 3.2+, osm2pgsql 1.8+, 2 Go de RAM minimum — [installation Nominatim](https://nominatim.org/release-docs/latest/admin/Installation/).
- Images Docker : uniquement communautaires (non officielles) ; d'où l'image construite depuis le jar officiel.

## À faire sur le serveur (non vérifiable ici)
1. Vérifier l'existence d'un extrait Maroc pour la version de Photon épinglée (sinon voie Nominatim).
2. Importer, puis **mesurer** RAM, CPU, disque et temps de réponse ; ajuster `PHOTON_JAVA_OPTS` / `PHOTON_MEMORY_LIMIT`.
3. Lancer `scripts/geocoding-eval.ts` (38 requêtes réelles sur les 4 villes) et joindre le rapport : **aucune affirmation de couverture suffisante sans ce rapport**.
4. Si la couverture est insuffisante : comparer MapTiler sur les mêmes requêtes et vérifier ses conditions de stockage des résultats ; décision et coût soumis à Marouane.

## Questions ouvertes
- Arabe : si l'extrait ne contient pas les noms arabes, passer par Nominatim (plus lourd) ou accepter la recherche en arabe sur le seul nom local ?
- Périmètre : Maroc seul (Sahara inclus dans l'emprise de contrôle des coordonnées) — à confirmer.
