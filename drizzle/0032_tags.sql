CREATE TYPE "public"."crm_label_color" AS ENUM('blue', 'green', 'orange', 'red', 'purple', 'gray');--> statement-breakpoint
CREATE TYPE "public"."tag_facet" AS ENUM('specialty', 'skill', 'theme', 'clinical_use', 'space');--> statement-breakpoint
CREATE TYPE "public"."tag_link_origin" AS ENUM('manual', 'derived');--> statement-breakpoint
CREATE TYPE "public"."tag_status" AS ENUM('active', 'archived');--> statement-breakpoint
CREATE TYPE "public"."tag_target" AS ENUM('listing', 'candidate', 'course', 'page', 'product', 'inspiration');--> statement-breakpoint
CREATE TABLE "crm_label_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"label_id" uuid NOT NULL,
	"lead_id" uuid,
	"organization_id" uuid,
	"created_by_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "crm_label_links_one_target" CHECK (num_nonnulls("crm_label_links"."lead_id", "crm_label_links"."organization_id") = 1)
);
--> statement-breakpoint
CREATE TABLE "crm_labels" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"color" "crm_label_color" DEFAULT 'blue' NOT NULL,
	"archived" boolean DEFAULT false NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "tag_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tag_id" uuid NOT NULL,
	"target" "tag_target" NOT NULL,
	"listing_id" uuid,
	"candidate_id" uuid,
	"course_id" uuid,
	"page_id" uuid,
	"product_id" uuid,
	"inspiration_id" uuid,
	"origin" "tag_link_origin" DEFAULT 'manual' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tag_links_one_target" CHECK (num_nonnulls("tag_links"."listing_id", "tag_links"."candidate_id", "tag_links"."course_id", "tag_links"."page_id", "tag_links"."product_id", "tag_links"."inspiration_id") = 1),
	CONSTRAINT "tag_links_target_matches" CHECK (("tag_links"."target" = 'listing' and "tag_links"."listing_id" is not null) or ("tag_links"."target" = 'candidate' and "tag_links"."candidate_id" is not null) or ("tag_links"."target" = 'course' and "tag_links"."course_id" is not null) or ("tag_links"."target" = 'page' and "tag_links"."page_id" is not null) or ("tag_links"."target" = 'product' and "tag_links"."product_id" is not null) or ("tag_links"."target" = 'inspiration' and "tag_links"."inspiration_id" is not null))
);
--> statement-breakpoint
CREATE TABLE "tags" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"slug" text NOT NULL,
	"facet" "tag_facet" NOT NULL,
	"label_fr" text NOT NULL,
	"label_ar" text,
	"description" text,
	"norm" text NOT NULL,
	"synonyms" text[] DEFAULT '{}'::text[] NOT NULL,
	"source_keys" text[] DEFAULT '{}'::text[] NOT NULL,
	"status" "tag_status" DEFAULT 'active' NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"merged_into_id" uuid,
	"created_by_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tags_label_not_empty" CHECK (length(trim("tags"."label_fr")) > 0),
	CONSTRAINT "tags_not_merged_into_self" CHECK ("tags"."merged_into_id" is null or "tags"."merged_into_id" <> "tags"."id")
);
--> statement-breakpoint
ALTER TABLE "crm_label_links" ADD CONSTRAINT "crm_label_links_label_id_crm_labels_id_fk" FOREIGN KEY ("label_id") REFERENCES "public"."crm_labels"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "crm_label_links" ADD CONSTRAINT "crm_label_links_lead_id_leads_id_fk" FOREIGN KEY ("lead_id") REFERENCES "public"."leads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "crm_label_links" ADD CONSTRAINT "crm_label_links_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "crm_label_links" ADD CONSTRAINT "crm_label_links_created_by_id_users_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tag_links" ADD CONSTRAINT "tag_links_tag_id_tags_id_fk" FOREIGN KEY ("tag_id") REFERENCES "public"."tags"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tag_links" ADD CONSTRAINT "tag_links_listing_id_listings_id_fk" FOREIGN KEY ("listing_id") REFERENCES "public"."listings"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tag_links" ADD CONSTRAINT "tag_links_candidate_id_candidate_profiles_user_id_fk" FOREIGN KEY ("candidate_id") REFERENCES "public"."candidate_profiles"("user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tag_links" ADD CONSTRAINT "tag_links_course_id_academy_courses_id_fk" FOREIGN KEY ("course_id") REFERENCES "public"."academy_courses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tag_links" ADD CONSTRAINT "tag_links_page_id_cms_pages_id_fk" FOREIGN KEY ("page_id") REFERENCES "public"."cms_pages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tag_links" ADD CONSTRAINT "tag_links_product_id_supply_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."supply_products"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tag_links" ADD CONSTRAINT "tag_links_inspiration_id_inspirations_id_fk" FOREIGN KEY ("inspiration_id") REFERENCES "public"."inspirations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tags" ADD CONSTRAINT "tags_merged_into_id_tags_id_fk" FOREIGN KEY ("merged_into_id") REFERENCES "public"."tags"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tags" ADD CONSTRAINT "tags_created_by_id_users_id_fk" FOREIGN KEY ("created_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "crm_label_links_lead_uq" ON "crm_label_links" USING btree ("lead_id","label_id") WHERE "crm_label_links"."lead_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "crm_label_links_org_uq" ON "crm_label_links" USING btree ("organization_id","label_id") WHERE "crm_label_links"."organization_id" is not null;--> statement-breakpoint
CREATE INDEX "crm_label_links_label_idx" ON "crm_label_links" USING btree ("label_id");--> statement-breakpoint
CREATE UNIQUE INDEX "crm_labels_name_uq" ON "crm_labels" USING btree (lower("name"));--> statement-breakpoint
CREATE UNIQUE INDEX "tag_links_listing_uq" ON "tag_links" USING btree ("listing_id","tag_id") WHERE "tag_links"."listing_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "tag_links_candidate_uq" ON "tag_links" USING btree ("candidate_id","tag_id") WHERE "tag_links"."candidate_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "tag_links_course_uq" ON "tag_links" USING btree ("course_id","tag_id") WHERE "tag_links"."course_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "tag_links_page_uq" ON "tag_links" USING btree ("page_id","tag_id") WHERE "tag_links"."page_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "tag_links_product_uq" ON "tag_links" USING btree ("product_id","tag_id") WHERE "tag_links"."product_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "tag_links_inspiration_uq" ON "tag_links" USING btree ("inspiration_id","tag_id") WHERE "tag_links"."inspiration_id" is not null;--> statement-breakpoint
CREATE INDEX "tag_links_tag_target_idx" ON "tag_links" USING btree ("tag_id","target");--> statement-breakpoint
CREATE UNIQUE INDEX "tags_slug_uq" ON "tags" USING btree ("slug");--> statement-breakpoint
CREATE UNIQUE INDEX "tags_facet_norm_uq" ON "tags" USING btree ("facet","norm");--> statement-breakpoint
CREATE INDEX "tags_facet_status_idx" ON "tags" USING btree ("facet","status","sort_order");--> statement-breakpoint
CREATE INDEX "tags_synonyms_idx" ON "tags" USING gin ("synonyms");--> statement-breakpoint
CREATE INDEX "tags_source_keys_idx" ON "tags" USING gin ("source_keys");