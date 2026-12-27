-- Retour arrière de 0069_delai_rappel_accueil : remet les phrases d'avant. À lancer AVANT de revenir à une API plus ancienne : elle afficherait
-- « {rappel} » tel quel dans les pages.
-- Drizzle n'a pas de migration « down » : script à lancer à la main, API et worker arrêtés, APRÈS une sauvegarde vérifiée.
--   W69=$(node -e "console.log(require('./drizzle/meta/_journal.json').entries.find(e=>e.tag.endsWith('_delai_rappel_accueil')).when)")
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -v when_0069=$W69 -f drizzle/rollback/0069_delai_rappel_accueil.down.sql
BEGIN;

-- Valable seulement si la migration 0069 est la DERNIÈRE appliquée (voir 0061). Refusé sinon ; dans ce cas, restaurer une sauvegarde.
SELECT set_config('wisal.retour_arriere', :'when_0069', true);
DO $garde$ BEGIN
  IF (SELECT max(created_at) FROM drizzle.__drizzle_migrations) IS DISTINCT FROM current_setting('wisal.retour_arriere')::bigint THEN
    RAISE EXCEPTION 'Retour arrière refusé : la migration 0069 n''est pas la dernière appliquée. Restaurez une sauvegarde.';
  END IF;
END $garde$;

WITH "changees" AS (
  UPDATE "cms_pages" SET "blocks" = replace(replace(replace(replace("blocks"::text,
    $wisal$"Nous vous rappelons {rappel}. C’est gratuit pour les praticiens."$wisal$, $wisal$"Sous 2 heures ouvrées. C’est gratuit pour les praticiens."$wisal$),
    $wisal$"Il vous appelle {rappel} et vérifie le dossier avec vous. Rien ne part à un partenaire financier sans votre accord."$wisal$, $wisal$"Sous 2 heures ouvrées, il vérifie le dossier et le présente aux partenaires financiers adaptés."$wisal$),
    $wisal$"Crédit ou leasing pour un local, une reprise, de l’équipement ou des travaux : simulez, déposez votre dossier. Un conseiller Wisal l’étudie avec vous et ne le présente qu’aux partenaires que vous acceptez."$wisal$, $wisal$"Crédit ou leasing pour un local, une reprise, de l’équipement ou des travaux : simulez, déposez votre dossier, un conseiller Wisal le présente aux partenaires adaptés."$wisal$),
    $wisal$"Réponse {rappel_court}"$wisal$, $wisal$"Réponse sous 2 h ouvrées"$wisal$)::jsonb,
    "version" = "version" + 1, "updated_at" = now()
  WHERE "type" = 'page' AND "locale" = 'fr' AND "draft" IS NULL
    AND ("blocks"::text LIKE $wisal$%"Nous vous rappelons {rappel}. C’est gratuit pour les praticiens."%$wisal$
      OR "blocks"::text LIKE $wisal$%"Il vous appelle {rappel} et vérifie le dossier avec vous. Rien ne part à un partenaire financier sans votre accord."%$wisal$
      OR "blocks"::text LIKE $wisal$%"Crédit ou leasing pour un local, une reprise, de l’équipement ou des travaux : simulez, déposez votre dossier. Un conseiller Wisal l’étudie avec vous et ne le présente qu’aux partenaires que vous acceptez."%$wisal$
      OR "blocks"::text LIKE $wisal$%"Réponse {rappel_court}"%$wisal$)
  RETURNING *
)
INSERT INTO "cms_page_versions" ("page_id", "version", "snapshot") SELECT "id", "version", jsonb_build_object('title', "title", 'slug', "slug", 'excerpt', "excerpt", 'coverKey', "cover_key", 'rubric', "rubric", 'city', "city", 'blocks', "blocks", 'seo', "seo") FROM "changees" ON CONFLICT ("page_id", "version") DO NOTHING;

DELETE FROM drizzle.__drizzle_migrations WHERE created_at = :'when_0069';
COMMIT;
