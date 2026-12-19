ALTER TYPE "public"."team_notification_category" ADD VALUE 'weekly_report';--> statement-breakpoint
ALTER TYPE "public"."team_notification_category" ADD VALUE 'backup_alert';--> statement-breakpoint
ALTER TYPE "public"."team_notification_category" ADD VALUE 'moderation_queue';--> statement-breakpoint
CREATE TABLE "automation_rules" (
	"key" text PRIMARY KEY NOT NULL,
	"enabled" boolean NOT NULL,
	"channel" text NOT NULL,
	"params" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"bell_title" text,
	"bell_body" text,
	"updated_by_id" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "automation_rules_channel_chk" CHECK ("automation_rules"."channel" in ('email', 'bell', 'both', 'none'))
);
--> statement-breakpoint
CREATE TABLE "automation_sends" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"rule_key" text NOT NULL,
	"subject_key" text NOT NULL,
	"user_id" uuid,
	"status" text NOT NULL,
	"emailed" boolean DEFAULT false NOT NULL,
	"belled" boolean DEFAULT false NOT NULL,
	"capped" boolean DEFAULT false NOT NULL,
	"email_delivery_id" uuid,
	"converted_at" timestamp with time zone,
	"meta" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "automation_sends_status_chk" CHECK ("automation_sends"."status" in ('sent', 'action', 'skipped_pref', 'skipped_cap', 'skipped_channel'))
);
--> statement-breakpoint
CREATE TABLE "automation_settings" (
	"key" text PRIMARY KEY NOT NULL,
	"value" jsonb NOT NULL,
	"updated_by_id" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "listing_prescreens" (
	"listing_id" uuid PRIMARY KEY NOT NULL,
	"score" integer NOT NULL,
	"flags" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"listing_updated_at" timestamp with time zone NOT NULL,
	"checked_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "newsletter_drafts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"period" text NOT NULL,
	"subject" text NOT NULL,
	"body" text NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"approved_by_id" uuid,
	"approved_at" timestamp with time zone,
	"sent_at" timestamp with time zone,
	"recipients" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "newsletter_drafts_status_chk" CHECK ("newsletter_drafts"."status" in ('draft', 'approved', 'sent', 'discarded'))
);
--> statement-breakpoint
CREATE TABLE "notification_preferences" (
	"user_id" uuid NOT NULL,
	"category" text NOT NULL,
	"email" boolean NOT NULL,
	"in_app" boolean NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "notification_preferences_user_id_category_pk" PRIMARY KEY("user_id","category")
);
--> statement-breakpoint
ALTER TABLE "automation_rules" ADD CONSTRAINT "automation_rules_updated_by_id_users_id_fk" FOREIGN KEY ("updated_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automation_sends" ADD CONSTRAINT "automation_sends_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automation_settings" ADD CONSTRAINT "automation_settings_updated_by_id_users_id_fk" FOREIGN KEY ("updated_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "listing_prescreens" ADD CONSTRAINT "listing_prescreens_listing_id_listings_id_fk" FOREIGN KEY ("listing_id") REFERENCES "public"."listings"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "newsletter_drafts" ADD CONSTRAINT "newsletter_drafts_approved_by_id_users_id_fk" FOREIGN KEY ("approved_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_preferences" ADD CONSTRAINT "notification_preferences_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "automation_sends_rule_subject_uq" ON "automation_sends" USING btree ("rule_key","subject_key");--> statement-breakpoint
CREATE INDEX "automation_sends_rule_created_idx" ON "automation_sends" USING btree ("rule_key","created_at");--> statement-breakpoint
CREATE INDEX "automation_sends_user_created_idx" ON "automation_sends" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "listing_prescreens_score_idx" ON "listing_prescreens" USING btree ("score");--> statement-breakpoint
CREATE UNIQUE INDEX "newsletter_drafts_period_uq" ON "newsletter_drafts" USING btree ("period");--> statement-breakpoint
-- Le rappel d’expiration d’annonce devient l’automatisation « listing_expiring » : texte personnalisé conservé
UPDATE "email_templates" SET "key" = 'auto_listing_expiring' WHERE "key" = 'listing_expiry' AND NOT EXISTS (SELECT 1 FROM "email_templates" WHERE "key" = 'auto_listing_expiring');
