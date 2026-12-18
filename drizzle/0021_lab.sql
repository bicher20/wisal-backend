CREATE TYPE "public"."lab_order_status" AS ENUM('sent', 'received', 'in_production', 'try_in', 'shipped', 'delivered', 'cancelled');--> statement-breakpoint
CREATE TABLE "lab_order_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"order_id" uuid NOT NULL,
	"status" "lab_order_status" NOT NULL,
	"actor_id" uuid,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "lab_order_messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"order_id" uuid NOT NULL,
	"author_id" uuid,
	"from_lab" boolean NOT NULL,
	"body" text NOT NULL,
	"read_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "lab_orders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"reference" text NOT NULL,
	"lab_organization_id" uuid NOT NULL,
	"dentist_id" uuid NOT NULL,
	"patient_ref" text NOT NULL,
	"work_type" text NOT NULL,
	"teeth" smallint[] DEFAULT '{}'::smallint[] NOT NULL,
	"material" text,
	"shade_system" text,
	"shade" text,
	"due_date" date,
	"notes" text DEFAULT '' NOT NULL,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" "lab_order_status" DEFAULT 'sent' NOT NULL,
	"cancel_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "lab_orders_patient_ref_len" CHECK (char_length("lab_orders"."patient_ref") between 2 and 40)
);
--> statement-breakpoint
CREATE TABLE "lab_profile_photos" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"storage_key" text NOT NULL,
	"width" integer NOT NULL,
	"height" integer NOT NULL,
	"position" smallint DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "lab_profiles" (
	"organization_id" uuid PRIMARY KEY NOT NULL,
	"slug" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"work_types" text[] DEFAULT '{}'::text[] NOT NULL,
	"materials" text[] DEFAULT '{}'::text[] NOT NULL,
	"cities_served" text[] DEFAULT '{}'::text[] NOT NULL,
	"turnaround_days" smallint,
	"accepts_digital" boolean DEFAULT true NOT NULL,
	"phone" text,
	"website" text,
	"published" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "lab_order_events" ADD CONSTRAINT "lab_order_events_order_id_lab_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."lab_orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lab_order_events" ADD CONSTRAINT "lab_order_events_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lab_order_messages" ADD CONSTRAINT "lab_order_messages_order_id_lab_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."lab_orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lab_order_messages" ADD CONSTRAINT "lab_order_messages_author_id_users_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lab_orders" ADD CONSTRAINT "lab_orders_lab_organization_id_organizations_id_fk" FOREIGN KEY ("lab_organization_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lab_orders" ADD CONSTRAINT "lab_orders_dentist_id_users_id_fk" FOREIGN KEY ("dentist_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lab_profile_photos" ADD CONSTRAINT "lab_profile_photos_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lab_profiles" ADD CONSTRAINT "lab_profiles_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "lab_order_events_order_idx" ON "lab_order_events" USING btree ("order_id","created_at");--> statement-breakpoint
CREATE INDEX "lab_order_messages_order_idx" ON "lab_order_messages" USING btree ("order_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "lab_orders_reference_uq" ON "lab_orders" USING btree ("reference");--> statement-breakpoint
CREATE INDEX "lab_orders_lab_idx" ON "lab_orders" USING btree ("lab_organization_id","status","created_at");--> statement-breakpoint
CREATE INDEX "lab_orders_dentist_idx" ON "lab_orders" USING btree ("dentist_id","created_at");--> statement-breakpoint
CREATE INDEX "lab_profile_photos_org_idx" ON "lab_profile_photos" USING btree ("organization_id","position");--> statement-breakpoint
CREATE UNIQUE INDEX "lab_profiles_slug_uq" ON "lab_profiles" USING btree ("slug");--> statement-breakpoint
CREATE INDEX "lab_profiles_published_idx" ON "lab_profiles" USING btree ("published");