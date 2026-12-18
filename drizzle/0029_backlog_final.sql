ALTER TYPE "public"."academy_registration_status" ADD VALUE 'pending_payment';--> statement-breakpoint
CREATE TABLE "promotion_orders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"listing_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"offer_key" text NOT NULL,
	"label" text NOT NULL,
	"days" integer NOT NULL,
	"priority" integer NOT NULL,
	"price_cents" integer NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"promotion_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "promotion_orders_price_pos" CHECK ("promotion_orders"."price_cents" > 0),
	CONSTRAINT "promotion_orders_days_pos" CHECK ("promotion_orders"."days" between 1 and 365)
);
--> statement-breakpoint
ALTER TABLE "academy_registrations" ADD COLUMN "payment_due_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "academy_registrations" ADD COLUMN "paid_online" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "supply_order_items" ADD COLUMN "vat_rate_bp" integer DEFAULT 2000 NOT NULL;--> statement-breakpoint
ALTER TABLE "supply_products" ADD COLUMN "vat_rate_bp" integer DEFAULT 2000 NOT NULL;--> statement-breakpoint
ALTER TABLE "promotion_orders" ADD CONSTRAINT "promotion_orders_listing_id_listings_id_fk" FOREIGN KEY ("listing_id") REFERENCES "public"."listings"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "promotion_orders" ADD CONSTRAINT "promotion_orders_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "promotion_orders" ADD CONSTRAINT "promotion_orders_promotion_id_listing_promotions_id_fk" FOREIGN KEY ("promotion_id") REFERENCES "public"."listing_promotions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "promotion_orders_user_idx" ON "promotion_orders" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "promotion_orders_listing_idx" ON "promotion_orders" USING btree ("listing_id");--> statement-breakpoint
CREATE INDEX "academy_registrations_due_idx" ON "academy_registrations" USING btree ("status","payment_due_at");--> statement-breakpoint
CREATE INDEX "supply_quotes_created_idx" ON "supply_quotes" USING btree ("created_at");--> statement-breakpoint
ALTER TABLE "supply_products" ADD CONSTRAINT "supply_products_vat_rate" CHECK ("supply_products"."vat_rate_bp" between 0 and 10000);