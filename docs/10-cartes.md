# 10 — Cartes et adresses : Google d'abord, bascule automatique

Décision du 17/12/2026 (Marouane) :

- **Google Maps JavaScript API + Places API (New)** sont utilisés en premier.
- **Bascule automatique à 80 %** du quota gratuit mensuel, SKU par SKU, vers la **pile hébergée par Wisal** :
  - carte vectorielle PMTiles servie par le serveur Wisal (MapLibre GL) ;
  - recherche d'adresses Photon (OpenStreetMap).
- **Sans clé Google**, la pile hébergée est utilisée automatiquement : c'est le cas en développement et tant que Marouane n'a pas fourni les clés.
- **Aucune coordonnée Google Places n'est enregistrée.** Seul le `place_id` est conservé.
- **La position d'une annonce est l'épingle confirmée par l'annonceur** (`location_source = 'pin_confirmed'`).
- **Attributions toujours visibles :** logo et mentions Google sur la carte Google, « © OpenStreetMap contributors » sur la carte hébergée et sur les résultats Photon.

## 1. Quotas gratuits Google (vérifiés le 17/12/2026)

Source : [Google Maps Platform — catégories de tarification](https://developers.google.com/maps/billing-and-pricing/pricing-categories). Voir aussi la [FAQ facturation](https://developers.google.com/maps/billing-and-pricing/faq) et la [présentation de la tarification](https://developers.google.com/maps/billing/overview/).

Depuis mars 2025, Google n'accorde plus de crédit global de 200 $. Il donne à la place un **nombre d'appels gratuits par mois et par SKU**, selon la catégorie :

| Catégorie | Appels gratuits / mois / SKU |
|---|---|
| Essentials | 10 000 |
| Pro | 5 000 |
| Enterprise | 1 000 |

SKU utilisés par Wisal, tous en catégorie **Essentials**, soit 10 000 appels gratuits chacun :

| SKU Google | Usage chez Wisal | Compteur Wisal | Bascule à 80 % |
|---|---|---|---|
| Dynamic Maps | chaque chargement de carte Google (/immo, détail d'annonce, publication) | `dynamic_maps` (signalé par le navigateur) | 8 000 |
| Autocomplete Requests | chaque frappe envoyée à l'autocomplétion | `autocomplete_requests` | 8 000 |
| Place Details Essentials | le lieu choisi dans la liste ; termine la session d'autocomplétion | `place_details_essentials` | 8 000 (arrêt net à 10 000) |
| Geocoding | recherche inverse, **désactivée par défaut** | `geocoding` | 8 000 |

Les plafonds et le seuil se règlent dans le paramètre `geo.providers` (`PUT /api/admin/geo/settings`). Si Google modifie ses quotas, il faut le mettre à jour.

Le masque de champs du détail de lieu est limité aux champs Essentials : `id`, `formattedAddress`, `addressComponents`, `location`, `viewport`, `types`. Ajouter `displayName` ou des avis ferait passer l'appel en catégorie Pro, avec un quota gratuit divisé par deux.

## 2. Fonctionnement

```
navigateur ──GET /api/geo/provider──► { map: google|selfhosted, geocoder: google|photon|none, google:{browserKey,mapId}|null, selfhosted:{tilesUrl,attribution} }
   │  carte Google chargée → POST /api/geo/usage {sku:'dynamic_maps'} (CSRF, 30/min/IP)
   │  saisie d'adresse → GET /api/geo/autocomplete?q&city&lang&sessionToken
   │  choix d'un lieu Google → GET /api/geo/place/:placeId?sessionToken   (position PROPOSÉE, storable:false)
   │  épingle déplacée → GET /api/geo/reverse?lat&lng                      (Photon ; Google seulement si GOOGLE_GEOCODING_ENABLED)
   ▼
API : geo.usage.ts (compteurs mensuels en base, table geo_usage, upsert atomique ; état mis en cache 30 s)
```

- **Mode `auto`** (par défaut) :
  - la carte utilise Google tant que `dynamic_maps` reste sous le seuil ;
  - les adresses utilisent Google tant que `autocomplete_requests` et `place_details_essentials` restent sous le seuil ;
  - sinon, c'est la pile hébergée jusqu'au mois suivant.
- **Remise à zéro mensuelle :** le compteur est indexé par mois calendaire UTC (`YYYY-MM`). Aucune tâche planifiée n'est nécessaire, le nouveau mois démarre à zéro.
- **Alerte de l'équipe :** une seule par SKU et par mois, au franchissement du seuil. Elle passe par le journal d'audit `geo.quota_threshold`, un courriel aux adresses de `leads.teamEmails` et le journal applicatif. À l'intégration du centre de notifications de l'équipe, elle devra passer par une catégorie dédiée.
- **Forçage par l'équipe :** `PUT /api/admin/geo/settings { mode: 'google'|'selfhosted'|'auto', thresholdPct, caps }`, réservé à `can_manage_settings` (super administrateur : ces plafonds engagent une dépense) et journalisé. `GET /api/admin/geo/usage` affiche l'usage du mois et les raisons du choix.
- **Pannes :** Google en panne (5xx, 429, délai dépassé, ou disjoncteur ouvert) ou clé refusée (403) déclenche un repli immédiat sur Photon. Le détail de lieu renvoie 503, et le site propose alors l'épingle manuelle.
- **Débits :** 60 requêtes de géocodage par minute et par IP, et 30 signaux d'affichage de carte par minute et par IP. Un abus du signal ne peut que faire basculer plus tôt vers la carte hébergée : le système échoue du côté sûr.

### Conditions Google respectées

- Aucun cache des réponses Google : elles sont servies en `Cache-Control: no-store` et ne passent pas par Redis.
- Les résultats Photon (OpenStreetMap) restent en cache, comme avant.
- `place_id` est la seule donnée Places conservée (colonne `listings.place_id`).
- Les coordonnées de l'annonce sont celles de l'épingle confirmée. L'API refuse `lat`/`lng` sans `locationConfirmed: true` (`400 LOCATION_NOT_CONFIRMED`), ainsi qu'un `placeId` envoyé sans épingle.
- Les annonces existantes ont `location_source = 'legacy'`.

## 3. Ce que Marouane doit configurer (Google Cloud Console)

Ne jamais écrire une clé dans le code, le dépôt ou une conversation. Elles vont uniquement dans le fichier d'environnement du serveur.

1. **Projet** « Wisal » avec un compte de facturation : Google l'exige, même pour l'usage gratuit.
2. **API à activer**, et seulement celles-ci :
   - Maps JavaScript API ;
   - Places API (New) ;
   - Geocoding API, uniquement si la recherche inverse Google est voulue (`GOOGLE_GEOCODING_ENABLED=true`). Sinon, la laisser désactivée.
3. **Clé navigateur** `GOOGLE_MAPS_BROWSER_KEY` :
   - restriction d'application : référents HTTP `https://wisal.ma/*`, `https://*.wisal.ma/*`, et `http://localhost:3000/*` pour le développement ;
   - restriction d'API : **Maps JavaScript API** uniquement.
   - Cette clé est publique par nature, elle est lue par le navigateur.
4. **Clé serveur** `GOOGLE_PLACES_API_KEY` :
   - restriction d'application : **adresse IP du serveur** Wisal ;
   - restriction d'API : **Places API (New)**, plus Geocoding API si elle est activée.
   - Elle n'est jamais envoyée au navigateur.
5. **Map ID** (facultatif) `GOOGLE_MAPS_MAP_ID` : un style de carte « vector » pour les marqueurs avancés.
6. **Alerte de budget** (Facturation → Budgets et alertes) : un budget de 1 MAD avec des alertes à 50 %, 90 % et 100 %. La bascule à 80 % évite normalement tout dépassement ; cette alerte est le filet de sécurité.
7. **Quotas d'API** (facultatif, recommandé) : dans « Quotas et limites du système » de chaque API, plafonner les requêtes par jour (par exemple 320 par jour pour Autocomplete) pour garantir qu'aucun mois ne dépasse le gratuit, même en cas d'erreur.

## 4. Carte hébergée (repli) — serveur

Les scripts sont dans le dépôt **wisal-deploy**, dossier `maps/` (déplacés le 21/12/2026). Leurs versions et empreintes sont figées dans `maps/versions.env` de ce dépôt.

| Étape | Commande |
|---|---|
| Construire l'extrait Maroc (Tanger → Lagouira, zoom 15) depuis le build Protomaps quotidien, par requêtes Range | `maps/build-morocco.sh` |
| Valider le fichier (en-tête, emprise, tuiles témoins) | `maps/validate.sh` |
| Revenir à la version précédente | `maps/rollback.sh` |
| Mise à jour mensuelle | `maps/update.cron` (ou le timer systemd de `maps/systemd/`) |
| Audit du serveur de tuiles | `maps/audit-server.sh` |

Caddy sert `tiles.<domaine>` (bloc `tuiles` du `Caddyfile`) :

- prise en charge des requêtes Range, qui est native ;
- `application/octet-stream` pour les `.pmtiles` ;
- fichiers versionnés immuables ; pointeurs `style.json` et `current.pmtiles` en cache 5 minutes ;
- fichiers de travail jamais servis.

Côté API : `TILES_PUBLIC_URL=https://tiles.<domaine>/current.pmtiles`. Côté site : `NEXT_PUBLIC_TILES_URL`.

### Photon (géocodage de repli)

```sh
docker compose --profile fallback up -d photon   # alias historique : --profile geocoding
```

Ajouter ensuite `PHOTON_URL=http://photon:2322` dans l'environnement de l'API. L'image, l'import des données Maroc et la mémoire sont décrits dans `photon/README.md` (dépôt wisal-deploy) et `docs/rubriques/geocoding.md`.

### Développement sans clé Google

Le fichier synthétique `synthetic.pmtiles` (380 Ko) est servi avec prise en charge des requêtes Range :

```sh
node /home/claude/swarm/maps/server.mjs   # http://localhost:8787/synthetic.pmtiles
```

Il faut ensuite définir `NEXT_PUBLIC_TILES_URL=http://localhost:8787/synthetic.pmtiles` côté site.

## 5. Choix structurants

- **Abstraction de fournisseur obligatoire.**
  - Côté serveur, le choix entre `GooglePlacesProvider` et `PhotonProvider` est fait par `geocoding.service` (src/modules/geo/geocoding.service.ts) selon `providerState`.
  - Côté site, le choix entre `GoogleMapsProvider` et `SelfHostedProvider` est fait à l'exécution à partir de `/api/geo/provider`.
- **Compteur en PostgreSQL** (table `geo_usage`) plutôt qu'en Redis seul : il est durable et transactionnel, et une seule requête d'upsert suffit par appel. L'état calculé est gardé 30 s en mémoire.
- **Pas d'autocomplétion Google côté navigateur** (widget Places) : tout passe par l'API Wisal. Ainsi la clé serveur reste secrète, le comptage est exact et la bascule est immédiate.

## 6. Points d'intégration

- Migration renumérotée `drizzle/0027_maps.sql` à l'intégration (18/12/2026) ; elle marque « legacy » les positions existantes.
- Le site doit envoyer `locationConfirmed: true` avec `lat`/`lng`, et `placeId` quand le lieu vient de Google.
