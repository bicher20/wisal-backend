-- Retour arrière des migrations 0042_rien_en_dur_2 et 0043_rien_en_dur_2_contenu (#50 catégories, brouillons, pages par blocs).
-- Drizzle n'a pas de migration « down » : script à lancer à la main, APRÈS une sauvegarde vérifiée.
--   W42=$(node -e "console.log(require('./drizzle/meta/_journal.json').entries.find(e=>e.tag.endsWith('_rien_en_dur_2')).when)")
--   W43=$(node -e "console.log(require('./drizzle/meta/_journal.json').entries.find(e=>e.tag.endsWith('_rien_en_dur_2_contenu')).when)")
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -v when_0042=$W42 -v when_0043=$W43 -f drizzle/rollback/0042-0043_rien_en_dur_2.down.sql
-- Sans perte : les catégories (y compris celles créées depuis) redeviennent des lignes des tables dédiées, mêmes identifiants.
-- Les pages par blocs créées par 0042 restent (le site d'avant les ignore) ; la fusion #53 n'est pas défaite (données justes).
BEGIN;

-- Valable seulement si la migration 0043 est la DERNIÈRE appliquée : Drizzle ne rejoue jamais une migration plus ancienne que
-- la dernière de son journal. Refusé sinon ; dans ce cas, restaurer une sauvegarde complète (docs/09-deploiement.md).
SELECT set_config('wisal.retour_arriere', :'when_0043', true);
DO $garde$ BEGIN
  IF (SELECT max(created_at) FROM drizzle.__drizzle_migrations) IS DISTINCT FROM current_setting('wisal.retour_arriere')::bigint THEN
    RAISE EXCEPTION 'Retour arrière refusé : la migration 0043 n''est pas la dernière appliquée. Restaurez une sauvegarde.';
  END IF;
END $garde$;

DROP VIEW IF EXISTS "equip_categories";
DROP VIEW IF EXISTS "supply_categories";
DROP VIEW IF EXISTS "media_categories";

CREATE TABLE "equip_categories" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL, "parent_id" uuid, "slug" text NOT NULL, "name" text NOT NULL, "description" text,
  "position" integer DEFAULT 0 NOT NULL, "coefficient" double precision, "active" boolean DEFAULT true NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL, "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE UNIQUE INDEX "equip_categories_slug_uq" ON "equip_categories" USING btree ("slug");
CREATE INDEX "equip_categories_parent_idx" ON "equip_categories" USING btree ("parent_id");
INSERT INTO "equip_categories" SELECT "id", "parent_id", "slug", "label_fr", "description", "sort_order",
  CASE WHEN jsonb_typeof("extra" -> 'coefficient') = 'number' THEN ("extra" ->> 'coefficient')::double precision END, ("status" = 'active'), "created_at", "updated_at"
FROM "taxonomy_terms" WHERE "scheme" = 'equip.category';

CREATE TABLE "supply_categories" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL, "parent_id" uuid REFERENCES "supply_categories"("id") ON DELETE set null, "slug" text NOT NULL,
  "name" text NOT NULL, "position" integer DEFAULT 0 NOT NULL, "is_example" boolean DEFAULT false NOT NULL, "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE UNIQUE INDEX "supply_categories_slug_uq" ON "supply_categories" USING btree ("slug");
INSERT INTO "supply_categories" ("id", "slug", "name", "position", "is_example", "created_at")
SELECT "id", "slug", "label_fr", "sort_order", "is_example", "created_at" FROM "taxonomy_terms" WHERE "scheme" = 'supply.category';
UPDATE "supply_categories" c SET "parent_id" = t."parent_id" FROM "taxonomy_terms" t WHERE t."id" = c."id" AND t."parent_id" IS NOT NULL;

CREATE TABLE "media_categories" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL, "slug" text NOT NULL, "name" text NOT NULL, "description" text,
  "sort_order" integer DEFAULT 0 NOT NULL, "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE UNIQUE INDEX "media_categories_slug_uq" ON "media_categories" USING btree ("slug");
INSERT INTO "media_categories" SELECT "id", "slug", "label_fr", "description", "sort_order", "created_at" FROM "taxonomy_terms" WHERE "scheme" = 'media.category';

ALTER TABLE "products" DROP CONSTRAINT "products_category_id_taxonomy_terms_id_fk";
ALTER TABLE "media_article_meta" DROP CONSTRAINT "media_article_meta_category_id_taxonomy_terms_id_fk";
ALTER TABLE "supply_products" DROP CONSTRAINT "supply_products_category_id_taxonomy_terms_id_fk";
ALTER TABLE "products" ADD CONSTRAINT "products_category_id_equip_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "equip_categories"("id");
ALTER TABLE "media_article_meta" ADD CONSTRAINT "media_article_meta_category_id_media_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "media_categories"("id") ON DELETE set null;
ALTER TABLE "supply_products" ADD CONSTRAINT "supply_products_category_id_supply_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "supply_categories"("id") ON DELETE set null;
DELETE FROM "taxonomy_terms" WHERE "scheme" IN ('equip.category', 'supply.category', 'media.category') AND "parent_id" IS NOT NULL;
DELETE FROM "taxonomy_terms" WHERE "scheme" IN ('equip.category', 'supply.category', 'media.category');

ALTER TABLE "taxonomy_terms" DROP COLUMN "extra";
ALTER TABLE "taxonomy_terms" DROP COLUMN "is_example";
ALTER TABLE "cms_pages" DROP COLUMN "draft", DROP COLUMN "draft_updated_at", DROP COLUMN "draft_updated_by_id";
ALTER TABLE "cms_page_versions" DROP COLUMN "kind";
ALTER TABLE "cms_menus" DROP COLUMN "is_published", DROP COLUMN "draft", DROP COLUMN "draft_updated_at", DROP COLUMN "draft_updated_by_id";

DELETE FROM drizzle.__drizzle_migrations WHERE created_at IN (:'when_0042', :'when_0043');
COMMIT;
