-- PostGIS (décision du 17/12/2026). Fichier généré par drizzle-kit puis corrigé à la main :
-- 1) création de l'extension en tête ; 2) type geography sans guillemets (drizzle-kit 0.31 le met entre guillemets dans ALTER TABLE).
CREATE EXTENSION IF NOT EXISTS postgis;--> statement-breakpoint
CREATE TABLE "neighborhoods" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"city" text NOT NULL,
	"slug" text NOT NULL,
	"name_fr" text NOT NULL,
	"name_ar" text,
	"geom" geometry(MultiPolygon,4326) NOT NULL,
	"source" text DEFAULT 'manuel' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "listings" ADD COLUMN "location" geography(Point,4326) GENERATED ALWAYS AS (CASE WHEN lat BETWEEN -90 AND 90 AND lng BETWEEN -180 AND 180 THEN (ST_SetSRID(ST_MakePoint(lng, lat), 4326))::geography END) STORED;--> statement-breakpoint
ALTER TABLE "listings" ADD COLUMN "location_public" geography(Point,4326) GENERATED ALWAYS AS (CASE WHEN lat BETWEEN -90 AND 90 AND lng BETWEEN -180 AND 180 THEN (ST_SetSRID(ST_MakePoint(round(lng * 200) / 200, round(lat * 200) / 200), 4326))::geography END) STORED;--> statement-breakpoint
ALTER TABLE "listings" ADD COLUMN "location_flag" text GENERATED ALWAYS AS (CASE WHEN lat IS NULL OR lng IS NULL THEN 'missing' WHEN lat NOT BETWEEN -90 AND 90 OR lng NOT BETWEEN -180 AND 180 THEN 'invalid' WHEN lat NOT BETWEEN 20 AND 36.5 OR lng NOT BETWEEN -17.5 AND -0.9 THEN 'outside_morocco' ELSE 'ok' END) STORED;--> statement-breakpoint
ALTER TABLE "listings" ADD COLUMN "neighborhood_id" uuid;--> statement-breakpoint
CREATE UNIQUE INDEX "neighborhoods_city_slug_uq" ON "neighborhoods" USING btree (lower("city"),"slug");--> statement-breakpoint
CREATE INDEX "neighborhoods_geom_gist" ON "neighborhoods" USING gist ("geom");--> statement-breakpoint
ALTER TABLE "listings" ADD CONSTRAINT "listings_neighborhood_id_neighborhoods_id_fk" FOREIGN KEY ("neighborhood_id") REFERENCES "public"."neighborhoods"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "listings_location_gist" ON "listings" USING gist ("location");--> statement-breakpoint
CREATE INDEX "listings_location_public_gist" ON "listings" USING gist ("location_public");--> statement-breakpoint
CREATE INDEX "listings_neighborhood_idx" ON "listings" USING btree ("neighborhood_id");