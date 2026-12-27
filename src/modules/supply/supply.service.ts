/**
 * Wisal Supply : catalogue, panier, commande (paiement à la livraison ou carte CMI), suivi, avis, liste d'envies, devis.
 * Règles clés : prix recalculés côté serveur, stock réservé atomiquement à la commande (jamais négatif), accès d'un invité
 * à sa commande par code + email uniquement.
 */
import { historyText, listLabels, textOf } from '../content/content.service.js';
import { tagFilterConditions } from '../tags/tags.service.js';
import { createHash, randomBytes, randomInt } from 'node:crypto';
import { and, asc, avg, count, desc, eq, gte, ilike, inArray, isNull, lt, lte, notExists, or, sql, type SQL } from 'drizzle-orm';
import type { Db, DbOrTx } from '../../db/client.js';
import {
  leads,
  payments,
  staffNotifications,
  supplyCartItems,
  supplyCarts,
  supplyCategories,
  supplyFlashSaleProducts,
  supplyFlashSales,
  supplyOrderEvents,
  supplyOrderItems,
  supplyOrders,
  supplyPriceTiers,
  supplyProductImages,
  supplyProducts,
  supplyPromoCodes,
  supplyPromoUsages,
  supplyQuotes,
  supplyReviews,
  supplyShippingCities,
  supplyVariants,
  supplyWishlist,
  users,
  type QuoteLine,
} from '../../db/schema.js';
import { storage } from '../../shared/storage/storage.js';
import { vraiesPhotos } from '../uploads/origine.js';
import { AppError } from '../../shared/utils/AppError.js';
import { envoyerInscrits, type Mail } from '../../shared/email/mailer.js';
import { logger } from '../../shared/utils/logger.js';
import { teamText } from '../notifications/notifications.service.js';
import { createLead } from '../leads/leads.service.js';
import { keepItem, lockOpenProject } from '../projets/projets.attach.js';
import { trackServerEventInScope } from '../stats/stats.collect.js';
import { getSetting } from '../settings/settings.service.js';
import { cancelPendingPayments, createPayment, hasLivePayment, isCardPaymentAvailable, paidPaymentsFor, registerPayable } from '../payments/payments.service.js';
import { notifyRefundDue } from '../payments/payments.refunds.js';
import { audit } from '../audit/audit.service.js';
import { sendOrderEmail } from './supply.emails.js';
import { cityKey, totals, unitPrice, vatBreakdown, type PromoRule, type Tier } from './supply.pricing.js';
import type { z } from 'zod';
import type { catalogQuery, checkoutSchema } from './supply.schema.js';
import { fmt } from '../../shared/utils/message.js';
import { resolveCatalogSlug } from '../taxonomy/catalog.js';
import { containsText, likeEscape } from '../search/search.sql.js';
import { effectiveSeller } from '../site/site.service.js';

export type Product = typeof supplyProducts.$inferSelect;
export type Variant = typeof supplyVariants.$inferSelect;
export type Order = typeof supplyOrders.$inferSelect;
export type CartOwner = { userId: string } | { token: string };
export type Viewer = { userId?: string; email?: string };

const PAGE_SIZE = 24;
const hashToken = (t: string) => createHash('sha256').update(t).digest('hex');

// ------------------------------------------------------------ Catalogue

/** Vraies photos seulement (src/modules/uploads/origine.ts) ; l'équipe voit toutes les images dans l'admin. */
async function imagesFor(db: DbOrTx, productIds: string[]) {
  const map = new Map<string, { id: string; large: string; small: string; width: number; height: number }[]>();
  if (!productIds.length) return map;
  const rows = await db.select().from(supplyProductImages).where(and(inArray(supplyProductImages.productId, productIds), vraiesPhotos(supplyProductImages.origine))).orderBy(asc(supplyProductImages.position));
  for (const r of rows) {
    const list = map.get(r.productId) ?? [];
    list.push({ id: r.id, large: storage.publicUrl(`${r.storageKey}-lg.webp`), small: storage.publicUrl(`${r.storageKey}-sm.webp`), width: r.width, height: r.height });
    map.set(r.productId, list);
  }
  return map;
}

/** Remise de vente flash active par produit (la plus forte si plusieurs). */
export async function activeFlash(db: DbOrTx, productIds: string[]): Promise<Map<string, { percent: number; endsAt: Date; name: string }>> {
  const map = new Map<string, { percent: number; endsAt: Date; name: string }>();
  if (!productIds.length) return map;
  const now = new Date();
  const rows = await db
    .select({ productId: supplyFlashSaleProducts.productId, percent: supplyFlashSales.discountPercent, endsAt: supplyFlashSales.endsAt, name: supplyFlashSales.name })
    .from(supplyFlashSaleProducts)
    .innerJoin(supplyFlashSales, eq(supplyFlashSales.id, supplyFlashSaleProducts.flashSaleId))
    .where(and(inArray(supplyFlashSaleProducts.productId, productIds), eq(supplyFlashSales.active, true), lte(supplyFlashSales.startsAt, now), gte(supplyFlashSales.endsAt, now)));
  for (const r of rows) if ((map.get(r.productId)?.percent ?? 0) < r.percent) map.set(r.productId, { percent: r.percent, endsAt: r.endsAt, name: r.name });
  return map;
}

async function tiersFor(db: DbOrTx, variantIds: string[]): Promise<Map<string, Tier[]>> {
  const map = new Map<string, Tier[]>();
  if (!variantIds.length) return map;
  const rows = await db.select().from(supplyPriceTiers).where(inArray(supplyPriceTiers.variantId, variantIds)).orderBy(asc(supplyPriceTiers.minQty));
  for (const r of rows) map.set(r.variantId, [...(map.get(r.variantId) ?? []), { minQty: r.minQty, unitPriceCents: r.unitPriceCents }]);
  return map;
}

export async function categoryTree(db: DbOrTx) {
  const rows = await db.select().from(supplyCategories).orderBy(asc(supplyCategories.position), asc(supplyCategories.name));
  const roots = rows.filter((r) => !r.parentId);
  return roots.map((r) => ({ id: r.id, slug: r.slug, name: r.name, children: rows.filter((c) => c.parentId === r.id).map((c) => ({ id: c.id, slug: c.slug, name: c.name })) }));
}

export async function shopMeta(db: Db) {
  const [cats, seller, shipping, checkout, cities, brands] = await Promise.all([
    categoryTree(db),
    effectiveSeller(db),
    getSetting(db, 'supply.shipping'),
    getSetting(db, 'supply.checkout'),
    db.select({ city: supplyShippingCities.city, feeCents: supplyShippingCities.feeCents }).from(supplyShippingCities).where(eq(supplyShippingCities.active, true)).orderBy(asc(supplyShippingCities.city)),
    db.selectDistinct({ brand: supplyProducts.brand }).from(supplyProducts).where(and(eq(supplyProducts.status, 'active'), sql`${supplyProducts.brand} is not null`)),
  ]);
  return {
    categories: cats,
    brands: brands.map((b) => b.brand!).sort((a, b) => a.localeCompare(b, 'fr')),
    seller: { name: seller.name, legalMentions: seller.legalMentions, contactEmail: seller.contactEmail, contactPhone: seller.contactPhone },
    shipping: { freeThresholdCents: shipping.freeThresholdCents, defaultFeeCents: shipping.defaultFeeCents, cities },
    paymentMethods: { cod: checkout.cod, cmi: checkout.cmi && isCardPaymentAvailable() },
    quoteValidityDays: checkout.quoteValidityDays,
  };
}

type CardCtx = { images: Awaited<ReturnType<typeof imagesFor>>; flash: Awaited<ReturnType<typeof activeFlash>>; variants: Map<string, Variant[]>; ratings: Map<string, { avg: number; count: number }> };

async function cardCtx(db: DbOrTx, ids: string[]): Promise<CardCtx> {
  const [images, flash, vars, rates] = await Promise.all([
    imagesFor(db, ids),
    activeFlash(db, ids),
    ids.length ? db.select().from(supplyVariants).where(and(inArray(supplyVariants.productId, ids), eq(supplyVariants.active, true))).orderBy(asc(supplyVariants.position)) : [],
    ids.length
      ? db
          .select({ productId: supplyReviews.productId, avg: avg(supplyReviews.rating), n: count() })
          .from(supplyReviews)
          .where(and(inArray(supplyReviews.productId, ids), eq(supplyReviews.hidden, false)))
          .groupBy(supplyReviews.productId)
      : [],
  ]);
  const variants = new Map<string, Variant[]>();
  for (const v of vars) variants.set(v.productId, [...(variants.get(v.productId) ?? []), v]);
  const ratings = new Map(rates.map((r) => [r.productId, { avg: Math.round(Number(r.avg) * 10) / 10, count: Number(r.n) }]));
  return { images, flash, variants, ratings };
}

function card(p: Product, ctx: CardCtx) {
  const vs = ctx.variants.get(p.id) ?? [];
  const flash = ctx.flash.get(p.id);
  const prices = vs.map((v) => unitPrice(v.priceCents, 1, [], flash?.percent ?? null));
  const minBase = vs.length ? Math.min(...vs.map((v) => v.priceCents)) : null;
  const img = ctx.images.get(p.id)?.[0];
  return {
    id: p.id,
    isExample: p.isExample,
    slug: p.slug,
    name: p.name,
    brand: p.brand,
    image: img ? { small: img.small, large: img.large } : null,
    priceFromCents: prices.length ? Math.min(...prices) : null,
    compareAtCents: flash && minBase ? minBase : (vs.find((v) => v.compareAtCents)?.compareAtCents ?? null),
    multiplePrices: new Set(vs.map((v) => v.priceCents)).size > 1,
    inStock: vs.some((v) => v.stock > 0),
    flash: flash ? { percent: flash.percent, endsAt: flash.endsAt } : null,
    rating: ctx.ratings.get(p.id) ?? null,
  };
}

export const fournitureVisible = (): SQL => eq(supplyProducts.status, 'active');

export async function searchCatalog(db: Db, q: z.infer<typeof catalogQuery>) {
  const conds: (SQL | undefined)[] = [fournitureVisible()];
  if (q.q) {
    // Recherche L8 : nom et marque sans accents (index trigramme) ; référence (SKU) par ILIKE indexé, évaluée une seule fois
    // (sous-requête non corrélée) pour que les deux index se combinent (BitmapOr).
    const like = `%${likeEscape(q.q)}%`;
    conds.push(or(containsText(supplyProducts.searchText, q.q), sql`${supplyProducts.id} = any(array(select v.product_id from ${supplyVariants} v where v.sku ilike ${like}))`));
  }
  if (q.categorie) {
    // Une ancienne adresse de catégorie fusionnée mène à la catégorie de destination (#50)
    const term = await resolveCatalogSlug(db, 'supply.category', q.categorie);
    const [cat] = term ? await db.select().from(supplyCategories).where(eq(supplyCategories.id, term.id)) : [];
    if (!cat) return { items: [], total: 0, page: q.page, pages: 0 };
    const children = await db.select({ id: supplyCategories.id }).from(supplyCategories).where(eq(supplyCategories.parentId, cat.id));
    conds.push(inArray(supplyProducts.categoryId, [cat.id, ...children.map((c) => c.id)]));
  }
  if (q.marque) conds.push(eq(supplyProducts.brand, q.marque));
  const minPrice = sql`(select min(v.price_cents) from ${supplyVariants} v where v.product_id = ${supplyProducts.id} and v.active)`;
  if (q.prixMin !== undefined) conds.push(sql`${minPrice} >= ${q.prixMin * 100}`);
  if (q.prixMax !== undefined) conds.push(sql`${minPrice} <= ${q.prixMax * 100}`);
  if (q.tag?.length) conds.push(...(await tagFilterConditions(db, 'product', q.tag, sql`${supplyProducts.id}`)));
  if (q.enStock) conds.push(sql`exists (select 1 from ${supplyVariants} v where v.product_id = ${supplyProducts.id} and v.active and v.stock > 0)`);
  if (q.promo)
    conds.push(
      sql`exists (select 1 from ${supplyFlashSaleProducts} fp join ${supplyFlashSales} f on f.id = fp.flash_sale_id where fp.product_id = ${supplyProducts.id} and f.active and f.starts_at <= now() and f.ends_at >= now())`,
    );
  const where = and(...conds);
  const order =
    q.tri === 'prix_croissant'
      ? [sql`${minPrice} asc nulls last`]
      : q.tri === 'prix_decroissant'
        ? [sql`${minPrice} desc nulls last`]
        : q.tri === 'nouveautes'
          ? [desc(supplyProducts.createdAt)]
          : q.tri === 'mieux_notes'
            ? [sql`(select avg(r.rating) from ${supplyReviews} r where r.product_id = ${supplyProducts.id} and not r.hidden) desc nulls last`]
            : [desc(supplyProducts.featured), desc(supplyProducts.createdAt)];
  const [rows, [{ n }]] = (await Promise.all([
    db
      .select()
      .from(supplyProducts)
      .where(where)
      .orderBy(...order, asc(supplyProducts.id))
      .limit(PAGE_SIZE)
      .offset((q.page - 1) * PAGE_SIZE),
    db.select({ n: count() }).from(supplyProducts).where(where),
  ])) as [Product[], [{ n: number }]];
  const ctx = await cardCtx(
    db,
    rows.map((r) => r.id),
  );
  return { items: rows.map((r) => card(r, ctx)), total: Number(n), page: q.page, pages: Math.ceil(Number(n) / PAGE_SIZE) };
}

export async function getProduct(db: Db, slug: string, viewer?: { userId?: string; canManage?: boolean }) {
  const [p] = await db.select().from(supplyProducts).where(eq(supplyProducts.slug, slug));
  if (!p || (p.status !== 'active' && !viewer?.canManage)) throw AppError.notFound('Produit introuvable.');
  const ctx = await cardCtx(db, [p.id]);
  const vs = await db.select().from(supplyVariants).where(and(eq(supplyVariants.productId, p.id), eq(supplyVariants.active, true))).orderBy(asc(supplyVariants.position));
  const tiers = await tiersFor(
    db,
    vs.map((v) => v.id),
  );
  const flash = ctx.flash.get(p.id);
  const [cat] = p.categoryId ? await db.select().from(supplyCategories).where(eq(supplyCategories.id, p.categoryId)) : [];
  const reviews = await db
    .select({ id: supplyReviews.id, rating: supplyReviews.rating, comment: supplyReviews.comment, createdAt: supplyReviews.createdAt, firstName: users.firstName })
    .from(supplyReviews)
    .innerJoin(users, eq(users.id, supplyReviews.userId))
    .where(and(eq(supplyReviews.productId, p.id), eq(supplyReviews.hidden, false)))
    .orderBy(desc(supplyReviews.createdAt))
    .limit(50);
  let wished = false;
  let canReview = false;
  if (viewer?.userId) {
    wished = (await db.select().from(supplyWishlist).where(and(eq(supplyWishlist.userId, viewer.userId), eq(supplyWishlist.productId, p.id)))).length > 0;
    canReview = (await hasDeliveredProduct(db, viewer.userId, p.id)) && !(await db.select().from(supplyReviews).where(and(eq(supplyReviews.userId, viewer.userId), eq(supplyReviews.productId, p.id)))).length;
  }
  return {
    ...card(p, ctx),
    description: p.description,
    status: p.status,
    category: cat ? { slug: cat.slug, name: cat.name } : null,
    images: ctx.images.get(p.id) ?? [],
    variants: vs.map((v) => ({
      id: v.id,
      sku: v.sku,
      label: v.label,
      priceCents: unitPrice(v.priceCents, 1, [], flash?.percent ?? null),
      basePriceCents: v.priceCents,
      compareAtCents: flash ? v.priceCents : v.compareAtCents,
      tiers: (tiers.get(v.id) ?? []).map((t) => ({ minQty: t.minQty, unitPriceCents: Math.min(t.unitPriceCents, unitPrice(v.priceCents, 1, [], flash?.percent ?? null)) })),
      inStock: v.stock > 0,
      lowStock: v.stock > 0 && v.stock <= 5 ? v.stock : null,
    })),
    reviews: reviews.map((r) => ({ id: r.id, rating: r.rating, comment: r.comment, createdAt: r.createdAt, author: r.firstName })),
    wished,
    canReview,
  };
}

// ------------------------------------------------------------ Panier

async function findCart(db: DbOrTx, owner: CartOwner) {
  const [c] = 'userId' in owner ? await db.select().from(supplyCarts).where(eq(supplyCarts.userId, owner.userId)) : await db.select().from(supplyCarts).where(eq(supplyCarts.tokenHash, hashToken(owner.token)));
  return c ?? null;
}

/** Panier existant ou créé ; pour un visiteur sans jeton, crée un jeton (renvoyé une seule fois, seule l'empreinte est stockée). */
export async function ensureCart(db: DbOrTx, owner: CartOwner | null): Promise<{ cartId: string; newToken?: string }> {
  if (owner) {
    const c = await findCart(db, owner);
    if (c) return { cartId: c.id };
    if ('userId' in owner) {
      const [n] = await db.insert(supplyCarts).values({ userId: owner.userId }).onConflictDoNothing().returning();
      return { cartId: n?.id ?? (await findCart(db, owner))!.id };
    }
  }
  const token = randomBytes(32).toString('base64url');
  const [n] = await db.insert(supplyCarts).values({ tokenHash: hashToken(token) }).returning();
  return { cartId: n!.id, newToken: token };
}

type Line = { variantId: string; productId: string; slug: string; productName: string; variantLabel: string; sku: string; qty: number; stock: number; unitPriceCents: number; vatRateBp: number; image: string | null; available: boolean };

async function linesFor(db: DbOrTx, items: { variantId: string; qty: number }[]): Promise<Line[]> {
  if (!items.length) return [];
  const rows = await db
    .select({ v: supplyVariants, p: supplyProducts })
    .from(supplyVariants)
    .innerJoin(supplyProducts, eq(supplyProducts.id, supplyVariants.productId))
    .where(
      inArray(
        supplyVariants.id,
        items.map((i) => i.variantId),
      ),
    );
  const byId = new Map(rows.map((r) => [r.v.id, r]));
  const productIds = [...new Set(rows.map((r) => r.p.id))];
  // L'une après l'autre : dans une transaction, une connexion n'accepte qu'une requête à la fois
  const flash = await activeFlash(db, productIds);
  const tiers = await tiersFor(
    db,
    rows.map((r) => r.v.id),
  );
  const images = await imagesFor(db, productIds);
  return items
    .filter((i) => byId.has(i.variantId))
    .map((i) => {
      const { v, p } = byId.get(i.variantId)!;
      const available = v.active && p.status === 'active';
      return {
        variantId: v.id,
        productId: p.id,
        slug: p.slug,
        productName: p.name,
        variantLabel: v.label,
        sku: v.sku,
        qty: i.qty,
        stock: v.stock,
        unitPriceCents: unitPrice(v.priceCents, i.qty, tiers.get(v.id) ?? [], flash.get(p.id)?.percent ?? null),
        vatRateBp: p.vatRateBp,
        image: images.get(p.id)?.[0]?.small ?? null,
        available,
      };
    });
}

export async function cartView(db: DbOrTx, cartId: string | null) {
  const items = cartId ? await db.select({ variantId: supplyCartItems.variantId, qty: supplyCartItems.qty }).from(supplyCartItems).where(eq(supplyCartItems.cartId, cartId)).orderBy(asc(supplyCartItems.addedAt)) : [];
  const lines = await linesFor(db, items);
  const shipping = await getSetting(db, 'supply.shipping');
  const ok = lines.filter((l) => l.available && l.stock >= l.qty);
  const subtotalCents = ok.reduce((s, l) => s + l.unitPriceCents * l.qty, 0);
  return {
    items: lines.map((l) => ({
      variantId: l.variantId,
      slug: l.slug,
      productName: l.productName,
      variantLabel: l.variantLabel,
      sku: l.sku,
      qty: l.qty,
      unitPriceCents: l.unitPriceCents,
      lineTotalCents: l.unitPriceCents * l.qty,
      vatRateBp: l.vatRateBp,
      image: l.image,
      problem: !l.available ? 'unavailable' : l.stock < l.qty ? (l.stock === 0 ? 'out_of_stock' : 'insufficient_stock') : null,
      maxQty: Math.min(999, l.stock),
    })),
    count: lines.reduce((s, l) => s + l.qty, 0),
    subtotalCents,
    freeShippingThresholdCents: shipping.freeThresholdCents,
    remainingForFreeShippingCents: Math.max(0, shipping.freeThresholdCents - subtotalCents),
  };
}

export async function getCart(db: Db, owner: CartOwner | null) {
  const c = owner ? await findCart(db, owner) : null;
  return cartView(db, c?.id ?? null);
}

/** Fixe la quantité d'un article (0 = retirer). Quantité plafonnée au stock disponible. */
export async function setCartItem(db: Db, owner: CartOwner | null, variantId: string, qty: number) {
  const [v] = await db
    .select({ v: supplyVariants, status: supplyProducts.status })
    .from(supplyVariants)
    .innerJoin(supplyProducts, eq(supplyProducts.id, supplyVariants.productId))
    .where(eq(supplyVariants.id, variantId));
  if (qty > 0 && (!v || !v.v.active || v.status !== 'active')) throw AppError.notFound('Produit indisponible.');
  if (qty > 0 && v!.v.stock < 1) throw AppError.conflict('OUT_OF_STOCK', 'Ce produit est en rupture de stock.');
  const { cartId, newToken } = await ensureCart(db, owner);
  if (qty === 0) await db.delete(supplyCartItems).where(and(eq(supplyCartItems.cartId, cartId), eq(supplyCartItems.variantId, variantId)));
  else {
    const q = Math.min(qty, v!.v.stock);
    await db.insert(supplyCartItems).values({ cartId, variantId, qty: q }).onConflictDoUpdate({ target: [supplyCartItems.cartId, supplyCartItems.variantId], set: { qty: q } });
  }
  await db.update(supplyCarts).set({ updatedAt: new Date() }).where(eq(supplyCarts.id, cartId));
  return { ...(await cartView(db, cartId)), ...(newToken ? { cartToken: newToken } : {}) };
}

/** À la connexion : le panier visiteur rejoint le panier du compte (quantités additionnées, plafonnées au stock). */
export async function mergeCart(db: Db, userId: string, token: string) {
  return db.transaction(async (tx) => {
    const guest = await findCart(tx, { token });
    const { cartId } = await ensureCart(tx, { userId });
    if (guest && guest.id !== cartId) {
      const items = await tx.select().from(supplyCartItems).where(eq(supplyCartItems.cartId, guest.id));
      for (const it of items) {
        const [v] = await tx.select({ stock: supplyVariants.stock }).from(supplyVariants).where(eq(supplyVariants.id, it.variantId));
        const [cur] = await tx.select().from(supplyCartItems).where(and(eq(supplyCartItems.cartId, cartId), eq(supplyCartItems.variantId, it.variantId)));
        const q = Math.min(999, (cur?.qty ?? 0) + it.qty, Math.max(1, v?.stock ?? 1));
        await tx.insert(supplyCartItems).values({ cartId, variantId: it.variantId, qty: q }).onConflictDoUpdate({ target: [supplyCartItems.cartId, supplyCartItems.variantId], set: { qty: q } });
      }
      await tx.delete(supplyCarts).where(eq(supplyCarts.id, guest.id));
    }
    return cartView(tx, cartId);
  });
}

// ------------------------------------------------------------ Livraison et codes promo

async function cityFee(db: DbOrTx, city: string): Promise<number> {
  const rows = await db.select().from(supplyShippingCities).where(eq(supplyShippingCities.active, true));
  const found = rows.find((r) => cityKey(r.city) === cityKey(city));
  if (found) return found.feeCents;
  const { defaultFeeCents } = await getSetting(db, 'supply.shipping');
  if (defaultFeeCents === null) throw AppError.badRequest('CITY_NOT_SERVED', 'Nous ne livrons pas encore cette ville.');
  return defaultFeeCents;
}

type PromoRow = typeof supplyPromoCodes.$inferSelect;

/** Vérifie un code promo (sans le consommer). */
async function checkPromo(db: DbOrTx, code: string | undefined, subtotalCents: number, customerKeys: string[]): Promise<PromoRow | null> {
  if (!code) return null;
  const [promo] = await db.select().from(supplyPromoCodes).where(eq(supplyPromoCodes.code, code.trim().toUpperCase()));
  const now = new Date();
  if (!promo || !promo.active || (promo.startsAt && promo.startsAt > now)) throw AppError.badRequest('PROMO_INVALID', 'Code promo invalide.');
  if (promo.expiresAt && promo.expiresAt < now) throw AppError.badRequest('PROMO_EXPIRED', 'Ce code promo a expiré.');
  if (promo.maxUses !== null && promo.usedCount >= promo.maxUses) throw AppError.badRequest('PROMO_EXHAUSTED', 'Ce code promo n’est plus disponible.');
  if (subtotalCents < promo.minSubtotalCents) throw AppError.badRequest('PROMO_MIN_SUBTOTAL', fmt('Ce code est valable à partir de {montant} d’achat.', { montant: formatMad(promo.minSubtotalCents) }));
  if (promo.oncePerCustomer && customerKeys.length) {
    const used = await db.select().from(supplyPromoUsages).where(and(eq(supplyPromoUsages.promoCodeId, promo.id), inArray(supplyPromoUsages.customerKey, customerKeys)));
    if (used.length) throw AppError.badRequest('PROMO_ALREADY_USED', 'Vous avez déjà utilisé ce code promo.');
  }
  return promo;
}

const rule = (p: PromoRow | null): PromoRule | null => (p ? { kind: p.kind, value: p.value, minSubtotalCents: p.minSubtotalCents } : null);
export const formatMad = (cents: number) => `${new Intl.NumberFormat('fr-MA', { minimumFractionDigits: cents % 100 ? 2 : 0, maximumFractionDigits: 2 }).format(cents / 100).replace(/\u202f|\u00a0/g, ' ')} MAD`;

const customerKeysFor = (userId: string | null | undefined, email: string | null | undefined) => [userId ? `user:${userId}` : null, email ? `email:${email.trim().toLowerCase()}` : null].filter((k): k is string => !!k);

/** Récapitulatif avant commande : sous-total, remise, livraison, total (rien n'est réservé). */
export async function checkoutTotals(db: Db, owner: CartOwner | null, input: { city: string; promoCode?: string }, viewer: { userId?: string; email?: string }) {
  const c = owner ? await findCart(db, owner) : null;
  const view = await cartView(db, c?.id ?? null);
  const blocking = view.items.filter((i) => i.problem);
  const promo = await checkPromo(db, input.promoCode, view.subtotalCents, customerKeysFor(viewer.userId, viewer.email));
  const fee = await cityFee(db, input.city);
  const { freeThresholdCents } = await getSetting(db, 'supply.shipping');
  const ok = view.items.filter((i) => !i.problem);
  const t = totals(ok, rule(promo), fee, freeThresholdCents);
  const { shippingRateBp } = await getSetting(db, 'supply.vat');
  return { ...t, vat: vatBreakdown(ok, t.discountCents, t.shippingCents, shippingRateBp), promoCode: promo?.code ?? null, blockingItems: blocking.map((b) => b.variantId) };
}

// ------------------------------------------------------------ Commande

function newOrderCode(): string {
  const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  let s = '';
  for (let i = 0; i < 10; i++) s += alphabet[randomInt(0, alphabet.length)];
  return `S-${s}`;
}

/**
 * Passe la commande à partir du panier. Dans une seule transaction : réservation du stock (« stock >= qty »),
 * prix recalculés, code promo consommé (plafond et « une fois par client » garantis par la base), commande, paiement CMI éventuel.
 */
export async function placeOrder(db: Db, owner: CartOwner | null, input: z.infer<typeof checkoutSchema>, userId: string | null) {
  const checkout = await getSetting(db, 'supply.checkout');
  if (input.paymentMethod === 'cod' && !checkout.cod) throw AppError.badRequest('PAYMENT_METHOD_DISABLED', 'Le paiement à la livraison n’est pas proposé.');
  if (input.paymentMethod === 'cmi' && (!checkout.cmi || !isCardPaymentAvailable())) throw new AppError(503, 'CARD_PAYMENT_UNAVAILABLE', 'Le paiement par carte n’est pas disponible pour le moment.');
  const email = input.email.trim().toLowerCase();
  const seller = await effectiveSeller(db);

  const result = await db.transaction(async (tx) => {
    const project = input.cabinetProjectId ? await lockOpenProject(tx, userId, input.cabinetProjectId) : null;
    // Panier verrouillé puis relu : un second envoi du même panier attend, puis le trouve vide (une seule commande)
    const found = owner ? await findCart(tx, owner) : null;
    const [cart] = found ? await tx.select().from(supplyCarts).where(eq(supplyCarts.id, found.id)).for('update') : [];
    const items = cart ? await tx.select({ variantId: supplyCartItems.variantId, qty: supplyCartItems.qty }).from(supplyCartItems).where(eq(supplyCartItems.cartId, cart.id)) : [];
    if (!items.length) throw AppError.badRequest('CART_EMPTY', 'Votre panier est vide.');
    const lines = await linesFor(tx, items);
    const unavailable = lines.filter((l) => !l.available);
    if (unavailable.length || lines.length !== items.length) throw AppError.conflict('ITEM_UNAVAILABLE', unavailable[0]?.productName ? fmt('Un article n’est plus disponible : {produit}.', { produit: unavailable[0].productName }) : 'Un article n’est plus disponible : retirez-le du panier.');

    // Réservation atomique du stock : échoue si un autre client a pris les dernières unités entre-temps.
    // Toujours dans l'ordre des identifiants : deux paniers aux articles croisés ne se bloquent pas l'un l'autre.
    for (const l of [...lines].sort((a, b) => (a.variantId < b.variantId ? -1 : 1))) {
      const updated = await tx
        .update(supplyVariants)
        .set({ stock: sql`${supplyVariants.stock} - ${l.qty}` })
        .where(and(eq(supplyVariants.id, l.variantId), eq(supplyVariants.active, true), gte(supplyVariants.stock, l.qty)))
        .returning({ id: supplyVariants.id });
      if (!updated.length) throw AppError.conflict('OUT_OF_STOCK', fmt('Stock insuffisant pour « {produit} — {variante} ». Ajustez la quantité.', { produit: l.productName, variante: l.variantLabel }));
    }

    const subtotal = lines.reduce((s, l) => s + l.unitPriceCents * l.qty, 0);
    const keys = customerKeysFor(userId, email);
    const promo = await checkPromo(tx, input.promoCode, subtotal, keys);
    const fee = await cityFee(tx, input.city);
    const { freeThresholdCents } = await getSetting(tx, 'supply.shipping');
    const t = totals(lines, rule(promo), fee, freeThresholdCents);

    if (promo) {
      const consumed = await tx
        .update(supplyPromoCodes)
        .set({ usedCount: sql`${supplyPromoCodes.usedCount} + 1` })
        .where(and(eq(supplyPromoCodes.id, promo.id), or(isNull(supplyPromoCodes.maxUses), sql`${supplyPromoCodes.usedCount} < ${supplyPromoCodes.maxUses}`)))
        .returning({ id: supplyPromoCodes.id });
      if (!consumed.length) throw AppError.badRequest('PROMO_EXHAUSTED', 'Ce code promo n’est plus disponible.');
    }

    const [order] = await tx
      .insert(supplyOrders)
      .values({
        code: newOrderCode(),
        userId,
        firstName: input.firstName,
        lastName: input.lastName,
        email,
        phone: input.phone,
        address: input.address,
        city: input.city,
        postalCode: input.postalCode ?? null,
        note: input.note ?? null,
        ...t,
        promoCodeId: promo?.id ?? null,
        promoCode: promo?.code ?? null,
        paymentMethod: input.paymentMethod,
        paymentState: input.paymentMethod === 'cmi' ? 'pending' : 'unpaid',
        sellerName: seller.name,
      })
      .returning();
    await tx.insert(supplyOrderItems).values(
      lines.map((l) => ({ orderId: order!.id, productId: l.productId, variantId: l.variantId, productName: l.productName, variantLabel: l.variantLabel, sku: l.sku, unitPriceCents: l.unitPriceCents, qty: l.qty, lineTotalCents: l.unitPriceCents * l.qty, vatRateBp: l.vatRateBp })),
    );
    await tx.insert(supplyOrderEvents).values({ orderId: order!.id, status: 'pending', messageKey: input.paymentMethod === 'cmi' ? 'historique.commande.creee_carte' : 'historique.commande.creee_livraison', actorId: userId });
    if (promo && promo.oncePerCustomer) {
      // Clé primaire (code, client) : de deux commandes simultanées avec le même code, la seconde est refusée
      const used = await tx.insert(supplyPromoUsages).values(keys.map((customerKey) => ({ promoCodeId: promo.id, customerKey, orderId: order!.id }))).onConflictDoNothing().returning({ key: supplyPromoUsages.customerKey });
      if (used.length < keys.length) throw AppError.conflict('PROMO_ALREADY_USED', 'Vous avez déjà utilisé ce code promo.');
    }
    await tx.delete(supplyCartItems).where(eq(supplyCartItems.cartId, cart!.id));
    // Projet plein : la commande passe, sans y être gardée
    const attached = project !== null && (await keepItem(tx, project, { kind: 'order', step: 'equip', refId: order!.id })) === 'kept';

    const payment =
      input.paymentMethod === 'cmi'
        ? await createPayment(tx, {
            payableType: 'supply_order',
            payableId: order!.id,
            userId,
            payerEmail: email,
            amountCents: order!.totalCents,
            name: `${input.firstName} ${input.lastName}`,
            phone: input.phone,
            city: input.city,
            address: input.address,
          })
        : null;
    return { order: order!, payment, attached };
  });

  const { order, payment } = result;
  if (result.attached) trackServerEventInScope('projet_demande_rattachee', { etape: 'equip' });
  if (order.paymentMethod === 'cod') await afterOrderConfirmedForTeam(db, order);
  return { order: await orderView(db, order), payment: payment ? { reference: payment.payment.reference, form: payment.form } : null };
}

/** Prévenir l'équipe (lead CRM : appel de confirmation pour un paiement à la livraison) et le client. */
async function afterOrderConfirmedForTeam(db: Db, order: Order) {
  await sendOrderEmail(db, order, 'received').catch((err) => logger.error({ err, code: order.code }, 'Email de commande'));
  try {
    await createLead(db, order.userId ?? { name: `${order.firstName} ${order.lastName}`, email: order.email, phone: order.phone }, {
      rubric: 'supply',
      type: 'commande_supply',
      city: order.city,
      // rien-en-dur: message interne du CRM (équipe Wisal)
      message: `Commande ${order.code} — ${formatMad(order.totalCents)} — ${order.paymentMethod === 'cod' ? 'paiement à la livraison (appel de confirmation)' : 'payée par carte'}`,
      data: { orderCode: order.code, totalCents: order.totalCents, paymentMethod: order.paymentMethod },
      source: {},
      partnerConsent: false,
      subjectType: 'supply_order',
      subjectId: order.id,
    }, { silentAck: true }); // l'acheteur a déjà l'e-mail « Commande reçue » (admin-13)
  } catch (err) {
    logger.error({ err, code: order.code }, 'Lead de commande Supply');
  }
}

async function orderItems(db: DbOrTx, orderId: string) {
  return db.select().from(supplyOrderItems).where(eq(supplyOrderItems.orderId, orderId));
}

export async function orderView(db: DbOrTx, order: Order) {
  const [items, events, vatSettings] = await Promise.all([orderItems(db, order.id), db.select().from(supplyOrderEvents).where(eq(supplyOrderEvents.orderId, order.id)).orderBy(asc(supplyOrderEvents.createdAt)), getSetting(db, 'supply.vat')]);
  return {
    code: order.code,
    status: order.status,
    paymentMethod: order.paymentMethod,
    paymentState: order.paymentState,
    createdAt: order.createdAt,
    contact: { firstName: order.firstName, lastName: order.lastName, email: order.email, phone: order.phone },
    shipping: { address: order.address, city: order.city, postalCode: order.postalCode, trackingNumber: order.trackingNumber },
    items: items.map((i) => ({ productName: i.productName, variantLabel: i.variantLabel, sku: i.sku, unitPriceCents: i.unitPriceCents, qty: i.qty, lineTotalCents: i.lineTotalCents, vatRateBp: i.vatRateBp, productId: i.productId })),
    subtotalCents: order.subtotalCents,
    discountCents: order.discountCents,
    shippingCents: order.shippingCents,
    totalCents: order.totalCents,
    /** Ventilation HT / TVA (prix TTC) : taux figés à la commande, livraison au taux réglé par l'équipe. */
    vat: vatBreakdown(items, order.discountCents, order.shippingCents, vatSettings.shippingRateBp),
    promoCode: order.promoCode,
    seller: order.sellerName,
    cancelReason: order.cancelReason,
    history: events.map((e) => ({ status: e.status, note: historyText(e), at: e.createdAt })),
    canCancel: isCancellable(order),
    canPay: isPayable(order) && isCardPaymentAvailable(),
  };
}

/** Accès à une commande : son titulaire connecté, ou le code + l'email de la commande (invité). Réponse identique sinon (pas d'énumération). */
export async function findOrderForViewer(db: DbOrTx, code: string, viewer: Viewer): Promise<Order> {
  const [o] = await db.select().from(supplyOrders).where(eq(supplyOrders.code, code.trim().toUpperCase()));
  const ok = o && ((viewer.userId && o.userId === viewer.userId) || (viewer.email && o.email === viewer.email.trim().toLowerCase()));
  if (!ok) throw AppError.notFound('Commande introuvable. Vérifiez le numéro et l’adresse email.');
  return o;
}

export async function myOrders(db: Db, userId: string) {
  const rows = await db.select().from(supplyOrders).where(eq(supplyOrders.userId, userId)).orderBy(desc(supplyOrders.createdAt)).limit(100);
  const counts = rows.length
    ? await db
        .select({ orderId: supplyOrderItems.orderId, n: sql<number>`sum(${supplyOrderItems.qty})` })
        .from(supplyOrderItems)
        .where(
          inArray(
            supplyOrderItems.orderId,
            rows.map((r) => r.id),
          ),
        )
        .groupBy(supplyOrderItems.orderId)
    : [];
  const byId = new Map(counts.map((c) => [c.orderId, Number(c.n)]));
  return rows.map((o) => ({ code: o.code, status: o.status, paymentMethod: o.paymentMethod, paymentState: o.paymentState, totalCents: o.totalCents, createdAt: o.createdAt, itemsCount: byId.get(o.id) ?? 0 }));
}

/** Rend le stock réservé (annulation, paiement refusé ou abandonné). Idempotent grâce au drapeau stock_released. */
async function releaseStock(tx: DbOrTx, order: Order, opts: { promo: boolean } = { promo: true }): Promise<boolean> {
  const [flag] = await tx.update(supplyOrders).set({ stockReleased: true }).where(and(eq(supplyOrders.id, order.id), eq(supplyOrders.stockReleased, false))).returning({ id: supplyOrders.id });
  if (!flag) return false;
  const items = await orderItems(tx, order.id);
  for (const i of items.sort((a, b) => ((a.variantId ?? '') < (b.variantId ?? '') ? -1 : 1))) {
    if (i.variantId) await tx.update(supplyVariants).set({ stock: sql`${supplyVariants.stock} + ${i.qty}` }).where(eq(supplyVariants.id, i.variantId));
  }
  if (opts.promo && order.promoCodeId) {
    await tx.update(supplyPromoCodes).set({ usedCount: sql`greatest(${supplyPromoCodes.usedCount} - 1, 0)` }).where(eq(supplyPromoCodes.id, order.promoCodeId));
    await tx.delete(supplyPromoUsages).where(eq(supplyPromoUsages.orderId, order.id));
  }
  return true;
}

/**
 * Annule les paiements encore ouverts puis verrouille la commande : même ordre que le rappel de la banque (paiement →
 * commande), donc pas d'interblocage. Un rappel arrivé avant a déjà payé la commande : l'appelant relit son état.
 */
async function lockForPaymentChange(tx: DbOrTx, orderId: string, reason: string) {
  await cancelPendingPayments(tx, 'supply_order', orderId, reason);
  const [locked] = await tx.select().from(supplyOrders).where(eq(supplyOrders.id, orderId)).for('update');
  await cancelPendingPayments(tx, 'supply_order', orderId, reason, { skipLocked: true });
  return locked;
}

/** Encore payable par carte : en attente, non réglée, stock toujours réservé (un refus de carte laisse réessayer). */
const isPayable = (o: Order) => o.paymentMethod === 'cmi' && o.status === 'pending' && ['pending', 'failed'].includes(o.paymentState) && !o.stockReleased;

/** Annulable par le client : tant qu'elle n'est pas expédiée, même payée (CGV, article 8). */
const isCancellable = (o: Order) => o.status === 'pending' || o.status === 'confirmed';
/** Partie de l'entrepôt : le stock ne revient que sur décision de l'équipe, après retour et contrôle. */
const isRestockable = (o: Order) => (o.status === 'shipped' || o.status === 'delivered') && !o.stockReleased;

export async function cancelByCustomer(db: Db, code: string, viewer: Viewer, reason?: string) {
  const { order, mails } = await db.transaction(async (tx) => {
    const o = await findOrderForViewer(tx, code, viewer);
    // rien-en-dur: motif interne d'annulation d'un paiement (journal des paiements de l'équipe)
    const locked = await lockForPaymentChange(tx, o.id, 'Commande annulée par le client');
    if (!isCancellable(locked!)) throw AppError.conflict('CANNOT_CANCEL', 'Cette commande ne peut plus être annulée en ligne : contactez-nous.');
    await releaseStock(tx, locked!);
    const mails = await notifyRefundDue(tx, 'supply_order', [o.id], o.code, { reason });
    // À la livraison et déjà confirmée : le colis est peut-être en préparation (par carte, l'alerte de remboursement suffit)
    if (locked!.status === 'confirmed' && locked!.paymentMethod === 'cod') {
      await tx.insert(staffNotifications).values({ category: 'new_lead', ...(await teamText(tx, 'equipe.commande_annulee', { code: o.code, montant: formatMad(o.totalCents) })), link: '/supply/commandes', payload: { orderCode: o.code }, emailOutcome: 'skipped_disabled' });
    }
    const [u] = await tx.update(supplyOrders).set({ status: 'cancelled', cancelReason: reason ?? 'Annulée par le client', paymentState: locked!.paymentState === 'pending' ? 'failed' : locked!.paymentState }).where(eq(supplyOrders.id, o.id)).returning();
    await tx.insert(supplyOrderEvents).values({ orderId: o.id, status: 'cancelled', ...(reason ? { note: reason } : { messageKey: 'historique.commande.annulee_client' }), actorId: viewer.userId ?? null });
    return { order: u!, mails };
  });
  await envoyerInscrits(mails);
  await sendOrderEmail(db, order, 'cancelled').catch(() => undefined);
  return orderView(db, order);
}

/** Nouveau paiement par carte pour une commande en attente (refus ou onglet fermé), tant que le stock est réservé. */
export async function payAgain(db: Db, code: string, viewer: Viewer) {
  return db.transaction(async (tx) => {
    const o = await findOrderForViewer(tx, code, viewer);
    // Un seul paiement ouvert à la fois. rien-en-dur: motif interne (journal des paiements de l'équipe)
    const locked = await lockForPaymentChange(tx, o.id, 'Remplacé par un nouveau paiement');
    if (!locked || !isPayable(locked)) throw AppError.conflict('CANNOT_PAY', 'Cette commande ne peut plus être payée en ligne.');
    await tx.update(supplyOrders).set({ paymentState: 'pending' }).where(eq(supplyOrders.id, o.id));
    const p = await createPayment(tx, {
      payableType: 'supply_order',
      payableId: o.id,
      userId: o.userId,
      payerEmail: o.email,
      amountCents: o.totalCents,
      name: `${o.firstName} ${o.lastName}`,
      phone: o.phone,
      city: o.city,
      address: o.address,
    });
    return { reference: p.payment.reference, form: p.form };
  });
}

// ------------------------------------------------------------ Branchement sur le module de paiement

/** Abandon d'une commande carte : annulée, stock et code promo rendus (commande déjà verrouillée). */
async function abandonOrder(tx: DbOrTx, o: Order, reason: 'expired' | 'amount_mismatch') {
  await releaseStock(tx, o);
  await tx.update(supplyOrders).set({ status: 'cancelled', paymentState: 'failed', cancelReason: reason === 'expired' ? 'Paiement non finalisé' : 'Paiement invalide' }).where(eq(supplyOrders.id, o.id));
  await tx.insert(supplyOrderEvents).values({ orderId: o.id, status: 'cancelled', messageKey: reason === 'expired' ? 'historique.commande.paiement_expire' : 'historique.commande.paiement_invalide' });
}

/**
 * Commandes carte restées sans suite après un refus : aucun paiement ouvert et délai de réservation du dernier paiement
 * dépassé → annulées, stock et code promo rendus. (Un paiement encore ouvert est traité par son expiration.)
 */
async function expireUnpaidOrders(db: Db, now: Date): Promise<number> {
  const stillReserved = sql`exists (select 1 from payments p where p.payable_type = 'supply_order' and p.payable_id = "supply_orders"."id"::text and (p.status = 'created' or p.expires_at > ${now}))`;
  const due = await db
    .select({ id: supplyOrders.id })
    .from(supplyOrders)
    .where(
      and(
        eq(supplyOrders.status, 'pending'),
        eq(supplyOrders.paymentMethod, 'cmi'),
        inArray(supplyOrders.paymentState, ['pending', 'failed']),
        eq(supplyOrders.stockReleased, false),
        sql`exists (select 1 from payments p where p.payable_type = 'supply_order' and p.payable_id = "supply_orders"."id"::text)`,
        sql`not ${stillReserved}`,
      ),
    )
    .limit(200);
  let n = 0;
  for (const { id } of due) {
    await db.transaction(async (tx) => {
      await tx.select({ id: supplyOrders.id }).from(supplyOrders).where(eq(supplyOrders.id, id)).for('update');
      // Relu sous verrou : le client a pu relancer un paiement entre-temps
      const [o] = await tx.select().from(supplyOrders).where(and(eq(supplyOrders.id, id), sql`not ${stillReserved}`));
      if (!o || !isPayable(o)) return;
      await abandonOrder(tx, o, 'expired');
      n++;
    }).catch((err: unknown) => logger.error({ err, orderId: id }, 'Commande sans paiement en cours : libération impossible')); // les autres continuent
  }
  return n;
}

/**
 * Commandes payées sans demande au CRM : API arrêtée entre la capture et ses suites, ou demande refusée. Reprises pendant 24 heures ;
 * l'e-mail « Commande reçue » a une clé d'unicité, il ne part pas deux fois.
 */
async function reprendreSuites(db: Db, now: Date): Promise<void> {
  const rows = await db
    .selectDistinct({ id: supplyOrders.id })
    .from(supplyOrders)
    .innerJoin(payments, and(eq(payments.payableType, 'supply_order'), sql`${payments.payableId} = ${supplyOrders.id}::text`, eq(payments.status, 'paid')))
    .where(
      and(
        eq(supplyOrders.status, 'confirmed'),
        eq(supplyOrders.paymentState, 'paid'),
        gte(payments.paidAt, new Date(now.getTime() - 24 * 3600_000)),
        lt(payments.paidAt, new Date(now.getTime() - 5 * 60_000)),
        notExists(db.select({ id: leads.id }).from(leads).where(and(eq(leads.subjectType, 'supply_order'), sql`${leads.subjectId} = ${supplyOrders.id}::text`))),
      ),
    )
    .limit(200);
  for (const { id } of rows) {
    const [o] = await db.select().from(supplyOrders).where(eq(supplyOrders.id, id));
    logger.warn({ code: o!.code }, 'Commande payée dont les suites manquaient : reprises');
    await afterOrderConfirmedForTeam(db, o!);
  }
}

registerPayable('supply_order', {
  async sweep(db, now) {
    await expireUnpaidOrders(db, now);
    await reprendreSuites(db, now);
  },
  async canCapture(tx, orderId) {
    const [o] = await tx.select().from(supplyOrders).where(eq(supplyOrders.id, orderId)).for('update');
    return !!o && isPayable(o);
  },
  async onPaid(tx, orderId) {
    const [o] = await tx.select().from(supplyOrders).where(eq(supplyOrders.id, orderId)).for('update');
    // canCapture vient de le vérifier sous le même verrou ; une erreur ici annule tout et la banque ne capture pas
    if (!o || !isPayable(o)) throw new Error(`Commande ${orderId} non payable au moment de la capture`);
    const [u] = await tx
      .update(supplyOrders)
      .set({ paymentState: 'paid', status: 'confirmed' })
      .where(eq(supplyOrders.id, orderId))
      .returning();
    await tx.insert(supplyOrderEvents).values({ orderId, status: u!.status, messageKey: 'historique.commande.carte_acceptee' });
  },
  async afterPaid(db, orderId) {
    const [o] = await db.select().from(supplyOrders).where(eq(supplyOrders.id, orderId));
    // Annulée entre la capture et ici : pas de « Commande reçue » ni de demande au CRM
    if (o?.paymentState === 'paid' && o.status === 'confirmed') await afterOrderConfirmedForTeam(db, o);
  },
  async onFailed(tx, orderId, payment, reason) {
    const [o] = await tx.select().from(supplyOrders).where(eq(supplyOrders.id, orderId)).for('update');
    if (!o || o.paymentState === 'paid' || o.status !== 'pending') return;
    // Un autre paiement est en cours pour cette commande : l'échec de celui-ci ne change rien
    if (await hasLivePayment(tx, 'supply_order', orderId, payment.id)) return;
    if (reason === 'expired' || reason === 'amount_mismatch') {
      await abandonOrder(tx, o, reason);
    } else {
      // Refus de la carte : la commande reste en attente, le client peut réessayer tant que le paiement n'a pas expiré
      await tx.update(supplyOrders).set({ paymentState: 'failed' }).where(eq(supplyOrders.id, orderId));
      await tx.insert(supplyOrderEvents).values({ orderId, status: 'pending', messageKey: 'historique.commande.paiement_refuse' });
    }
  },
  async onRefunded(tx, orderId, payment) {
    await tx.select({ id: supplyOrders.id }).from(supplyOrders).where(eq(supplyOrders.id, orderId)).for('update');
    // Commande débitée deux fois (avant A02-2) : rembourser le paiement en trop ne rend pas la commande « remboursée »
    const others = (await paidPaymentsFor(tx, 'supply_order', [orderId])).filter((p) => p.status === 'paid' && p.id !== payment.id);
    if (others.length) return;
    await tx.update(supplyOrders).set({ paymentState: 'refunded' }).where(eq(supplyOrders.id, orderId));
    await tx.insert(supplyOrderEvents).values({ orderId, status: 'refunded', messageKey: 'historique.commande.rembourse' });
  },
  async describe(db, orderId) {
    const [o] = await db.select().from(supplyOrders).where(eq(supplyOrders.id, orderId));
    return o ? { order: { code: o.code, status: o.status, paymentState: o.paymentState, totalCents: o.totalCents } } : {};
  },
});

// ------------------------------------------------------------ Administration des commandes

export async function adminListOrders(db: Db, q: { status?: Order['status']; paiement?: 'cod' | 'cmi'; q?: string; page: number }) {
  const like = q.q ? `%${likeEscape(q.q)}%` : null;
  const where = and(
    q.status ? eq(supplyOrders.status, q.status) : undefined,
    q.paiement ? eq(supplyOrders.paymentMethod, q.paiement) : undefined,
    like ? or(ilike(supplyOrders.code, like), ilike(supplyOrders.email, like), ilike(supplyOrders.lastName, like), ilike(supplyOrders.phone, like)) : undefined,
  );
  const [rows, [{ n }]] = (await Promise.all([
    db
      .select()
      .from(supplyOrders)
      .where(where)
      .orderBy(desc(supplyOrders.createdAt))
      .limit(50)
      .offset((q.page - 1) * 50),
    db.select({ n: count() }).from(supplyOrders).where(where),
  ])) as [Order[], [{ n: number }]];
  return { items: rows, total: Number(n) };
}

export async function adminGetOrder(db: Db, code: string) {
  const [o] = await db.select().from(supplyOrders).where(eq(supplyOrders.code, code));
  if (!o) throw AppError.notFound('Commande introuvable.');
  return { ...(await orderView(db, o)), id: o.id, userId: o.userId, note: o.note, stockReleased: o.stockReleased, canRestock: isRestockable(o) };
}

/** Libellé affiché d'un statut de commande (liste « statut.commande » du dictionnaire ; code en dernier recours). */
const statusLabel = (s: Order['status']) => listLabels('statut.commande', { [s]: s } as Record<string, string>)[s] ?? s;

const NEXT: Record<Order['status'], Order['status'][]> = { pending: ['confirmed', 'cancelled'], confirmed: ['shipped', 'cancelled'], shipped: ['delivered'], delivered: [], cancelled: [] };

export async function adminSetStatus(db: Db, code: string, input: { status: Order['status']; note?: string; trackingNumber?: string }, actorId: string) {
  const { order, mails } = await db.transaction(async (tx) => {
    let mails: Mail[] = [];
    const [found] = await tx.select({ id: supplyOrders.id }).from(supplyOrders).where(eq(supplyOrders.code, code));
    // rien-en-dur: motif interne d'annulation d'un paiement (journal des paiements de l'équipe)
    if (found && input.status === 'cancelled') await lockForPaymentChange(tx, found.id, 'Commande annulée par l’équipe');
    const [o] = await tx.select().from(supplyOrders).where(eq(supplyOrders.code, code)).for('update');
    if (!o) throw AppError.notFound('Commande introuvable.');
    if (!NEXT[o.status].includes(input.status)) throw AppError.conflict('INVALID_TRANSITION', fmt('Passage de « {de} » à « {vers} » impossible.', { de: statusLabel(o.status), vers: statusLabel(input.status) }));
    if (input.status === 'confirmed' && o.paymentMethod === 'cmi' && o.paymentState !== 'paid') throw AppError.conflict('NOT_PAID', 'Cette commande par carte n’est pas encore payée.');
    if (o.paymentState === 'refunded' && ['confirmed', 'shipped'].includes(input.status)) throw AppError.conflict('ORDER_REFUNDED', 'Cette commande a été remboursée : annulez-la pour remettre ses articles en stock.');
    // Colis revenu et remis en stock : « livrée » compterait une commande à la livraison comme payée
    if (input.status === 'delivered' && o.stockReleased) throw AppError.conflict('ORDER_RESTOCKED', 'Les articles de cette commande ont été remis en stock : elle ne peut plus être marquée livrée.');
    if (input.status === 'cancelled') {
      await releaseStock(tx, o);
      mails = await notifyRefundDue(tx, 'supply_order', [o.id], o.code, { reason: input.note });
    }
    const patch: Partial<Order> = { status: input.status };
    if (input.trackingNumber) patch.trackingNumber = input.trackingNumber;
    if (input.status === 'cancelled') {
      patch.cancelReason = input.note ?? textOf('api.commande.annulee_wisal');
      if (o.paymentState === 'pending') patch.paymentState = 'failed';
    }
    // Paiement à la livraison : encaissé à la remise du colis
    if (input.status === 'delivered' && o.paymentMethod === 'cod') patch.paymentState = 'paid';
    const [u] = await tx.update(supplyOrders).set(patch).where(eq(supplyOrders.id, o.id)).returning();
    await tx.insert(supplyOrderEvents).values({ orderId: o.id, status: input.status, note: input.note ?? null, actorId });
    return { order: u!, mails };
  });
  await envoyerInscrits(mails);
  const kind = order.status === 'confirmed' ? 'confirmed' : order.status === 'shipped' ? 'shipped' : order.status === 'delivered' ? 'delivered' : 'cancelled';
  await sendOrderEmail(db, order, kind).catch((err) => logger.error({ err }, 'Email de suivi de commande'));
  return adminGetOrder(db, code);
}

/**
 * Remise en stock d'une commande expédiée ou livrée, après retour et contrôle des articles : décision de l'équipe,
 * une seule fois, sans effet sur le statut, le paiement ni le code promo (il a bien servi).
 */
export async function restockOrder(db: Db, code: string, note: string | undefined, actorId: string, ip?: string) {
  await db.transaction(async (tx) => {
    const [o] = await tx.select().from(supplyOrders).where(eq(supplyOrders.code, code)).for('update');
    if (!o) throw AppError.notFound('Commande introuvable.');
    if (o.status !== 'shipped' && o.status !== 'delivered') throw AppError.conflict('NOT_SHIPPED', 'Seule une commande expédiée ou livrée se remet en stock ici : avant l’expédition, annulez-la.');
    if (!(await releaseStock(tx, o, { promo: false }))) throw AppError.conflict('ALREADY_RESTOCKED', 'Les articles de cette commande ont déjà été remis en stock.');
    await tx.insert(supplyOrderEvents).values({ orderId: o.id, status: o.status, messageKey: 'historique.commande.remise_en_stock', actorId });
    await audit(tx, { actorId, action: 'supply.order_restocked', targetType: 'supply_order', targetId: o.id, meta: { code: o.code, status: o.status, paymentState: o.paymentState, note }, ip });
  });
  return adminGetOrder(db, code);
}

// ------------------------------------------------------------ Avis, liste d'envies, devis

async function hasDeliveredProduct(db: DbOrTx, userId: string, productId: string) {
  const rows = await db
    .select({ id: supplyOrders.id })
    .from(supplyOrders)
    .innerJoin(supplyOrderItems, eq(supplyOrderItems.orderId, supplyOrders.id))
    .where(and(eq(supplyOrders.userId, userId), eq(supplyOrders.status, 'delivered'), eq(supplyOrderItems.productId, productId)))
    .limit(1);
  return rows.length > 0;
}

export async function addReview(db: Db, userId: string, slug: string, input: { rating: number; comment?: string }) {
  const [p] = await db.select().from(supplyProducts).where(eq(supplyProducts.slug, slug));
  if (!p) throw AppError.notFound('Produit introuvable.');
  if (!(await hasDeliveredProduct(db, userId, p.id))) throw AppError.forbidden('Seuls les clients ayant reçu ce produit peuvent laisser un avis.');
  const [r] = await db.insert(supplyReviews).values({ productId: p.id, userId, rating: input.rating, comment: input.comment ?? null }).onConflictDoNothing().returning();
  if (!r) throw AppError.conflict('ALREADY_REVIEWED', 'Vous avez déjà donné votre avis sur ce produit.');
  return r;
}

export async function wishlist(db: Db, userId: string) {
  const rows = await db
    .select({ p: supplyProducts })
    .from(supplyWishlist)
    .innerJoin(supplyProducts, eq(supplyProducts.id, supplyWishlist.productId))
    .where(and(eq(supplyWishlist.userId, userId), eq(supplyProducts.status, 'active')))
    .orderBy(desc(supplyWishlist.createdAt));
  const ctx = await cardCtx(
    db,
    rows.map((r) => r.p.id),
  );
  return rows.map((r) => card(r.p, ctx));
}

export async function toggleWish(db: Db, userId: string, productId: string, on: boolean) {
  if (on) {
    const [p] = await db.select({ id: supplyProducts.id }).from(supplyProducts).where(and(eq(supplyProducts.id, productId), eq(supplyProducts.status, 'active')));
    if (!p) throw AppError.notFound('Produit introuvable.');
    await db.insert(supplyWishlist).values({ userId, productId }).onConflictDoNothing();
  } else await db.delete(supplyWishlist).where(and(eq(supplyWishlist.userId, userId), eq(supplyWishlist.productId, productId)));
  return { wished: on };
}

/** Devis : prix du panier figés, valables N jours (paramètre). */
export async function createQuote(db: Db, userId: string) {
  const { cartId } = await ensureCart(db, { userId });
  const view = await cartView(db, cartId);
  const ok = view.items.filter((i) => !i.problem);
  if (!ok.length) throw AppError.badRequest('CART_EMPTY', 'Ajoutez des produits disponibles au panier pour obtenir un devis.');
  const { quoteValidityDays } = await getSetting(db, 'supply.checkout');
  const lines: QuoteLine[] = ok.map((i) => ({ productName: i.productName, variantLabel: i.variantLabel, sku: i.sku, unitPriceCents: i.unitPriceCents, qty: i.qty, lineTotalCents: i.lineTotalCents, vatRateBp: i.vatRateBp }));
  const year = new Date().getFullYear();
  const [q] = await db
    .insert(supplyQuotes)
    .values({ number: `DV-${year}-${randomBytes(3).toString('hex').toUpperCase()}`, userId, lines, subtotalCents: lines.reduce((s, l) => s + l.lineTotalCents, 0), validUntil: new Date(Date.now() + quoteValidityDays * 86_400_000) })
    .returning();
  return q!;
}

export async function getQuote(db: Db, id: string, userId: string) {
  const [q] = await db.select().from(supplyQuotes).where(and(eq(supplyQuotes.id, id), eq(supplyQuotes.userId, userId)));
  if (!q) throw AppError.notFound('Devis introuvable.');
  return q;
}

/** Devis administrateur : tous les devis émis, client et montant TTC/HT, recherche par numéro ou client. */
export async function adminListQuotes(db: Db, q: { q?: string | undefined; status?: 'valid' | 'expired' | undefined; page: number; pageSize: number }) {
  const conds: (SQL | undefined)[] = [q.status === 'valid' ? sql`${supplyQuotes.validUntil} > now()` : q.status === 'expired' ? sql`${supplyQuotes.validUntil} <= now()` : undefined];
  if (q.q) {
    const like = `%${likeEscape(q.q)}%`;
    conds.push(or(ilike(supplyQuotes.number, like), ilike(users.email, like), ilike(users.lastName, like), ilike(users.firstName, like)));
  }
  const where = and(...conds);
  const rows = await db
    .select({ q: supplyQuotes, email: users.email, firstName: users.firstName, lastName: users.lastName, phone: users.phone })
    .from(supplyQuotes)
    .innerJoin(users, eq(users.id, supplyQuotes.userId))
    .where(where)
    .orderBy(desc(supplyQuotes.createdAt), desc(supplyQuotes.id))
    .limit(q.pageSize)
    .offset((q.page - 1) * q.pageSize);
  const [agg] = await db.select({ total: count() }).from(supplyQuotes).innerJoin(users, eq(users.id, supplyQuotes.userId)).where(where);
  const now = new Date();
  return {
    items: rows.map((r) => {
      const vat = vatBreakdown(r.q.lines);
      return {
        id: r.q.id,
        number: r.q.number,
        createdAt: r.q.createdAt,
        validUntil: r.q.validUntil,
        expired: r.q.validUntil <= now,
        customer: { userId: r.q.userId, name: `${r.firstName} ${r.lastName}`, email: r.email, phone: r.phone },
        linesCount: r.q.lines.length,
        itemsCount: r.q.lines.reduce((s2, l) => s2 + l.qty, 0),
        totalTtcCents: r.q.subtotalCents,
        totalHtCents: vat.totalHtCents,
        totalVatCents: vat.totalVatCents,
      };
    }),
    total: agg?.total ?? 0,
    page: q.page,
    pageSize: q.pageSize,
  };
}

export async function adminGetQuote(db: Db, id: string) {
  const [r] = await db.select({ q: supplyQuotes, u: users }).from(supplyQuotes).innerJoin(users, eq(users.id, supplyQuotes.userId)).where(eq(supplyQuotes.id, id));
  if (!r) throw AppError.notFound('Devis introuvable.');
  return { quote: r.q, customer: { name: `${r.u.firstName} ${r.u.lastName}`, email: r.u.email, phone: r.u.phone ?? undefined }, vat: vatBreakdown(r.q.lines) };
}

/** `max` nul : tous (export du compte). */
export async function myQuotes(db: Db, userId: string, max: number | null = 50) {
  const rows = db
    .select({ id: supplyQuotes.id, number: supplyQuotes.number, subtotalCents: supplyQuotes.subtotalCents, validUntil: supplyQuotes.validUntil, createdAt: supplyQuotes.createdAt })
    .from(supplyQuotes)
    .where(eq(supplyQuotes.userId, userId))
    .orderBy(desc(supplyQuotes.createdAt));
  return max === null ? rows : rows.limit(max);
}
