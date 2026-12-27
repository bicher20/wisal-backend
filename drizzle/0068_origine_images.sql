-- Ajouté à la main : table occupée plus de 5 s, la migration s'annule au lieu de bloquer l'API ; `migrate` réessaie.
-- Colonnes nouvelles avec une valeur par défaut. L'API précédente fonctionne aussi avec cette base.
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
CREATE TYPE "public"."photo_origine" AS ENUM('photo', 'partenaire', 'capture', 'document', 'illustration');--> statement-breakpoint
ALTER TABLE "listing_photos" ADD COLUMN "origine" "photo_origine" DEFAULT 'photo' NOT NULL;--> statement-breakpoint
ALTER TABLE "product_photos" ADD COLUMN "origine" "photo_origine" DEFAULT 'photo' NOT NULL;--> statement-breakpoint
ALTER TABLE "lab_profile_photos" ADD COLUMN "origine" "photo_origine" DEFAULT 'photo' NOT NULL;--> statement-breakpoint
ALTER TABLE "inspirations" ADD COLUMN "origine" "photo_origine" DEFAULT 'photo' NOT NULL;--> statement-breakpoint
ALTER TABLE "pro_photos" ADD COLUMN "origine" "photo_origine" DEFAULT 'photo' NOT NULL;--> statement-breakpoint
ALTER TABLE "supply_product_images" ADD COLUMN "origine" "photo_origine" DEFAULT 'photo' NOT NULL;--> statement-breakpoint
-- Ajouté à la main : reprise des images déjà enregistrées. Celles des contenus d'exemple (le contenu, sa structure ou son compte)
-- sont des dessins ; celles du catalogue All Medical Dental viennent du partenaire. L'équipe corrige une à une dans l'admin.
UPDATE "listing_photos" SET "origine" = 'illustration' WHERE "listing_id" IN (SELECT l.id FROM "listings" l LEFT JOIN "users" u ON u.id = l.owner_id LEFT JOIN "organizations" o ON o.id = l.organization_id WHERE l.is_example OR u.is_example OR o.is_example);--> statement-breakpoint
UPDATE "product_photos" SET "origine" = 'partenaire' WHERE "product_id" IN (SELECT id FROM "products" WHERE source = 'all_medical_dental');--> statement-breakpoint
UPDATE "product_photos" SET "origine" = 'illustration' WHERE "product_id" IN (SELECT p.id FROM "products" p LEFT JOIN "users" u ON u.id = p.seller_id WHERE p.is_example OR u.is_example);--> statement-breakpoint
UPDATE "supply_product_images" SET "origine" = 'illustration' WHERE "product_id" IN (SELECT id FROM "supply_products" WHERE is_example OR slug LIKE 'fictif-%');--> statement-breakpoint
UPDATE "pro_photos" SET "origine" = 'illustration' WHERE "profile_id" IN (SELECT p.id FROM "pro_profiles" p JOIN "organizations" o ON o.id = p.organization_id WHERE p.is_example OR o.is_example);--> statement-breakpoint
UPDATE "lab_profile_photos" SET "origine" = 'illustration' WHERE "organization_id" IN (SELECT o.id FROM "organizations" o LEFT JOIN "lab_profiles" p ON p.organization_id = o.id WHERE p.is_example OR o.is_example);--> statement-breakpoint
UPDATE "inspirations" SET "origine" = 'illustration' WHERE "is_example";
