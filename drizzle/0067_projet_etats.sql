-- Ajouté à la main : table occupée plus de 5 s, la migration s'annule au lieu de bloquer l'API ; `migrate` réessaie.
-- L'API précédente fonctionne aussi avec cette base : colonnes facultatives, contraintes élargies.
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "cabinet_project_steps" DROP CONSTRAINT "cabinet_project_steps_step_ck";--> statement-breakpoint
ALTER TABLE "cabinet_project_steps" DROP CONSTRAINT "cabinet_project_steps_mark_ck";--> statement-breakpoint
ALTER TABLE "cabinet_project_steps" ADD COLUMN "marked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "cabinet_project_steps" ADD COLUMN "block_motive" text;--> statement-breakpoint
ALTER TABLE "cabinet_project_steps" ADD COLUMN "block_reason" text;--> statement-breakpoint
ALTER TABLE "cabinet_project_steps" ADD COLUMN "planned_mad" bigint;--> statement-breakpoint
ALTER TABLE "cabinet_projects" ADD COLUMN "last_visit_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "cabinet_projects" ADD COLUMN "previous_visit_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "cabinet_project_steps" ADD CONSTRAINT "cabinet_project_steps_step_ck" CHECK ("cabinet_project_steps"."step" in ('preparation', 'local', 'finance', 'design', 'formalities', 'build', 'equip', 'team', 'opening'));--> statement-breakpoint
ALTER TABLE "cabinet_project_steps" ADD CONSTRAINT "cabinet_project_steps_mark_ck" CHECK ("cabinet_project_steps"."mark" is null or "cabinet_project_steps"."mark" in ('in_progress', 'blocked', 'done', 'skipped'));--> statement-breakpoint
-- Ajouté à la main : date des marques déjà posées, celle du dernier geste dans l'historique, sinon celle de la ligne (une note a pu la rajeunir).
UPDATE "cabinet_project_steps" s SET "marked_at" = coalesce((SELECT max(e."created_at") FROM "cabinet_project_events" e WHERE e."project_id" = s."project_id" AND e."step" = s."step" AND e."type" IN ('etape_reglee', 'etape_ecartee')), s."updated_at") WHERE s."mark" IS NOT NULL;