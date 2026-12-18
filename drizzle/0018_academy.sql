CREATE TYPE "public"."academy_course_status" AS ENUM('draft', 'pending_review', 'published', 'rejected', 'archived');--> statement-breakpoint
CREATE TYPE "public"."academy_format" AS ENUM('in_person', 'live_online', 'elearning');--> statement-breakpoint
CREATE TYPE "public"."academy_registration_status" AS ENUM('confirmed', 'waitlisted', 'cancelled', 'attended', 'no_show');--> statement-breakpoint
CREATE TYPE "public"."academy_session_status" AS ENUM('scheduled', 'cancelled');--> statement-breakpoint
CREATE TABLE "academy_courses" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"slug" text NOT NULL,
	"organization_id" uuid,
	"created_by_id" uuid NOT NULL,
	"title" text NOT NULL,
	"summary" text NOT NULL,
	"description" text NOT NULL,
	"objectives" text[] DEFAULT '{}'::text[] NOT NULL,
	"theme" text NOT NULL,
	"audiences" text[] DEFAULT '{}'::text[] NOT NULL,
	"level" text DEFAULT 'all' NOT NULL,
	"format" "academy_format" NOT NULL,
	"language" text DEFAULT 'fr' NOT NULL,
	"duration_hours" integer,
	"trainers" text,
	"accreditation" text,
	"elearning_price" integer,
	"elearning_url" text,
	"status" "academy_course_status" DEFAULT 'draft' NOT NULL,
	"rejection_reason" text,
	"submitted_at" timestamp with time zone,
	"published_at" timestamp with time zone,
	"reviewed_by_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "academy_registrations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"session_id" uuid,
	"course_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"status" "academy_registration_status" NOT NULL,
	"message" text,
	"lead_id" uuid,
	"partner_consent" boolean DEFAULT false NOT NULL,
	"promoted_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "academy_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"course_id" uuid NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"city" text,
	"venue" text,
	"online_url" text,
	"capacity" integer,
	"seats_taken" integer DEFAULT 0 NOT NULL,
	"price" integer DEFAULT 0 NOT NULL,
	"registration_deadline" timestamp with time zone,
	"status" "academy_session_status" DEFAULT 'scheduled' NOT NULL,
	"cancel_reason" text,
	"reminder7_sent_at" timestamp with time zone,
	"reminder1_sent_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "academy_sessions_dates_ck" CHECK ("academy_sessions"."ends_at" >= "academy_sessions"."starts_at"),
	CONSTRAINT "academy_sessions_capacity_ck" CHECK ("academy_sessions"."capacity" is null or ("academy_sessions"."capacity" > 0 and "academy_sessions"."seats_taken" <= "academy_sessions"."capacity")),
	CONSTRAINT "academy_sessions_price_ck" CHECK ("academy_sessions"."price" >= 0)
);
--> statement-breakpoint
ALTER TABLE "academy_courses" ADD CONSTRAINT "academy_courses_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "academy_courses" ADD CONSTRAINT "academy_courses_created_by_id_users_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "academy_courses" ADD CONSTRAINT "academy_courses_reviewed_by_id_users_id_fk" FOREIGN KEY ("reviewed_by_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "academy_registrations" ADD CONSTRAINT "academy_registrations_session_id_academy_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."academy_sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "academy_registrations" ADD CONSTRAINT "academy_registrations_course_id_academy_courses_id_fk" FOREIGN KEY ("course_id") REFERENCES "public"."academy_courses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "academy_registrations" ADD CONSTRAINT "academy_registrations_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "academy_registrations" ADD CONSTRAINT "academy_registrations_lead_id_leads_id_fk" FOREIGN KEY ("lead_id") REFERENCES "public"."leads"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "academy_sessions" ADD CONSTRAINT "academy_sessions_course_id_academy_courses_id_fk" FOREIGN KEY ("course_id") REFERENCES "public"."academy_courses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "academy_courses_slug_uq" ON "academy_courses" USING btree ("slug");--> statement-breakpoint
CREATE INDEX "academy_courses_status_idx" ON "academy_courses" USING btree ("status","published_at");--> statement-breakpoint
CREATE INDEX "academy_courses_org_idx" ON "academy_courses" USING btree ("organization_id");--> statement-breakpoint
CREATE UNIQUE INDEX "academy_registrations_active_uq" ON "academy_registrations" USING btree ("course_id","user_id",coalesce("session_id", '00000000-0000-0000-0000-000000000000'::uuid)) WHERE "academy_registrations"."status" <> 'cancelled';--> statement-breakpoint
CREATE INDEX "academy_registrations_session_idx" ON "academy_registrations" USING btree ("session_id","status","created_at");--> statement-breakpoint
CREATE INDEX "academy_registrations_user_idx" ON "academy_registrations" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "academy_sessions_course_idx" ON "academy_sessions" USING btree ("course_id","starts_at");--> statement-breakpoint
CREATE INDEX "academy_sessions_upcoming_idx" ON "academy_sessions" USING btree ("status","starts_at");