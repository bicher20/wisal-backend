CREATE TYPE "public"."payable_type" AS ENUM('supply_order', 'credit_pack', 'promotion', 'academy_registration');--> statement-breakpoint
CREATE TYPE "public"."payment_provider" AS ENUM('cmi');--> statement-breakpoint
CREATE TYPE "public"."payment_status" AS ENUM('created', 'paid', 'failed', 'expired', 'cancelled', 'refunded');--> statement-breakpoint
CREATE TYPE "public"."supply_promo_kind" AS ENUM('percent', 'fixed');--> statement-breakpoint
CREATE TYPE "public"."supply_order_status" AS ENUM('pending', 'confirmed', 'shipped', 'delivered', 'cancelled');--> statement-breakpoint
CREATE TYPE "public"."supply_payment_method" AS ENUM('cod', 'cmi');--> statement-breakpoint
CREATE TYPE "public"."supply_payment_state" AS ENUM('unpaid', 'pending', 'paid', 'failed', 'refunded');--> statement-breakpoint
CREATE TYPE "public"."supply_product_status" AS ENUM('draft', 'active', 'archived');--> statement-breakpoint
CREATE TABLE "credit_pack_orders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"pack_key" text NOT NULL,
	"label" text NOT NULL,
	"credits" integer NOT NULL,
	"price_cents" integer NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "payment_events" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"payment_id" uuid,
	"reference" text,
	"source" text NOT NULL,
	"hash_valid" boolean,
	"outcome" text NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "payments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"reference" text NOT NULL,
	"provider" "payment_provider" DEFAULT 'cmi' NOT NULL,
	"payable_type" "payable_type" NOT NULL,
	"payable_id" text NOT NULL,
	"user_id" uuid,
	"payer_email" text NOT NULL,
	"amount_cents" integer NOT NULL,
	"currency" text DEFAULT 'MAD' NOT NULL,
	"status" "payment_status" DEFAULT 'created' NOT NULL,
	"provider_trans_id" text,
	"proc_return_code" text,
	"failure_reason" text,
	"callback_count" integer DEFAULT 0 NOT NULL,
	"paid_at" timestamp with time zone,
	"expires_at" timestamp with time zone NOT NULL,
	"refunded_at" timestamp with time zone,
	"refund_note" text,
	"refunded_by_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payments_amount_positive" CHECK ("payments"."amount_cents" > 0)
);
--> statement-breakpoint
CREATE TABLE "supply_cart_items" (
	"cart_id" uuid NOT NULL,
	"variant_id" uuid NOT NULL,
	"qty" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "supply_cart_items_cart_id_variant_id_pk" PRIMARY KEY("cart_id","variant_id"),
	CONSTRAINT "supply_cart_qty" CHECK ("supply_cart_items"."qty" between 1 and 999)
);
--> statement-breakpoint
CREATE TABLE "supply_carts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid,
	"token_hash" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "supply_categories" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"parent_id" uuid,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "supply_flash_sale_products" (
	"flash_sale_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	CONSTRAINT "supply_flash_sale_products_flash_sale_id_product_id_pk" PRIMARY KEY("flash_sale_id","product_id")
);
--> statement-breakpoint
CREATE TABLE "supply_flash_sales" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"discount_percent" integer NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "supply_order_events" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"order_id" uuid NOT NULL,
	"status" text NOT NULL,
	"note" text,
	"actor_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "supply_order_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"order_id" uuid NOT NULL,
	"product_id" uuid,
	"variant_id" uuid,
	"product_name" text NOT NULL,
	"variant_label" text NOT NULL,
	"sku" text NOT NULL,
	"unit_price_cents" integer NOT NULL,
	"qty" integer NOT NULL,
	"line_total_cents" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "supply_orders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code" text NOT NULL,
	"user_id" uuid,
	"first_name" text NOT NULL,
	"last_name" text NOT NULL,
	"email" text NOT NULL,
	"phone" text NOT NULL,
	"address" text NOT NULL,
	"city" text NOT NULL,
	"postal_code" text,
	"note" text,
	"subtotal_cents" integer NOT NULL,
	"discount_cents" integer DEFAULT 0 NOT NULL,
	"shipping_cents" integer DEFAULT 0 NOT NULL,
	"total_cents" integer NOT NULL,
	"promo_code_id" uuid,
	"promo_code" text,
	"payment_method" "supply_payment_method" NOT NULL,
	"payment_state" "supply_payment_state" DEFAULT 'unpaid' NOT NULL,
	"status" "supply_order_status" DEFAULT 'pending' NOT NULL,
	"stock_released" boolean DEFAULT false NOT NULL,
	"seller_name" text NOT NULL,
	"cancel_reason" text,
	"tracking_number" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "supply_orders_total" CHECK ("supply_orders"."total_cents" = "supply_orders"."subtotal_cents" - "supply_orders"."discount_cents" + "supply_orders"."shipping_cents" and "supply_orders"."total_cents" >= 0)
);
--> statement-breakpoint
CREATE TABLE "supply_price_tiers" (
	"variant_id" uuid NOT NULL,
	"min_qty" integer NOT NULL,
	"unit_price_cents" integer NOT NULL,
	CONSTRAINT "supply_price_tiers_variant_id_min_qty_pk" PRIMARY KEY("variant_id","min_qty"),
	CONSTRAINT "supply_tiers_min_qty" CHECK ("supply_price_tiers"."min_qty" >= 2),
	CONSTRAINT "supply_tiers_price_pos" CHECK ("supply_price_tiers"."unit_price_cents" > 0)
);
--> statement-breakpoint
CREATE TABLE "supply_product_images" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"product_id" uuid NOT NULL,
	"storage_key" text NOT NULL,
	"width" integer NOT NULL,
	"height" integer NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "supply_products" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"brand" text,
	"description" text DEFAULT '' NOT NULL,
	"category_id" uuid,
	"status" "supply_product_status" DEFAULT 'draft' NOT NULL,
	"featured" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "supply_promo_codes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code" text NOT NULL,
	"kind" "supply_promo_kind" NOT NULL,
	"value" integer NOT NULL,
	"min_subtotal_cents" integer DEFAULT 0 NOT NULL,
	"max_uses" integer,
	"used_count" integer DEFAULT 0 NOT NULL,
	"once_per_customer" boolean DEFAULT true NOT NULL,
	"starts_at" timestamp with time zone,
	"expires_at" timestamp with time zone,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "supply_promo_used_le_max" CHECK ("supply_promo_codes"."max_uses" is null or "supply_promo_codes"."used_count" <= "supply_promo_codes"."max_uses")
);
--> statement-breakpoint
CREATE TABLE "supply_promo_usages" (
	"promo_code_id" uuid NOT NULL,
	"customer_key" text NOT NULL,
	"order_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "supply_promo_usages_promo_code_id_customer_key_pk" PRIMARY KEY("promo_code_id","customer_key")
);
--> statement-breakpoint
CREATE TABLE "supply_quotes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"number" text NOT NULL,
	"user_id" uuid NOT NULL,
	"lines" jsonb NOT NULL,
	"subtotal_cents" integer NOT NULL,
	"valid_until" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "supply_reviews" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"product_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"rating" integer NOT NULL,
	"comment" text,
	"hidden" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "supply_reviews_rating" CHECK ("supply_reviews"."rating" between 1 and 5)
);
--> statement-breakpoint
CREATE TABLE "supply_shipping_cities" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"city" text NOT NULL,
	"fee_cents" integer NOT NULL,
	"active" boolean DEFAULT true NOT NULL
);
--> statement-breakpoint
CREATE TABLE "supply_variants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"product_id" uuid NOT NULL,
	"sku" text NOT NULL,
	"label" text NOT NULL,
	"price_cents" integer NOT NULL,
	"compare_at_cents" integer,
	"stock" integer DEFAULT 0 NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "supply_variants_stock_nonneg" CHECK ("supply_variants"."stock" >= 0),
	CONSTRAINT "supply_variants_price_pos" CHECK ("supply_variants"."price_cents" > 0)
);
--> statement-breakpoint
CREATE TABLE "supply_wishlist" (
	"user_id" uuid NOT NULL,
	"product_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "supply_wishlist_user_id_product_id_pk" PRIMARY KEY("user_id","product_id")
);
--> statement-breakpoint
ALTER TABLE "credit_pack_orders" ADD CONSTRAINT "credit_pack_orders_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_events" ADD CONSTRAINT "payment_events_payment_id_payments_id_fk" FOREIGN KEY ("payment_id") REFERENCES "public"."payments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_refunded_by_id_users_id_fk" FOREIGN KEY ("refunded_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supply_cart_items" ADD CONSTRAINT "supply_cart_items_cart_id_supply_carts_id_fk" FOREIGN KEY ("cart_id") REFERENCES "public"."supply_carts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supply_cart_items" ADD CONSTRAINT "supply_cart_items_variant_id_supply_variants_id_fk" FOREIGN KEY ("variant_id") REFERENCES "public"."supply_variants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supply_carts" ADD CONSTRAINT "supply_carts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supply_categories" ADD CONSTRAINT "supply_categories_parent_id_supply_categories_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."supply_categories"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supply_flash_sale_products" ADD CONSTRAINT "supply_flash_sale_products_flash_sale_id_supply_flash_sales_id_fk" FOREIGN KEY ("flash_sale_id") REFERENCES "public"."supply_flash_sales"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supply_flash_sale_products" ADD CONSTRAINT "supply_flash_sale_products_product_id_supply_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."supply_products"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supply_order_events" ADD CONSTRAINT "supply_order_events_order_id_supply_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."supply_orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supply_order_events" ADD CONSTRAINT "supply_order_events_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supply_order_items" ADD CONSTRAINT "supply_order_items_order_id_supply_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."supply_orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supply_order_items" ADD CONSTRAINT "supply_order_items_product_id_supply_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."supply_products"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supply_order_items" ADD CONSTRAINT "supply_order_items_variant_id_supply_variants_id_fk" FOREIGN KEY ("variant_id") REFERENCES "public"."supply_variants"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supply_orders" ADD CONSTRAINT "supply_orders_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supply_orders" ADD CONSTRAINT "supply_orders_promo_code_id_supply_promo_codes_id_fk" FOREIGN KEY ("promo_code_id") REFERENCES "public"."supply_promo_codes"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supply_price_tiers" ADD CONSTRAINT "supply_price_tiers_variant_id_supply_variants_id_fk" FOREIGN KEY ("variant_id") REFERENCES "public"."supply_variants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supply_product_images" ADD CONSTRAINT "supply_product_images_product_id_supply_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."supply_products"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supply_products" ADD CONSTRAINT "supply_products_category_id_supply_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."supply_categories"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supply_promo_usages" ADD CONSTRAINT "supply_promo_usages_promo_code_id_supply_promo_codes_id_fk" FOREIGN KEY ("promo_code_id") REFERENCES "public"."supply_promo_codes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supply_promo_usages" ADD CONSTRAINT "supply_promo_usages_order_id_supply_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."supply_orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supply_quotes" ADD CONSTRAINT "supply_quotes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supply_reviews" ADD CONSTRAINT "supply_reviews_product_id_supply_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."supply_products"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supply_reviews" ADD CONSTRAINT "supply_reviews_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supply_variants" ADD CONSTRAINT "supply_variants_product_id_supply_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."supply_products"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supply_wishlist" ADD CONSTRAINT "supply_wishlist_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supply_wishlist" ADD CONSTRAINT "supply_wishlist_product_id_supply_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."supply_products"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "credit_pack_orders_user_idx" ON "credit_pack_orders" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "payment_events_payment_idx" ON "payment_events" USING btree ("payment_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "payments_reference_uq" ON "payments" USING btree ("reference");--> statement-breakpoint
CREATE INDEX "payments_payable_idx" ON "payments" USING btree ("payable_type","payable_id");--> statement-breakpoint
CREATE INDEX "payments_status_expires_idx" ON "payments" USING btree ("status","expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "supply_carts_user_uq" ON "supply_carts" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "supply_carts_token_uq" ON "supply_carts" USING btree ("token_hash");--> statement-breakpoint
CREATE UNIQUE INDEX "supply_categories_slug_uq" ON "supply_categories" USING btree ("slug");--> statement-breakpoint
CREATE INDEX "supply_order_events_order_idx" ON "supply_order_events" USING btree ("order_id","created_at");--> statement-breakpoint
CREATE INDEX "supply_order_items_order_idx" ON "supply_order_items" USING btree ("order_id");--> statement-breakpoint
CREATE UNIQUE INDEX "supply_orders_code_uq" ON "supply_orders" USING btree ("code");--> statement-breakpoint
CREATE INDEX "supply_orders_user_idx" ON "supply_orders" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "supply_orders_status_idx" ON "supply_orders" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "supply_product_images_product_idx" ON "supply_product_images" USING btree ("product_id","position");--> statement-breakpoint
CREATE UNIQUE INDEX "supply_products_slug_uq" ON "supply_products" USING btree ("slug");--> statement-breakpoint
CREATE INDEX "supply_products_cat_status_idx" ON "supply_products" USING btree ("category_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "supply_promo_codes_code_uq" ON "supply_promo_codes" USING btree ("code");--> statement-breakpoint
CREATE UNIQUE INDEX "supply_quotes_number_uq" ON "supply_quotes" USING btree ("number");--> statement-breakpoint
CREATE INDEX "supply_quotes_user_idx" ON "supply_quotes" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "supply_reviews_user_product_uq" ON "supply_reviews" USING btree ("product_id","user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "supply_shipping_cities_city_uq" ON "supply_shipping_cities" USING btree ("city");--> statement-breakpoint
CREATE UNIQUE INDEX "supply_variants_sku_uq" ON "supply_variants" USING btree ("sku");--> statement-breakpoint
CREATE INDEX "supply_variants_product_idx" ON "supply_variants" USING btree ("product_id");