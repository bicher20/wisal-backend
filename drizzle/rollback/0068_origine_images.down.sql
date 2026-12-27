-- Retour arrière de 0068_origine_images : retire l'origine des images. PERTE : les origines corrigées par l'équipe ; les fichiers et les photos restent.
-- Attention : l'API précédente montre de nouveau les dessins des exemples comme des photos. Elle fonctionne aussi sans ce script.
-- Drizzle n'a pas de migration « down » : script à lancer à la main, API et worker arrêtés, APRÈS une sauvegarde vérifiée.
--   W68=$(node -e "console.log(require('./drizzle/meta/_journal.json').entries.find(e=>e.tag.endsWith('_origine_images')).when)")
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -v when_0068=$W68 -f drizzle/rollback/0068_origine_images.down.sql
BEGIN;

-- Valable seulement si la migration 0068 est la DERNIÈRE appliquée (voir 0061). Refusé sinon ; dans ce cas, restaurer une sauvegarde.
SELECT set_config('wisal.retour_arriere', :'when_0068', true);
DO $garde$ BEGIN
  IF (SELECT max(created_at) FROM drizzle.__drizzle_migrations) IS DISTINCT FROM current_setting('wisal.retour_arriere')::bigint THEN
    RAISE EXCEPTION 'Retour arrière refusé : la migration 0068 n''est pas la dernière appliquée. Restaurez une sauvegarde.';
  END IF;
END $garde$;

ALTER TABLE "listing_photos" DROP COLUMN IF EXISTS "origine";
ALTER TABLE "product_photos" DROP COLUMN IF EXISTS "origine";
ALTER TABLE "supply_product_images" DROP COLUMN IF EXISTS "origine";
ALTER TABLE "pro_photos" DROP COLUMN IF EXISTS "origine";
ALTER TABLE "lab_profile_photos" DROP COLUMN IF EXISTS "origine";
ALTER TABLE "inspirations" DROP COLUMN IF EXISTS "origine";
DROP TYPE IF EXISTS "public"."photo_origine";

DELETE FROM drizzle.__drizzle_migrations WHERE created_at = :'when_0068';
COMMIT;
