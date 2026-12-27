-- Ajouté à la main : table occupée plus de 5 s, la migration s'annule au lieu de bloquer l'API ; `migrate` réessaie.
-- Tables et colonnes nouvelles seulement. L'API précédente fonctionne aussi avec cette base.
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
CREATE TABLE "cabinet_project_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"type" text NOT NULL,
	"step" text,
	"actor_id" uuid,
	"meta" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "cabinet_project_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"step" text NOT NULL,
	"kind" text NOT NULL,
	"ref_id" uuid,
	"data" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cabinet_project_items_kind_ck" CHECK ("cabinet_project_items"."kind" in ('listing', 'product', 'professional', 'order', 'job_offer', 'simulation')),
	CONSTRAINT "cabinet_project_items_ref_ck" CHECK (("cabinet_project_items"."kind" = 'simulation') = ("cabinet_project_items"."ref_id" is null))
);
--> statement-breakpoint
CREATE TABLE "cabinet_project_steps" (
	"project_id" uuid NOT NULL,
	"step" text NOT NULL,
	"mark" text,
	"due_date" date,
	"note" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cabinet_project_steps_project_id_step_pk" PRIMARY KEY("project_id","step"),
	CONSTRAINT "cabinet_project_steps_step_ck" CHECK ("cabinet_project_steps"."step" in ('preparation', 'local', 'finance', 'design', 'build', 'equip', 'team', 'opening')),
	CONSTRAINT "cabinet_project_steps_mark_ck" CHECK ("cabinet_project_steps"."mark" is null or "cabinet_project_steps"."mark" in ('done', 'skipped'))
);
--> statement-breakpoint
CREATE TABLE "cabinet_projects" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"shared_organization_id" uuid,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"city" text,
	"chairs" integer,
	"surface_m2" integer,
	"budget_mad" bigint,
	"opening_date" date,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cabinet_projects_kind_ck" CHECK ("cabinet_projects"."kind" in ('creation', 'takeover', 'extension', 'equipment')),
	CONSTRAINT "cabinet_projects_status_ck" CHECK ("cabinet_projects"."status" in ('active', 'paused', 'completed', 'archived'))
);
--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN "follow_up_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN "follow_up_note" text;--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN "follow_up_notified_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN "priority" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN "cabinet_project_id" uuid;--> statement-breakpoint
ALTER TABLE "project_requests" ADD COLUMN "chosen_forward_id" uuid;--> statement-breakpoint
ALTER TABLE "project_requests" ADD COLUMN "chosen_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "cabinet_project_events" ADD CONSTRAINT "cabinet_project_events_project_id_cabinet_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."cabinet_projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cabinet_project_items" ADD CONSTRAINT "cabinet_project_items_project_id_cabinet_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."cabinet_projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cabinet_project_steps" ADD CONSTRAINT "cabinet_project_steps_project_id_cabinet_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."cabinet_projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cabinet_projects" ADD CONSTRAINT "cabinet_projects_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cabinet_projects" ADD CONSTRAINT "cabinet_projects_shared_organization_id_organizations_id_fk" FOREIGN KEY ("shared_organization_id") REFERENCES "public"."organizations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "cabinet_project_events_project_idx" ON "cabinet_project_events" USING btree ("project_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "cabinet_project_items_ref_uq" ON "cabinet_project_items" USING btree ("project_id","kind","ref_id") WHERE "cabinet_project_items"."ref_id" is not null;--> statement-breakpoint
CREATE INDEX "cabinet_project_items_project_idx" ON "cabinet_project_items" USING btree ("project_id","created_at");--> statement-breakpoint
CREATE INDEX "cabinet_projects_owner_idx" ON "cabinet_projects" USING btree ("owner_id","status");--> statement-breakpoint
CREATE INDEX "cabinet_projects_shared_idx" ON "cabinet_projects" USING btree ("shared_organization_id") WHERE "cabinet_projects"."shared_organization_id" is not null;--> statement-breakpoint
ALTER TABLE "leads" ADD CONSTRAINT "leads_cabinet_project_id_cabinet_projects_id_fk" FOREIGN KEY ("cabinet_project_id") REFERENCES "public"."cabinet_projects"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_requests" ADD CONSTRAINT "project_requests_chosen_forward_id_project_forwards_id_fk" FOREIGN KEY ("chosen_forward_id") REFERENCES "public"."project_forwards"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "leads_cabinet_project_idx" ON "leads" USING btree ("cabinet_project_id") WHERE "leads"."cabinet_project_id" is not null;--> statement-breakpoint
CREATE INDEX "leads_follow_up_idx" ON "leads" USING btree ("follow_up_at") WHERE "leads"."follow_up_at" is not null;