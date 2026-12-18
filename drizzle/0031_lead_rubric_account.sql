-- Rubrique de lead « account » (Compte) pour les demandes liées au compte (crédits).
-- Le type est recréé plutôt qu'étendu par ADD VALUE : une valeur ajoutée par ADD VALUE ne peut pas être
-- utilisée dans la même transaction (les migrations sont appliquées en une seule transaction), or on
-- reclasse ici les demandes de crédits existantes.
ALTER TYPE "public"."rubric" RENAME TO "rubric_old";--> statement-breakpoint
CREATE TYPE "public"."rubric" AS ENUM('immo', 'transfer', 'finance', 'equip', 'career', 'academy', 'design', 'build', 'supply', 'campus', 'lab', 'media', 'account');--> statement-breakpoint
ALTER TABLE "leads" ALTER COLUMN "rubric" SET DATA TYPE "public"."rubric" USING "rubric"::text::"public"."rubric";--> statement-breakpoint
ALTER TABLE "lead_routing_rules" ALTER COLUMN "rubric" SET DATA TYPE "public"."rubric" USING "rubric"::text::"public"."rubric";--> statement-breakpoint
ALTER TABLE "listings" ALTER COLUMN "rubric" SET DATA TYPE "public"."rubric" USING "rubric"::text::"public"."rubric";--> statement-breakpoint
ALTER TABLE "cms_pages" ALTER COLUMN "rubric" SET DATA TYPE "public"."rubric" USING "rubric"::text::"public"."rubric";--> statement-breakpoint
ALTER TABLE "ad_campaigns" ALTER COLUMN "rubric" SET DATA TYPE "public"."rubric" USING "rubric"::text::"public"."rubric";--> statement-breakpoint
ALTER TABLE "saved_searches" ALTER COLUMN "rubric" SET DATA TYPE "public"."rubric" USING "rubric"::text::"public"."rubric";--> statement-breakpoint
DROP TYPE "public"."rubric_old";--> statement-breakpoint
-- Demandes de crédits créées avant cette migration (classées Career par erreur).
UPDATE "leads" SET "rubric" = 'account' WHERE "type" = 'demande_credits' AND "rubric" = 'career';
