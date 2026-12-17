CREATE TABLE "geo_usage" (
	"month" text NOT NULL,
	"sku" text NOT NULL,
	"count" integer DEFAULT 0 NOT NULL,
	"alerted_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "geo_usage_month_sku_pk" PRIMARY KEY("month","sku")
);
--> statement-breakpoint
ALTER TABLE "listings" ADD COLUMN "place_id" text;--> statement-breakpoint
ALTER TABLE "listings" ADD COLUMN "location_source" text;--> statement-breakpoint
-- Positions existantes (avant la confirmation obligatoire) : marquées « legacy »
UPDATE "listings" SET "location_source" = 'legacy' WHERE "lat" IS NOT NULL AND "lng" IS NOT NULL;
