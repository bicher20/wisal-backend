ALTER TYPE "public"."credit_reason" ADD VALUE 'refund';--> statement-breakpoint
ALTER TYPE "public"."team_notification_category" ADD VALUE 'system_alert';--> statement-breakpoint
ALTER TYPE "public"."team_notification_category" ADD VALUE 'payment_refund';--> statement-breakpoint
ALTER TABLE "outbox" ADD COLUMN "outages" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "outbox" ADD COLUMN "requeued_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "outbox" ADD COLUMN "alerted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "outbox" ADD COLUMN "acknowledged_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "outbox" ADD COLUMN "acknowledged_by_id" uuid;--> statement-breakpoint
ALTER TABLE "outbox" ADD CONSTRAINT "outbox_acknowledged_by_id_users_id_fk" FOREIGN KEY ("acknowledged_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;