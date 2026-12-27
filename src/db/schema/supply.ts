/**
 * Wisal Supply : boutique de consommables dentaires à un seul vendeur (Wisal ou All Medical Dental, paramétrable),
 * sur le modèle d'allmedicaldental. Montants en centimes de dirham. Le prix payé est toujours recalculé côté serveur.
 */
import { sql } from 'drizzle-orm';
import { bigserial, boolean, check, index, integer, jsonb, pgEnum, pgTable, pgView, primaryKey, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { users } from '../schema.js';
import { taxonomyTerms } from './taxonomy.js';
import { reglesDe } from '../durcissement.js';
import { searchText } from '../search-types.js';
import { photoOrigine } from '../origine.js';

const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();
const updatedAt = () =>
  timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());

/** Catégories Fournitures : termes de la taxonomie (schéma `supply.category`, #50), vue en lecture seule (termes actifs). */
export const supplyCategories = pgView('supply_categories', {
  id: uuid('id').notNull(),
  parentId: uuid('parent_id'),
  slug: text('slug').notNull(),
  name: text('name').notNull(),
  position: integer('position').notNull(),
  /** Donnée d'exemple (démo client) : `taxonomy_terms.is_example`. */
  isExample: boolean('is_example').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
}).existing();

export const supplyProductStatus = pgEnum('supply_product_status', ['draft', 'active', 'archived']);

export const supplyProducts = pgTable(
  'supply_products',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    slug: text('slug').notNull(),
    name: text('name').notNull(),
    brand: text('brand'),
    description: text('description').notNull().default(''), // HTML nettoyé
    categoryId: uuid('category_id').references(() => taxonomyTerms.id, { onDelete: 'set null' }),
    status: supplyProductStatus('status').notNull().default('draft'),
    featured: boolean('featured').notNull().default(false),
    /** Taux de TVA en points de base (2000 = 20 %) : les prix saisis sont TTC, la TVA est ventilée sur les reçus et devis. */
    vatRateBp: integer('vat_rate_bp').notNull().default(2000),
    /** Donnée d'exemple (démo client) : badge « Exemple », supprimée par `seed:demo -- --supprimer` ou depuis l'admin. */
    isExample: boolean('is_example').notNull().default(false),
    /** Recherche (L8) : nom et marque en minuscules sans accents, indexés par trigrammes. */
    searchText: searchText('search_text').generatedAlwaysAs(sql`wisal_unaccent(lower(name || ' ' || coalesce(brand, '')))`),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('supply_products_slug_uq').on(t.slug),
    index('supply_products_cat_status_idx').on(t.categoryId, t.status),
    index('supply_products_search_text_trgm').using('gin', t.searchText.op('gin_trgm_ops')),
    check('supply_products_vat_rate', sql`${t.vatRateBp} between 0 and 10000`),
  ],
);

export const supplyProductImages = pgTable(
  'supply_product_images',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    productId: uuid('product_id')
      .notNull()
      .references(() => supplyProducts.id, { onDelete: 'cascade' }),
    storageKey: text('storage_key').notNull(),
    width: integer('width').notNull(),
    height: integer('height').notNull(),
    position: integer('position').notNull().default(0),
    /** Origine de l'image : voir src/db/origine.ts. */
    origine: photoOrigine('origine').notNull().default('photo'),
    createdAt: createdAt(),
  },
  (t) => [index('supply_product_images_product_idx').on(t.productId, t.position)],
);

/** Variante vendable (taille, conditionnement, couleur…). Le stock ne peut jamais être négatif. */
export const supplyVariants = pgTable(
  'supply_variants',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    productId: uuid('product_id')
      .notNull()
      .references(() => supplyProducts.id, { onDelete: 'cascade' }),
    sku: text('sku').notNull(),
    label: text('label').notNull(),
    priceCents: integer('price_cents').notNull(),
    compareAtCents: integer('compare_at_cents'),
    stock: integer('stock').notNull().default(0),
    active: boolean('active').notNull().default(true),
    position: integer('position').notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('supply_variants_sku_uq').on(t.sku),
    index('supply_variants_product_idx').on(t.productId),
    /** Recherche par référence (ILIKE) indexée par trigrammes (L8). */
    index('supply_variants_sku_trgm').using('gin', t.sku.op('gin_trgm_ops')),
    check('supply_variants_stock_nonneg', sql`${t.stock} >= 0`),
    check('supply_variants_price_pos', sql`${t.priceCents} > 0`),
  ],
);

/** Prix dégressifs : à partir de `minQty` unités, prix unitaire `unitPriceCents`. */
export const supplyPriceTiers = pgTable(
  'supply_price_tiers',
  {
    variantId: uuid('variant_id')
      .notNull()
      .references(() => supplyVariants.id, { onDelete: 'cascade' }),
    minQty: integer('min_qty').notNull(),
    unitPriceCents: integer('unit_price_cents').notNull(),
  },
  (t) => [primaryKey({ columns: [t.variantId, t.minQty] }), check('supply_tiers_min_qty', sql`${t.minQty} >= 2`), check('supply_tiers_price_pos', sql`${t.unitPriceCents} > 0`)],
);

export const promoKind = pgEnum('supply_promo_kind', ['percent', 'fixed']);

export const supplyPromoCodes = pgTable(
  'supply_promo_codes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    code: text('code').notNull(), // majuscules
    kind: promoKind('kind').notNull(),
    /** Pourcentage (1–90) ou montant fixe en centimes. */
    value: integer('value').notNull(),
    minSubtotalCents: integer('min_subtotal_cents').notNull().default(0),
    maxUses: integer('max_uses'),
    usedCount: integer('used_count').notNull().default(0),
    oncePerCustomer: boolean('once_per_customer').notNull().default(true),
    startsAt: timestamp('starts_at', { withTimezone: true }),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    active: boolean('active').notNull().default(true),
    /** Augmentée à chaque écriture de l'équipe : 409 si elle a changé depuis l'affichage. Les utilisations n'y touchent pas. */
    revision: integer('revision').notNull().default(1),
    /** Donnée d'exemple (démo client) : badge « Exemple », supprimée par `seed:demo -- --supprimer` ou depuis l'admin. */
    isExample: boolean('is_example').notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('supply_promo_codes_code_uq').on(t.code), check('supply_promo_used_le_max', sql`${t.maxUses} is null or ${t.usedCount} <= ${t.maxUses}`), ...reglesDe('supply_promo_codes')],
);

/** Ventes flash : remise en pourcentage sur une liste de produits, pendant une période. */
export const supplyFlashSales = pgTable('supply_flash_sales', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  discountPercent: integer('discount_percent').notNull(),
  startsAt: timestamp('starts_at', { withTimezone: true }).notNull(),
  endsAt: timestamp('ends_at', { withTimezone: true }).notNull(),
  active: boolean('active').notNull().default(true),
  /** Augmentée à chaque écriture de l'équipe : 409 si elle a changé depuis l'affichage. Les utilisations n'y touchent pas. */
  revision: integer('revision').notNull().default(1),
  /** Donnée d'exemple (démo client) : badge « Exemple », supprimée par `seed:demo -- --supprimer` ou depuis l'admin. */
  isExample: boolean('is_example').notNull().default(false),
  createdAt: createdAt(),
}, () => reglesDe('supply_flash_sales'));

export const supplyFlashSaleProducts = pgTable(
  'supply_flash_sale_products',
  {
    flashSaleId: uuid('flash_sale_id')
      .notNull()
      .references(() => supplyFlashSales.id, { onDelete: 'cascade' }),
    productId: uuid('product_id')
      .notNull()
      .references(() => supplyProducts.id, { onDelete: 'cascade' }),
  },
  (t) => [primaryKey({ columns: [t.flashSaleId, t.productId] })],
);

/** Frais de livraison par ville (la livraison gratuite au-delà d'un seuil est un paramètre). */
export const supplyShippingCities = pgTable(
  'supply_shipping_cities',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    city: text('city').notNull(),
    feeCents: integer('fee_cents').notNull(),
    active: boolean('active').notNull().default(true),
  },
  (t) => [uniqueIndex('supply_shipping_cities_city_uq').on(t.city)],
);

/** Panier côté serveur : d'un compte, ou d'un visiteur identifié par un jeton aléatoire (seule son empreinte est stockée). */
export const supplyCarts = pgTable(
  'supply_carts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('supply_carts_user_uq').on(t.userId), uniqueIndex('supply_carts_token_uq').on(t.tokenHash)],
);

export const supplyCartItems = pgTable(
  'supply_cart_items',
  {
    cartId: uuid('cart_id')
      .notNull()
      .references(() => supplyCarts.id, { onDelete: 'cascade' }),
    variantId: uuid('variant_id')
      .notNull()
      .references(() => supplyVariants.id, { onDelete: 'cascade' }),
    qty: integer('qty').notNull(),
    addedAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.cartId, t.variantId] }), check('supply_cart_qty', sql`${t.qty} between 1 and 999`)],
);

export const supplyOrderStatus = pgEnum('supply_order_status', ['pending', 'confirmed', 'shipped', 'delivered', 'cancelled']);
export const supplyPaymentMethod = pgEnum('supply_payment_method', ['cod', 'cmi']);
export const supplyPaymentState = pgEnum('supply_payment_state', ['unpaid', 'pending', 'paid', 'failed', 'refunded']);

export const supplyOrders = pgTable(
  'supply_orders',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    code: text('code').notNull(),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
    firstName: text('first_name').notNull(),
    lastName: text('last_name').notNull(),
    email: text('email').notNull(),
    phone: text('phone').notNull(),
    address: text('address').notNull(),
    city: text('city').notNull(),
    postalCode: text('postal_code'),
    note: text('note'),
    subtotalCents: integer('subtotal_cents').notNull(),
    discountCents: integer('discount_cents').notNull().default(0),
    shippingCents: integer('shipping_cents').notNull().default(0),
    totalCents: integer('total_cents').notNull(),
    promoCodeId: uuid('promo_code_id').references(() => supplyPromoCodes.id, { onDelete: 'set null' }),
    promoCode: text('promo_code'),
    paymentMethod: supplyPaymentMethod('payment_method').notNull(),
    paymentState: supplyPaymentState('payment_state').notNull().default('unpaid'),
    status: supplyOrderStatus('status').notNull().default('pending'),
    /** Le stock est réservé à la création ; il est rendu si la commande est annulée ou le paiement abandonné. */
    stockReleased: boolean('stock_released').notNull().default(false),
    sellerName: text('seller_name').notNull(),
    cancelReason: text('cancel_reason'),
    trackingNumber: text('tracking_number'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('supply_orders_code_uq').on(t.code),
    index('supply_orders_user_idx').on(t.userId, t.createdAt),
    index('supply_orders_status_idx').on(t.status, t.createdAt),
    check('supply_orders_total', sql`${t.totalCents} = ${t.subtotalCents} - ${t.discountCents} + ${t.shippingCents} and ${t.totalCents} >= 0`),
  ],
);

export const supplyOrderItems = pgTable(
  'supply_order_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => supplyOrders.id, { onDelete: 'cascade' }),
    productId: uuid('product_id').references(() => supplyProducts.id, { onDelete: 'set null' }),
    variantId: uuid('variant_id').references(() => supplyVariants.id, { onDelete: 'set null' }),
    productName: text('product_name').notNull(),
    variantLabel: text('variant_label').notNull(),
    sku: text('sku').notNull(),
    unitPriceCents: integer('unit_price_cents').notNull(),
    qty: integer('qty').notNull(),
    lineTotalCents: integer('line_total_cents').notNull(),
    /** Taux de TVA figé à la commande (points de base). */
    vatRateBp: integer('vat_rate_bp').notNull().default(2000),
  },
  (t) => [index('supply_order_items_order_idx').on(t.orderId)],
);

export const supplyOrderEvents = pgTable(
  'supply_order_events',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    orderId: uuid('order_id')
      .notNull()
      .references(() => supplyOrders.id, { onDelete: 'cascade' }),
    status: text('status').notNull(),
    note: text('note'),
    actorId: uuid('actor_id').references(() => users.id, { onDelete: 'set null' }),
    /** Texte du dictionnaire (historique.*) affiché quand `note` est vide : modifiable dans l'admin, variables dans message_vars. */
    messageKey: text('message_key'),
    messageVars: jsonb('message_vars').$type<Record<string, string | number>>(),
    createdAt: createdAt(),
  },
  (t) => [index('supply_order_events_order_idx').on(t.orderId, t.createdAt)],
);

/** Usage des codes promo par client (compte ou email) pour la règle « une fois par client ». */
export const supplyPromoUsages = pgTable(
  'supply_promo_usages',
  {
    promoCodeId: uuid('promo_code_id')
      .notNull()
      .references(() => supplyPromoCodes.id, { onDelete: 'cascade' }),
    customerKey: text('customer_key').notNull(), // user:<id> ou email:<adresse>
    orderId: uuid('order_id')
      .notNull()
      .references(() => supplyOrders.id, { onDelete: 'cascade' }),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.promoCodeId, t.customerKey] })],
);

/** Avis : uniquement par un client ayant reçu le produit (commande livrée). */
export const supplyReviews = pgTable(
  'supply_reviews',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    productId: uuid('product_id')
      .notNull()
      .references(() => supplyProducts.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    rating: integer('rating').notNull(),
    comment: text('comment'),
    hidden: boolean('hidden').notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('supply_reviews_user_product_uq').on(t.productId, t.userId), check('supply_reviews_rating', sql`${t.rating} between 1 and 5`)],
);

export const supplyWishlist = pgTable(
  'supply_wishlist',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    productId: uuid('product_id')
      .notNull()
      .references(() => supplyProducts.id, { onDelete: 'cascade' }),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.productId] })],
);

/** Ligne de devis figée (TTC) ; `vatRateBp` absent sur les devis antérieurs à la TVA par produit (20 % par défaut). */
export type QuoteLine = { productName: string; variantLabel: string; sku: string; unitPriceCents: number; qty: number; lineTotalCents: number; vatRateBp?: number };

/** Devis PDF : prix figés au moment de la demande, valables un nombre de jours paramétrable. */
export const supplyQuotes = pgTable(
  'supply_quotes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    number: text('number').notNull(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    lines: jsonb('lines').$type<QuoteLine[]>().notNull(),
    subtotalCents: integer('subtotal_cents').notNull(),
    validUntil: timestamp('valid_until', { withTimezone: true }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('supply_quotes_number_uq').on(t.number), index('supply_quotes_user_idx').on(t.userId, t.createdAt), index('supply_quotes_created_idx').on(t.createdAt)],
);
