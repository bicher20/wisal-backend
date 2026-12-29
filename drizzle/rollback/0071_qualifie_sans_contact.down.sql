-- Retour arrière de 0071_qualifie_sans_contact : « Qualifié » vaut de nouveau un premier contact.
-- L'API précédente fonctionne aussi avec cette base : ce script ne sert qu'à annuler un essai.
-- Drizzle n'a pas de migration « down » : script à lancer à la main, API et worker arrêtés, APRÈS une sauvegarde vérifiée.
--   W71=$(node -e "console.log(require('./drizzle/meta/_journal.json').entries.find(e=>e.tag.endsWith('_qualifie_sans_contact')).when)")
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -v when_0071=$W71 -f drizzle/rollback/0071_qualifie_sans_contact.down.sql
BEGIN;

-- Valable seulement si la migration 0071 est la DERNIÈRE appliquée (voir 0061). Refusé sinon ; dans ce cas, restaurer une sauvegarde.
SELECT set_config('wisal.retour_arriere', :'when_0071', true);
DO $garde$ BEGIN
  IF (SELECT max(created_at) FROM drizzle.__drizzle_migrations) IS DISTINCT FROM current_setting('wisal.retour_arriere')::bigint THEN
    RAISE EXCEPTION 'Retour arrière refusé : la migration 0071 n''est pas la dernière appliquée. Restaurez une sauvegarde.';
  END IF;
END $garde$;

UPDATE "lead_stages" SET "counts_as_contact" = true WHERE "key" = 'qualified';

DELETE FROM drizzle.__drizzle_migrations WHERE created_at = :'when_0071';
COMMIT;
