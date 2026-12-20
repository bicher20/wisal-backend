ALTER TABLE "documents" ADD COLUMN "stored_bytes" integer;--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "original_bytes" integer;--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "encoding" text DEFAULT 'identity' NOT NULL;--> statement-breakpoint
CREATE INDEX "documents_sha256_idx" ON "documents" USING btree ("sha256");--> statement-breakpoint
CREATE INDEX "documents_storage_key_idx" ON "documents" USING btree ("storage_key");