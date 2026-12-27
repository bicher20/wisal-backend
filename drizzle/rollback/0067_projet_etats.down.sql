-- Retour arrière de 0067_projet_etats : retire les états « en cours » et « bloqué », les raisons de blocage, les montants prévus par étape, l'étape « Démarches et autorisations » et les dates de visite. Ces données sont PERDUES : les exporter avant.
-- L'API précédente fonctionne aussi avec cette base : ce script ne sert qu'à annuler un essai.
-- Drizzle n'a pas de migration « down » : script à lancer à la main, API et worker arrêtés, APRÈS une sauvegarde vérifiée.
--   W67=$(node -e "console.log(require('./drizzle/meta/_journal.json').entries.find(e=>e.tag.endsWith('_projet_etats')).when)")
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -v when_0067=$W67 -f drizzle/rollback/0067_projet_etats.down.sql
BEGIN;

-- Valable seulement si la migration 0067 est la DERNIÈRE appliquée (voir 0061). Refusé sinon ; dans ce cas, restaurer une sauvegarde.
SELECT set_config('wisal.retour_arriere', :'when_0067', true);
DO $garde$ BEGIN
  IF (SELECT max(created_at) FROM drizzle.__drizzle_migrations) IS DISTINCT FROM current_setting('wisal.retour_arriere')::bigint THEN
    RAISE EXCEPTION 'Retour arrière refusé : la migration 0067 n''est pas la dernière appliquée. Restaurez une sauvegarde.';
  END IF;
END $garde$;

DELETE FROM "cabinet_project_steps" WHERE "step" = 'formalities';
UPDATE "cabinet_project_steps" SET "mark" = NULL WHERE "mark" IN ('in_progress', 'blocked');
ALTER TABLE "cabinet_project_steps" DROP CONSTRAINT "cabinet_project_steps_step_ck", DROP CONSTRAINT "cabinet_project_steps_mark_ck";
ALTER TABLE "cabinet_project_steps" DROP COLUMN "marked_at", DROP COLUMN "block_motive", DROP COLUMN "block_reason", DROP COLUMN "planned_mad";
ALTER TABLE "cabinet_project_steps" ADD CONSTRAINT "cabinet_project_steps_step_ck" CHECK ("step" in ('preparation', 'local', 'finance', 'design', 'build', 'equip', 'team', 'opening')), ADD CONSTRAINT "cabinet_project_steps_mark_ck" CHECK ("mark" is null or "mark" in ('done', 'skipped'));
ALTER TABLE "cabinet_projects" DROP COLUMN "last_visit_at", DROP COLUMN "previous_visit_at";

DELETE FROM drizzle.__drizzle_migrations WHERE created_at = :'when_0067';
COMMIT;
