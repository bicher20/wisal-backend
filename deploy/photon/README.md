# Photon — géocodage auto-hébergé (recherche d'adresse)

Photon ([komoot/photon](https://github.com/komoot/photon)) cherche dans les données OpenStreetMap du Maroc. Il tourne dans un conteneur **interne** (aucun port publié) : seule l'API Wisal l'interroge (`PHOTON_URL=http://photon:2322`).

Tant que Photon n'est pas démarré, l'API répond `503 GEOCODER_UNAVAILABLE` à la recherche d'adresse et le site propose de **placer le repère sur la carte** : rien n'est bloqué.

## 1. Choisir la source des données

Deux voies officielles, à confirmer **sur le serveur** :

| Voie | Principe | Avantages | Limites |
|---|---|---|---|
| **A. Extrait GraphHopper (recommandé pour démarrer)** | Fichiers prêts à l'emploi publiés chaque semaine sur `https://download1.graphhopper.com/public/` (planète, continents, certains pays) | Rapide, pas de Nominatim à installer | Vérifier qu'un extrait **Maroc** (ou Afrique) existe pour la version de Photon épinglée ; noms fournis en anglais, allemand, français et langue locale — **l'arabe n'est pas garanti** |
| **B. Import depuis Nominatim** | Nominatim importe l'extrait OSM du Maroc (Geofabrik), puis `photon import` | Choix des langues (`-languages fr,ar,en`), mises à jour continues possibles | Nominatim à installer (PostgreSQL + PostGIS + osm2pgsql), plus de temps et de disque |

Sur le serveur, lister ce qui existe pour l'Afrique (le site refuse les robots, ouvrir dans un navigateur ou avec `curl`) :

```bash
curl -s https://download1.graphhopper.com/public/africa/ | grep -io 'morocco[^"]*' | sort -u
```

Les fichiers `photon-dump-*.jsonl.zst` (format JSON, plus petits) s'importent avec la version de Photon correspondante ; les `photon-db-*.tar.bz2` sont des bases prêtes. Utiliser **la même version** de Photon que celle de l'extrait (Photon ≥ 0.7.3 refuse une base d'un autre moteur).

## 2. Importer (voie A, extrait JSON)

```bash
cd /opt/wisal/wisal-backend
export PHOTON_VERSION=1.3.0             # = version de l'extrait téléchargé
docker compose -f deploy/docker-compose.yml --profile geocoding build photon

# Téléchargement (nom exact à relever à l'étape 1)
mkdir -p /srv/wisal/photon-import && cd /srv/wisal/photon-import
curl -fLO https://download1.graphhopper.com/public/africa/morocco/<fichier>.jsonl.zst

# Import dans le volume photondata (le service doit être arrêté)
docker compose -f /opt/wisal/wisal-backend/deploy/docker-compose.yml --profile geocoding run --rm -T \
  -v /srv/wisal/photon-import:/import:ro photon \
  sh -c 'zstd -dc /import/<fichier>.jsonl.zst | java $JAVA_OPTS -jar /opt/photon/photon.jar import -import-file - -data-dir /photon -country-codes ma -languages fr,en,ar'

docker compose -f /opt/wisal/wisal-backend/deploy/docker-compose.yml --profile geocoding up -d photon
docker compose -f /opt/wisal/wisal-backend/deploy/docker-compose.yml exec photon curl -s http://127.0.0.1:2322/status
```

Pour une base prête (`photon-db-*.tar.bz2`) : extraire dans le volume `photondata` (`tar -xjf … -C <volume>`), puis démarrer.

## 3. Importer (voie B, Nominatim)

1. Installer Nominatim (PostgreSQL 13+, PostGIS 3.2+, osm2pgsql 1.8+ ; [documentation](https://nominatim.org/release-docs/latest/admin/Installation/)) — de préférence sur une machine ou un conteneur temporaire, pas sur la base de Wisal.
2. Importer `morocco-latest.osm.pbf` (Geofabrik).
3. `java -jar photon.jar import -host <pg> -database nominatim -user <lecture> -data-dir /photon -languages fr,ar,en -country-codes ma` (mot de passe via fichier pgpass, jamais en clair dans une commande).
4. Mises à jour : `photon.jar update-init` puis `update` (ou le script `continuously_update_from_nominatim.sh` du projet) ; ne jamais exposer l'API de mise à jour.

## 4. Mesurer avant de fixer les ressources

Rien n'est mesuré à ce jour : **à mesurer sur le serveur** après import, puis ajuster `PHOTON_JAVA_OPTS` et `PHOTON_MEMORY_LIMIT` dans `.env` :

```bash
docker stats --no-stream wisal-photon-1          # mémoire et CPU au repos
du -sh /var/lib/docker/volumes/*photondata*      # taille de l'index
# Temps de réponse : 100 requêtes réelles
for q in Casablanca Maarif Agdal Gueliz Malabata; do curl -s -o /dev/null -w "%{time_total}\n" "http://127.0.0.1:2322/api?q=$q&limit=5"; done
```

Repères officiels (planète entière, **pas** le Maroc) : la base planète demande environ 95 Go de disque et Photon conseille 64 Go de RAM pour la planète ; un pays ne demande qu'une petite fraction, mais la valeur exacte se mesure. Valeurs de départ dans le compose : `-Xmx1g`, limite 2 Go.

## 5. Mise à jour régulière (mensuelle)

Extrait (voie A) — tâche cron mensuelle, sans coupure :
1. télécharger le nouvel extrait dans `/srv/wisal/photon-import/` (nom daté) ;
2. importer dans un **nouveau** volume (`photondata-AAAAMM`) avec un conteneur temporaire ;
3. lancer `scripts/geocoding-eval.ts` contre ce conteneur temporaire ; si le score baisse de plus de 5 points, garder l'ancien ;
4. basculer le volume du service, redémarrer, garder l'ancien volume un mois (retour arrière immédiat).

## 6. Valider la qualité (obligatoire avant la mise en production)

Depuis le dépôt cloné sur le serveur (Photon n'étant joignable que sur le réseau Docker interne) :

```bash
cd /opt/wisal/wisal-backend
NET=$(docker network ls --format '{{.Name}}' | grep -m1 'deploy_default')   # réseau du compose
docker run --rm --network "$NET" -v "$PWD":/app -w /app node:22-alpine \
  sh -c 'npm ci --ignore-scripts --silent && PHOTON_URL=http://photon:2322 npx tsx scripts/geocoding-eval.ts --min=80 --json=/app/geocoding-eval.json'
```

Le script teste 38 requêtes réelles sur Casablanca, Rabat, Marrakech et Tanger (villes, quartiers, rues, lieux connus, arabe, fautes de frappe, recherche inverse) et donne le pourcentage de résultats pertinents par ville et par catégorie. Joindre le rapport à la décision de mise en production. **Ne pas annoncer une couverture suffisante sans ce rapport.** Si le score est insuffisant : évaluer MapTiler (voir `docs/rubriques/geocoding.md`) — aucun usage payant sans accord de Marouane.

## Licence

Données © contributeurs OpenStreetMap, licence ODbL : l'attribution « © OpenStreetMap contributors » est renvoyée par l'API et doit rester visible près des résultats. Le stockage en cache et des coordonnées confirmées est permis par la licence.
