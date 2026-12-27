-- Retour arrière de 0064_accord_repreneur : retire la preuve d’accord des repreneurs. Ces dates sont PERDUES : les exporter avant.
-- L'API précédente fonctionne aussi avec cette base : ce script ne sert qu'à annuler un essai.
-- Drizzle n'a pas de migration « down » : script à lancer à la main, API et worker arrêtés, APRÈS une sauvegarde vérifiée.
--   W64=$(node -e "console.log(require('./drizzle/meta/_journal.json').entries.find(e=>e.tag.endsWith('_accord_repreneur')).when)")
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -v when_0064=$W64 -f drizzle/rollback/0064_accord_repreneur.down.sql
BEGIN;

-- Valable seulement si la migration 0064 est la DERNIÈRE appliquée (voir 0061). Refusé sinon ; dans ce cas, restaurer une sauvegarde.
SELECT set_config('wisal.retour_arriere', :'when_0064', true);
DO $garde$ BEGIN
  IF (SELECT max(created_at) FROM drizzle.__drizzle_migrations) IS DISTINCT FROM current_setting('wisal.retour_arriere')::bigint THEN
    RAISE EXCEPTION 'Retour arrière refusé : la migration 0064 n''est pas la dernière appliquée. Restaurez une sauvegarde.';
  END IF;
END $garde$;

ALTER TABLE "access_requests" DROP COLUMN "share_consent_at", DROP COLUMN "share_consent_version", DROP COLUMN "share_withdrawn_at";

DELETE FROM drizzle.__drizzle_migrations WHERE created_at = :'when_0064';
COMMIT;
