CREATE TABLE "content_trash" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"target_type" text NOT NULL,
	"target_id" uuid NOT NULL,
	"rubric" text NOT NULL,
	"title" text NOT NULL,
	"previous_status" text NOT NULL,
	"reason" text,
	"snapshot" jsonb,
	"deleted_by_id" uuid,
	"deleted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"purge_after" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "content_trash" ADD CONSTRAINT "content_trash_deleted_by_id_users_id_fk" FOREIGN KEY ("deleted_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "content_trash_target_uq" ON "content_trash" USING btree ("target_type","target_id");--> statement-breakpoint
CREATE INDEX "content_trash_purge_idx" ON "content_trash" USING btree ("purge_after");