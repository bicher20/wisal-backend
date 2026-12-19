-- Rien en dur, lot 2 (19/12/2026)
-- 1. #50 : les catégories Équipement, Fournitures et Actualités entrent dans la taxonomie commune (écran « Catégories »),
--    mêmes identifiants (les produits et articles gardent leur catégorie), mêmes adresses (slug). Les anciennes tables
--    deviennent des vues en lecture seule, aux mêmes noms de colonnes (requêtes et scripts existants inchangés).
-- 2. Brouillons des pages du CMS et des menus (Enregistrer le brouillon / Publier), historique des brouillons.
ALTER TABLE "taxonomy_terms" ADD COLUMN "extra" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "taxonomy_terms" ADD COLUMN "is_example" boolean DEFAULT false NOT NULL;--> statement-breakpoint
INSERT INTO "taxonomy_terms" ("id", "scheme", "parent_id", "code", "slug", "label_fr", "description", "sort_order", "status", "extra", "created_at", "updated_at")
SELECT "id", 'equip.category', NULL, left(regexp_replace("slug", '[^a-z0-9]+', '_', 'g'), 60), "slug", "name", "description", "position",
  (CASE WHEN "active" THEN 'active' ELSE 'archived' END)::"taxonomy_status",
  CASE WHEN "coefficient" IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('coefficient', "coefficient") END, "created_at", "updated_at"
FROM "equip_categories" ON CONFLICT DO NOTHING;--> statement-breakpoint
UPDATE "taxonomy_terms" t SET "parent_id" = c."parent_id" FROM "equip_categories" c WHERE t."id" = c."id" AND c."parent_id" IS NOT NULL;--> statement-breakpoint
INSERT INTO "taxonomy_terms" ("id", "scheme", "parent_id", "code", "slug", "label_fr", "sort_order", "is_example", "created_at")
SELECT "id", 'supply.category', NULL, left(regexp_replace("slug", '[^a-z0-9]+', '_', 'g'), 60), "slug", "name", "position", "is_example", "created_at"
FROM "supply_categories" ON CONFLICT DO NOTHING;--> statement-breakpoint
UPDATE "taxonomy_terms" t SET "parent_id" = c."parent_id" FROM "supply_categories" c WHERE t."id" = c."id" AND c."parent_id" IS NOT NULL;--> statement-breakpoint
INSERT INTO "taxonomy_terms" ("id", "scheme", "code", "slug", "label_fr", "description", "sort_order", "created_at")
SELECT "id", 'media.category', left(regexp_replace("slug", '[^a-z0-9]+', '_', 'g'), 60), "slug", "name", "description", "sort_order", "created_at"
FROM "media_categories" ON CONFLICT DO NOTHING;--> statement-breakpoint
ALTER TABLE "products" DROP CONSTRAINT "products_category_id_equip_categories_id_fk";--> statement-breakpoint
ALTER TABLE "media_article_meta" DROP CONSTRAINT "media_article_meta_category_id_media_categories_id_fk";--> statement-breakpoint
ALTER TABLE "supply_products" DROP CONSTRAINT "supply_products_category_id_supply_categories_id_fk";--> statement-breakpoint
DROP TABLE "equip_categories" CASCADE;--> statement-breakpoint
DROP TABLE "media_categories" CASCADE;--> statement-breakpoint
DROP TABLE "supply_categories" CASCADE;--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_category_id_taxonomy_terms_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."taxonomy_terms"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "media_article_meta" ADD CONSTRAINT "media_article_meta_category_id_taxonomy_terms_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."taxonomy_terms"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supply_products" ADD CONSTRAINT "supply_products_category_id_taxonomy_terms_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."taxonomy_terms"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE VIEW "equip_categories" AS
SELECT "id", "parent_id", "slug", "label_fr" AS "name", "description", "sort_order" AS "position",
  CASE WHEN jsonb_typeof("extra" -> 'coefficient') = 'number' THEN ("extra" ->> 'coefficient')::double precision END AS "coefficient",
  ("status" = 'active') AS "active", "created_at", "updated_at"
FROM "taxonomy_terms" WHERE "scheme" = 'equip.category';--> statement-breakpoint
CREATE VIEW "supply_categories" AS
SELECT "id", "parent_id", "slug", "label_fr" AS "name", "sort_order" AS "position", "is_example", "created_at"
FROM "taxonomy_terms" WHERE "scheme" = 'supply.category' AND "status" = 'active';--> statement-breakpoint
CREATE VIEW "media_categories" AS
SELECT "id", "slug", "label_fr" AS "name", "description", "sort_order", "created_at"
FROM "taxonomy_terms" WHERE "scheme" = 'media.category' AND "status" = 'active';--> statement-breakpoint
ALTER TABLE "cms_menus" ADD COLUMN "is_published" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "cms_menus" ADD COLUMN "draft" jsonb;--> statement-breakpoint
ALTER TABLE "cms_menus" ADD COLUMN "draft_updated_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "cms_menus" ADD COLUMN "draft_updated_by_id" uuid;--> statement-breakpoint
ALTER TABLE "cms_page_versions" ADD COLUMN "kind" text DEFAULT 'published' NOT NULL;--> statement-breakpoint
ALTER TABLE "cms_pages" ADD COLUMN "draft" jsonb;--> statement-breakpoint
ALTER TABLE "cms_pages" ADD COLUMN "draft_updated_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "cms_pages" ADD COLUMN "draft_updated_by_id" uuid;
