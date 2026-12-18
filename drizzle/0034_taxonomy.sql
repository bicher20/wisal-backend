CREATE TYPE "public"."taxonomy_status" AS ENUM('active', 'archived');--> statement-breakpoint
CREATE TABLE "taxonomy_terms" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"scheme" text NOT NULL,
	"parent_id" uuid,
	"code" text NOT NULL,
	"slug" text NOT NULL,
	"label_fr" text NOT NULL,
	"label_ar" text,
	"description" text,
	"icon" text,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"status" "taxonomy_status" DEFAULT 'active' NOT NULL,
	"locked" boolean DEFAULT false NOT NULL,
	"seo_title" text,
	"seo_description" text,
	"merged_into_id" uuid,
	"created_by_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "taxonomy_code_format" CHECK ("taxonomy_terms"."code" ~ '^[a-z0-9_]{1,60}$'),
	CONSTRAINT "taxonomy_not_own_parent" CHECK ("taxonomy_terms"."parent_id" is null or "taxonomy_terms"."parent_id" <> "taxonomy_terms"."id"),
	CONSTRAINT "taxonomy_label_not_empty" CHECK (length(trim("taxonomy_terms"."label_fr")) > 0)
);
--> statement-breakpoint
ALTER TABLE "taxonomy_terms" ADD CONSTRAINT "taxonomy_terms_parent_id_taxonomy_terms_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."taxonomy_terms"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "taxonomy_terms" ADD CONSTRAINT "taxonomy_terms_merged_into_id_taxonomy_terms_id_fk" FOREIGN KEY ("merged_into_id") REFERENCES "public"."taxonomy_terms"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "taxonomy_terms" ADD CONSTRAINT "taxonomy_terms_created_by_id_users_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "taxonomy_scheme_code_uq" ON "taxonomy_terms" USING btree ("scheme","code");--> statement-breakpoint
CREATE UNIQUE INDEX "taxonomy_scheme_slug_uq" ON "taxonomy_terms" USING btree ("scheme","slug");--> statement-breakpoint
CREATE INDEX "taxonomy_scheme_parent_idx" ON "taxonomy_terms" USING btree ("scheme","parent_id","sort_order");