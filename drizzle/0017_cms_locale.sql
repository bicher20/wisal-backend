CREATE TYPE "public"."cms_locale" AS ENUM('fr', 'ar', 'en');--> statement-breakpoint
DROP INDEX "cms_pages_type_slug_uq";--> statement-breakpoint
ALTER TABLE "cms_pages" ADD COLUMN "locale" "cms_locale" DEFAULT 'fr' NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "cms_pages_type_slug_locale_uq" ON "cms_pages" USING btree ("type","slug","locale");