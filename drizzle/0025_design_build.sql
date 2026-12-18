CREATE TYPE "public"."inspiration_status" AS ENUM('draft', 'published');--> statement-breakpoint
CREATE TYPE "public"."pro_price_unit" AS ENUM('per_m2', 'per_project', 'per_day');--> statement-breakpoint
CREATE TYPE "public"."pro_profile_status" AS ENUM('draft', 'pending', 'published', 'rejected', 'suspended');--> statement-breakpoint
CREATE TYPE "public"."pro_rubric" AS ENUM('design', 'build');--> statement-breakpoint
CREATE TYPE "public"."project_forward_status" AS ENUM('sent', 'viewed', 'quoted', 'declined');--> statement-breakpoint
CREATE TYPE "public"."project_status" AS ENUM('received', 'forwarded', 'quoted', 'in_progress', 'completed', 'cancelled');--> statement-breakpoint
ALTER TYPE "public"."organization_type" ADD VALUE 'design_firm';--> statement-breakpoint
ALTER TYPE "public"."organization_type" ADD VALUE 'contractor';--> statement-breakpoint
CREATE TABLE "inspirations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"slug" text NOT NULL,
	"rubric" "pro_rubric" NOT NULL,
	"title" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"tags" text[] DEFAULT '{}'::text[] NOT NULL,
	"profile_id" uuid,
	"storage_key" text,
	"width" integer,
	"height" integer,
	"status" "inspiration_status" DEFAULT 'draft' NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"created_by_id" uuid,
	"published_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "pro_photos" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"profile_id" uuid NOT NULL,
	"caption" text,
	"storage_key" text NOT NULL,
	"width" integer NOT NULL,
	"height" integer NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "pro_profiles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"slug" text NOT NULL,
	"rubrics" "pro_rubric"[] NOT NULL,
	"headline" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"services" text[] DEFAULT '{}'::text[] NOT NULL,
	"cities" text[] DEFAULT '{}'::text[] NOT NULL,
	"price_min_mad" integer,
	"price_max_mad" integer,
	"price_unit" "pro_price_unit",
	"years_experience" integer,
	"dental_projects_count" integer,
	"website" text,
	"status" "pro_profile_status" DEFAULT 'draft' NOT NULL,
	"rejection_reason" text,
	"submitted_at" timestamp with time zone,
	"published_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pro_profiles_rubrics_ck" CHECK (cardinality("pro_profiles"."rubrics") >= 1),
	CONSTRAINT "pro_profiles_price_ck" CHECK ("pro_profiles"."price_min_mad" is null or "pro_profiles"."price_max_mad" is null or "pro_profiles"."price_min_mad" <= "pro_profiles"."price_max_mad")
);
--> statement-breakpoint
CREATE TABLE "project_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"request_id" uuid NOT NULL,
	"type" text NOT NULL,
	"actor_id" uuid,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "project_forwards" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"request_id" uuid NOT NULL,
	"profile_id" uuid NOT NULL,
	"forwarded_by_id" uuid NOT NULL,
	"contact_shared" boolean DEFAULT false NOT NULL,
	"note_to_pro" text,
	"status" "project_forward_status" DEFAULT 'sent' NOT NULL,
	"decline_reason" text,
	"viewed_at" timestamp with time zone,
	"responded_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "project_quotes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"forward_id" uuid NOT NULL,
	"amount_mad" integer,
	"delay_weeks" integer,
	"message" text NOT NULL,
	"valid_until" timestamp with time zone,
	"document_id" uuid,
	"created_by_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "project_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"lead_id" uuid NOT NULL,
	"rubric" "pro_rubric" NOT NULL,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"city" text NOT NULL,
	"listing_id" uuid,
	"wished_profile_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"status" "project_status" DEFAULT 'received' NOT NULL,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "inspirations" ADD CONSTRAINT "inspirations_profile_id_pro_profiles_id_fk" FOREIGN KEY ("profile_id") REFERENCES "public"."pro_profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pro_photos" ADD CONSTRAINT "pro_photos_profile_id_pro_profiles_id_fk" FOREIGN KEY ("profile_id") REFERENCES "public"."pro_profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pro_profiles" ADD CONSTRAINT "pro_profiles_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_events" ADD CONSTRAINT "project_events_request_id_project_requests_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."project_requests"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_forwards" ADD CONSTRAINT "project_forwards_request_id_project_requests_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."project_requests"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_forwards" ADD CONSTRAINT "project_forwards_profile_id_pro_profiles_id_fk" FOREIGN KEY ("profile_id") REFERENCES "public"."pro_profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_forwards" ADD CONSTRAINT "project_forwards_forwarded_by_id_users_id_fk" FOREIGN KEY ("forwarded_by_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_quotes" ADD CONSTRAINT "project_quotes_forward_id_project_forwards_id_fk" FOREIGN KEY ("forward_id") REFERENCES "public"."project_forwards"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_quotes" ADD CONSTRAINT "project_quotes_created_by_id_users_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_requests" ADD CONSTRAINT "project_requests_lead_id_leads_id_fk" FOREIGN KEY ("lead_id") REFERENCES "public"."leads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "inspirations_slug_uq" ON "inspirations" USING btree ("slug");--> statement-breakpoint
CREATE INDEX "inspirations_status_idx" ON "inspirations" USING btree ("rubric","status","position");--> statement-breakpoint
CREATE INDEX "pro_photos_profile_idx" ON "pro_photos" USING btree ("profile_id","position");--> statement-breakpoint
CREATE UNIQUE INDEX "pro_profiles_org_uq" ON "pro_profiles" USING btree ("organization_id");--> statement-breakpoint
CREATE UNIQUE INDEX "pro_profiles_slug_uq" ON "pro_profiles" USING btree ("slug");--> statement-breakpoint
CREATE INDEX "pro_profiles_status_idx" ON "pro_profiles" USING btree ("status");--> statement-breakpoint
CREATE INDEX "project_events_request_idx" ON "project_events" USING btree ("request_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "project_forwards_uq" ON "project_forwards" USING btree ("request_id","profile_id");--> statement-breakpoint
CREATE INDEX "project_forwards_profile_idx" ON "project_forwards" USING btree ("profile_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "project_quotes_forward_uq" ON "project_quotes" USING btree ("forward_id");--> statement-breakpoint
CREATE UNIQUE INDEX "project_requests_lead_uq" ON "project_requests" USING btree ("lead_id");--> statement-breakpoint
CREATE INDEX "project_requests_status_idx" ON "project_requests" USING btree ("rubric","status");