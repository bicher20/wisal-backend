ALTER TYPE "public"."email_delivery_status" ADD VALUE 'deferred';--> statement-breakpoint
ALTER TYPE "public"."email_delivery_status" ADD VALUE 'delivered';--> statement-breakpoint
ALTER TYPE "public"."email_delivery_status" ADD VALUE 'bounced';--> statement-breakpoint
ALTER TYPE "public"."email_delivery_status" ADD VALUE 'complained';--> statement-breakpoint
ALTER TYPE "public"."email_delivery_status" ADD VALUE 'delivery_failed';--> statement-breakpoint
ALTER TYPE "public"."email_delivery_status" ADD VALUE 'suppressed';--> statement-breakpoint
ALTER TYPE "public"."team_notification_category" ADD VALUE 'email_quota';--> statement-breakpoint
CREATE TABLE "email_suppressions" (
	"email" text PRIMARY KEY NOT NULL,
	"reason" text NOT NULL,
	"detail" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "email_suppressions_reason_chk" CHECK ("email_suppressions"."reason" in ('bounce', 'complaint', 'unsubscribe', 'manual'))
);
--> statement-breakpoint
CREATE TABLE "email_usage" (
	"kind" text NOT NULL,
	"period" text NOT NULL,
	"count" integer DEFAULT 0 NOT NULL,
	"alerted_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "email_usage_kind_period_pk" PRIMARY KEY("kind","period"),
	CONSTRAINT "email_usage_kind_chk" CHECK ("email_usage"."kind" in ('day', 'month'))
);
--> statement-breakpoint
ALTER TABLE "email_deliveries" ADD COLUMN "priority" text DEFAULT 'business' NOT NULL;--> statement-breakpoint
ALTER TABLE "email_deliveries" ADD COLUMN "audience" text DEFAULT 'team' NOT NULL;--> statement-breakpoint
ALTER TABLE "email_deliveries" ADD COLUMN "deferred_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "email_deliveries" ADD COLUMN "last_event" text;--> statement-breakpoint
ALTER TABLE "email_deliveries" ADD COLUMN "last_event_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "email_deliveries" ADD COLUMN "payload" jsonb;--> statement-breakpoint
ALTER TABLE "email_deliveries" ADD COLUMN "resent_from_id" uuid;--> statement-breakpoint
CREATE INDEX "email_deliveries_provider_idx" ON "email_deliveries" USING btree ("provider_id");