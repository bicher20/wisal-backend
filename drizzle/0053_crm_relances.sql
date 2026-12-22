ALTER TYPE "public"."lead_event_type" ADD VALUE 'recontact_due';--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN "recontact_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "leads_recontact_idx" ON "leads" USING btree ("recontact_at") WHERE "leads"."recontact_at" is not null;