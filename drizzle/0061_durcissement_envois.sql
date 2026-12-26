-- Ajouté à la main (B8-7). Verrou occupé plus de 5 s : la migration s'annule entière au lieu de bloquer l'API en attendant ; `migrate` réessaie.
-- Vaut jusqu'à la fin de la transaction, donc aussi pour les migrations qui suivent dans la même mise à jour.
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
CREATE TABLE "idempotency_keys" (
	"user_id" uuid NOT NULL,
	"route" text NOT NULL,
	"key" text NOT NULL,
	"content_hash" text NOT NULL,
	"status" integer NOT NULL,
	"response" json,
	"state" text DEFAULT 'done' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "idempotency_keys_user_id_route_key_pk" PRIMARY KEY("user_id","route","key"),
	CONSTRAINT "idempotency_keys_state_ck" CHECK ("idempotency_keys"."state" in ('done', 'finishing', 'failed'))
);
--> statement-breakpoint
DROP INDEX "partners_organization_uq";--> statement-breakpoint
ALTER TABLE "email_deliveries" ADD COLUMN "user_id" uuid;--> statement-breakpoint
ALTER TABLE "idempotency_keys" ADD CONSTRAINT "idempotency_keys_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idempotency_keys_created_idx" ON "idempotency_keys" USING btree ("created_at");--> statement-breakpoint
ALTER TABLE "email_deliveries" ADD CONSTRAINT "email_deliveries_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "partners_organization_active_uq" ON "partners" USING btree ("organization_id") WHERE "partners"."active";--> statement-breakpoint
CREATE INDEX "email_deliveries_user_idx" ON "email_deliveries" USING btree ("user_id");--> statement-breakpoint
ALTER TABLE "listings" ADD CONSTRAINT "listings_price_ck" CHECK (price >= 0);--> statement-breakpoint
ALTER TABLE "listings" ADD CONSTRAINT "listings_surface_ck" CHECK (surface_m2 >= 0);--> statement-breakpoint
ALTER TABLE "credit_pack_orders" ADD CONSTRAINT "credit_pack_orders_credits_ck" CHECK (credits > 0);--> statement-breakpoint
ALTER TABLE "credit_pack_orders" ADD CONSTRAINT "credit_pack_orders_price_ck" CHECK (price_cents >= 0);--> statement-breakpoint
ALTER TABLE "credit_pack_orders" ADD CONSTRAINT "credit_pack_orders_status_ck" CHECK (status in ('pending', 'paid', 'cancelled', 'refunded'));--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_currency_ck" CHECK (currency = 'MAD');--> statement-breakpoint
ALTER TABLE "supply_flash_sales" ADD CONSTRAINT "supply_flash_sales_discount_ck" CHECK (discount_percent between 1 and 90);--> statement-breakpoint
ALTER TABLE "supply_flash_sales" ADD CONSTRAINT "supply_flash_sales_dates_ck" CHECK (ends_at > starts_at);--> statement-breakpoint
ALTER TABLE "supply_promo_codes" ADD CONSTRAINT "supply_promo_codes_value_ck" CHECK (value > 0);--> statement-breakpoint
ALTER TABLE "supply_promo_codes" ADD CONSTRAINT "supply_promo_codes_percent_ck" CHECK (kind <> 'percent' or value <= 90);--> statement-breakpoint
ALTER TABLE "supply_promo_codes" ADD CONSTRAINT "supply_promo_codes_dates_ck" CHECK (expires_at > starts_at);--> statement-breakpoint
ALTER TABLE "supply_promo_codes" ADD CONSTRAINT "supply_promo_codes_min_ck" CHECK (min_subtotal_cents >= 0);