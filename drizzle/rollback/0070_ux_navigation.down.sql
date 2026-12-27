-- Retour arrière de 0070_ux_navigation : remet les boutons et les phrases d'avant, et retire la page « Qui sommes-nous » si personne ne l'a modifiée.
-- L'API précédente fonctionne aussi avec cette base : ce script ne sert qu'à annuler un essai.
-- Drizzle n'a pas de migration « down » : script à lancer à la main, API et worker arrêtés, APRÈS une sauvegarde vérifiée.
--   W70=$(node -e "console.log(require('./drizzle/meta/_journal.json').entries.find(e=>e.tag.endsWith('_ux_navigation')).when)")
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -v when_0070=$W70 -f drizzle/rollback/0070_ux_navigation.down.sql
BEGIN;

-- Valable seulement si la migration 0070 est la DERNIÈRE appliquée (voir 0061). Refusé sinon ; dans ce cas, restaurer une sauvegarde.
SELECT set_config('wisal.retour_arriere', :'when_0070', true);
DO $garde$ BEGIN
  IF (SELECT max(created_at) FROM drizzle.__drizzle_migrations) IS DISTINCT FROM current_setting('wisal.retour_arriere')::bigint THEN
    RAISE EXCEPTION 'Retour arrière refusé : la migration 0070 n''est pas la dernière appliquée. Restaurez une sauvegarde.';
  END IF;
END $garde$;

INSERT INTO "cms_menus" ("key", "items") VALUES ('header_actions', $wisal$[{"label":"Espace candidats","href":"/candidats"},{"label":"Publier une annonce","href":"/immo/publier"}]$wisal$::jsonb) ON CONFLICT ("key") DO NOTHING;
UPDATE "cms_pages" SET "blocks" = replace(replace("blocks"::text, $wisal$"Compte et demandes gratuits"$wisal$, $wisal$"Gratuit pour les praticiens"$wisal$), $wisal$C’est gratuit et sans engagement.$wisal$, $wisal$C’est gratuit pour les praticiens.$wisal$)::jsonb, "version" = "version" + 1
WHERE "type" = 'page' AND "slug" = 'accueil' AND "locale" = 'fr' AND "draft" IS NULL AND "updated_by_id" IS NULL AND (strpos("blocks"::text, $wisal$"Compte et demandes gratuits"$wisal$) > 0 OR strpos("blocks"::text, $wisal$C’est gratuit et sans engagement.$wisal$) > 0);
DELETE FROM "cms_pages" WHERE "type" = 'page' AND "slug" = 'qui-sommes-nous' AND "locale" = 'fr' AND "draft" IS NULL AND "updated_by_id" IS NULL AND "version" = 1;

DELETE FROM drizzle.__drizzle_migrations WHERE created_at = :'when_0070';
COMMIT;
