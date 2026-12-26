-- Retour arrière de 0062_index_structure_ville : retire trois index de lecture. Aucune donnée perdue.
-- L'API précédente fonctionne aussi avec cette base : ce script ne sert qu'à annuler un essai.
-- Drizzle n'a pas de migration « down » : script à lancer à la main, API et worker arrêtés, APRÈS une sauvegarde vérifiée.
--   W62=$(node -e "console.log(require('./drizzle/meta/_journal.json').entries.find(e=>e.tag.endsWith('_index_structure_ville')).when)")
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -v when_0062=$W62 -f drizzle/rollback/0062_index_structure_ville.down.sql
BEGIN;

-- Valable seulement si la migration 0062 est la DERNIÈRE appliquée (voir 0061). Refusé sinon ; dans ce cas, restaurer une sauvegarde.
SELECT set_config('wisal.retour_arriere', :'when_0062', true);
DO $garde$ BEGIN
  IF (SELECT max(created_at) FROM drizzle.__drizzle_migrations) IS DISTINCT FROM current_setting('wisal.retour_arriere')::bigint THEN
    RAISE EXCEPTION 'Retour arrière refusé : la migration 0062 n''est pas la dernière appliquée. Restaurez une sauvegarde.';
  END IF;
END $garde$;

DROP INDEX "outbox_payload_gin";
DROP INDEX "listings_ville_idx";
DROP INDEX "memberships_organization_idx";

DELETE FROM drizzle.__drizzle_migrations WHERE created_at = :'when_0062';
COMMIT;
