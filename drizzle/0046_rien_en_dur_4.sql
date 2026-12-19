ALTER TABLE "project_events" ADD COLUMN "message_key" text;--> statement-breakpoint
ALTER TABLE "project_events" ADD COLUMN "message_vars" jsonb;--> statement-breakpoint
ALTER TABLE "supply_order_events" ADD COLUMN "message_key" text;--> statement-breakpoint
ALTER TABLE "supply_order_events" ADD COLUMN "message_vars" jsonb;