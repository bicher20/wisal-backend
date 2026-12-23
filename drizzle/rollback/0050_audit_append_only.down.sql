-- Retour arrière de 0050_audit_append_only : retire le verrou « ajout seul » du journal d'audit (aucune donnée touchée).
-- Drizzle n'a pas de migration « down » : script à lancer à la main, APRÈS une sauvegarde vérifiée.
--   W50=$(node -e "console.log(require('./drizzle/meta/_journal.json').entries.find(e=>e.tag.endsWith('_audit_append_only')).when)")
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -v when_0050=$W50 -f drizzle/rollback/0050_audit_append_only.down.sql
BEGIN;

-- Valable seulement si la migration 0050 est la DERNIÈRE appliquée : Drizzle ne rejoue jamais une migration plus ancienne que
-- la dernière de son journal. Refusé sinon ; dans ce cas, restaurer une sauvegarde complète (docs/09-deploiement.md).
SELECT set_config('wisal.retour_arriere', :'when_0050', true);
DO $garde$ BEGIN
  IF (SELECT max(created_at) FROM drizzle.__drizzle_migrations) IS DISTINCT FROM current_setting('wisal.retour_arriere')::bigint THEN
    RAISE EXCEPTION 'Retour arrière refusé : la migration 0050 n''est pas la dernière appliquée. Restaurez une sauvegarde.';
  END IF;
END $garde$;

DROP TRIGGER IF EXISTS audit_logs_append_only ON audit_logs;
DROP FUNCTION IF EXISTS audit_logs_append_only();

DELETE FROM drizzle.__drizzle_migrations WHERE created_at = :'when_0050';
COMMIT;
