ALTER TABLE "leads" ALTER COLUMN "requester_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN "guest_name" text;--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN "guest_email" text;--> statement-breakpoint
ALTER TABLE "leads" ADD COLUMN "guest_phone" text;--> statement-breakpoint
CREATE INDEX "leads_guest_email_idx" ON "leads" USING btree ("guest_email");--> statement-breakpoint
ALTER TABLE "leads" ADD CONSTRAINT "leads_requester_or_guest_ck" CHECK ("leads"."requester_id" is not null or "leads"."guest_email" is not null);