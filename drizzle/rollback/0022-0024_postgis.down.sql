-- Retour arrière des migrations 0022_postgis, 0023_postgis_neighborhood_trigger et 0024_postgis_neighborhood_sync.
-- Drizzle n'a pas de migration « down » : script à lancer à la main, APRÈS une sauvegarde vérifiée.
--   W22=$(node -e "console.log(require('./drizzle/meta/_journal.json').entries.find(e=>e.tag.endsWith('_postgis')).when)")
--   W23=$(node -e "console.log(require('./drizzle/meta/_journal.json').entries.find(e=>e.tag.endsWith('_postgis_neighborhood_trigger')).when)")
--   W24=$(node -e "console.log(require('./drizzle/meta/_journal.json').entries.find(e=>e.tag.endsWith('_postgis_neighborhood_sync')).when)")
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -v when_0022=$W22 -v when_0023=$W23 -v when_0024=$W24 -f drizzle/rollback/0022-0024_postgis.down.sql
-- lat et lng ne sont jamais modifiés par PostGIS : aucune coordonnée n'est perdue.
BEGIN;

DROP TRIGGER IF EXISTS neighborhoods_reassign_listings ON neighborhoods;
DROP FUNCTION IF EXISTS wisal_neighborhoods_reassign_listings();

DROP TRIGGER IF EXISTS listings_assign_neighborhood ON listings;
DROP FUNCTION IF EXISTS wisal_listings_assign_neighborhood();
DROP FUNCTION IF EXISTS wisal_neighborhood_for(double precision, double precision);

DROP INDEX IF EXISTS listings_location_gist;
DROP INDEX IF EXISTS listings_location_public_gist;
DROP INDEX IF EXISTS listings_neighborhood_idx;
ALTER TABLE listings DROP CONSTRAINT IF EXISTS listings_neighborhood_id_neighborhoods_id_fk;
ALTER TABLE listings DROP COLUMN IF EXISTS neighborhood_id;
ALTER TABLE listings DROP COLUMN IF EXISTS location_flag;
ALTER TABLE listings DROP COLUMN IF EXISTS location_public;
ALTER TABLE listings DROP COLUMN IF EXISTS location;
DROP TABLE IF EXISTS neighborhoods;

-- Oublier les trois migrations dans le journal Drizzle (repérées par leur date « when » du journal drizzle/meta/_journal.json).
DELETE FROM drizzle.__drizzle_migrations WHERE created_at IN (:'when_0022', :'when_0023', :'when_0024');

COMMIT;

-- L'extension est conservée (sans effet si inutilisée). Pour revenir à l'image postgres:16-alpine, la supprimer d'abord :
--   DROP EXTENSION IF EXISTS postgis;
