-- Recherche PostgreSQL sans moteur externe (lot L8, décision du 22/12/2026). Fichier généré par drizzle-kit puis complété à la main :
-- extensions et fonction en tête (drizzle-kit ne les gère pas), comme 0022_postgis.sql.
-- pg_trgm et unaccent sont des extensions standard de PostgreSQL (contrib), présentes dans l'image postgis/postgis:16-3.5-alpine
-- et « trusted » depuis PostgreSQL 13 : le propriétaire de la base peut les créer sans être superutilisateur.
CREATE EXTENSION IF NOT EXISTS pg_trgm;--> statement-breakpoint
CREATE EXTENSION IF NOT EXISTS unaccent;--> statement-breakpoint
-- unaccent() est STABLE (son dictionnaire peut changer) : une colonne générée ou un index exige une fonction IMMUTABLE.
-- Enveloppe IMMUTABLE avec dictionnaire et schéma explicites (indépendante du search_path, ex. pendant une restauration).
CREATE OR REPLACE FUNCTION wisal_unaccent(text) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE STRICT
AS $$ SELECT public.unaccent('public.unaccent'::regdictionary, $1) $$;--> statement-breakpoint
ALTER TABLE "cms_pages" ADD COLUMN "search_vector" "tsvector" GENERATED ALWAYS AS (setweight(to_tsvector('french', wisal_unaccent(title)), 'A') || setweight(to_tsvector('french', wisal_unaccent(coalesce(excerpt, ''))), 'B') || setweight(to_tsvector('french', wisal_unaccent(blocks::text)), 'D')) STORED;--> statement-breakpoint
ALTER TABLE "cms_pages" ADD COLUMN "search_text" text GENERATED ALWAYS AS (wisal_unaccent(lower(title))) STORED;--> statement-breakpoint
ALTER TABLE "listings" ADD COLUMN "search_vector" "tsvector" GENERATED ALWAYS AS (setweight(to_tsvector('french', wisal_unaccent(title)), 'A') || setweight(to_tsvector('french', wisal_unaccent(coalesce(district, '') || ' ' || city)), 'B') || setweight(to_tsvector('french', wisal_unaccent(description)), 'C')) STORED;--> statement-breakpoint
ALTER TABLE "listings" ADD COLUMN "search_text" text GENERATED ALWAYS AS (wisal_unaccent(lower(title || ' ' || coalesce(district, '') || ' ' || city))) STORED;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "search_text" text GENERATED ALWAYS AS (wisal_unaccent(lower(name || ' ' || coalesce(brand, '') || ' ' || coalesce(model, '') || ' ' || description))) STORED;--> statement-breakpoint
ALTER TABLE "supply_products" ADD COLUMN "search_text" text GENERATED ALWAYS AS (wisal_unaccent(lower(name || ' ' || coalesce(brand, '')))) STORED;--> statement-breakpoint
CREATE INDEX "cms_pages_search_vector_gin" ON "cms_pages" USING gin ("search_vector");--> statement-breakpoint
CREATE INDEX "cms_pages_search_text_trgm" ON "cms_pages" USING gin ("search_text" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "listings_search_vector_gin" ON "listings" USING gin ("search_vector");--> statement-breakpoint
CREATE INDEX "listings_search_text_trgm" ON "listings" USING gin ("search_text" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "products_search_text_trgm" ON "products" USING gin ("search_text" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "supply_products_search_text_trgm" ON "supply_products" USING gin ("search_text" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "supply_variants_sku_trgm" ON "supply_variants" USING gin ("sku" gin_trgm_ops);