-- Ajouté à la main : table occupée plus de 5 s, la migration s'annule au lieu de bloquer l'API ; `migrate` réessaie.
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "access_requests" ADD COLUMN "share_consent_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "access_requests" ADD COLUMN "share_consent_version" text;--> statement-breakpoint
ALTER TABLE "access_requests" ADD COLUMN "share_withdrawn_at" timestamp with time zone;