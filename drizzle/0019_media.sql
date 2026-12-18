CREATE TABLE "media_article_meta" (
	"page_id" uuid PRIMARY KEY NOT NULL,
	"category_id" uuid,
	"tags" text[] DEFAULT '{}'::text[] NOT NULL,
	"sources" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"featured" boolean DEFAULT false NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "media_categories" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "media_article_meta" ADD CONSTRAINT "media_article_meta_page_id_cms_pages_id_fk" FOREIGN KEY ("page_id") REFERENCES "public"."cms_pages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "media_article_meta" ADD CONSTRAINT "media_article_meta_category_id_media_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."media_categories"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "media_meta_category_idx" ON "media_article_meta" USING btree ("category_id");--> statement-breakpoint
CREATE INDEX "media_meta_tags_idx" ON "media_article_meta" USING gin ("tags");--> statement-breakpoint
CREATE UNIQUE INDEX "media_categories_slug_uq" ON "media_categories" USING btree ("slug");