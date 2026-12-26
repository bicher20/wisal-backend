-- Retour arrière de 0065_projet_cabinet : retire les projets de cabinet, les rappels et priorités du CRM et le choix d’un devis. Ces données sont PERDUES : les exporter avant. Les demandes, elles, restent.
-- L'API précédente fonctionne aussi avec cette base : ce script ne sert qu'à annuler un essai.
-- Drizzle n'a pas de migration « down » : script à lancer à la main, API et worker arrêtés, APRÈS une sauvegarde vérifiée.
--   W65=$(node -e "console.log(require('./drizzle/meta/_journal.json').entries.find(e=>e.tag.endsWith('_projet_cabinet')).when)")
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -v when_0065=$W65 -f drizzle/rollback/0065_projet_cabinet.down.sql
BEGIN;

-- Valable seulement si la migration 0065 est la DERNIÈRE appliquée (voir 0061). Refusé sinon ; dans ce cas, restaurer une sauvegarde.
SELECT set_config('wisal.retour_arriere', :'when_0065', true);
DO $garde$ BEGIN
  IF (SELECT max(created_at) FROM drizzle.__drizzle_migrations) IS DISTINCT FROM current_setting('wisal.retour_arriere')::bigint THEN
    RAISE EXCEPTION 'Retour arrière refusé : la migration 0065 n''est pas la dernière appliquée. Restaurez une sauvegarde.';
  END IF;
END $garde$;

ALTER TABLE "project_requests" DROP COLUMN "chosen_forward_id", DROP COLUMN "chosen_at";
ALTER TABLE "leads" DROP COLUMN "cabinet_project_id", DROP COLUMN "follow_up_at", DROP COLUMN "follow_up_note", DROP COLUMN "follow_up_notified_at", DROP COLUMN "priority";
DROP TABLE "cabinet_project_events", "cabinet_project_items", "cabinet_project_steps", "cabinet_projects";

DELETE FROM drizzle.__drizzle_migrations WHERE created_at = :'when_0065';
COMMIT;
