/** Administration de la boutique Supply : catalogue, images, codes promo, ventes flash, villes de livraison. */
import { randomUUID } from 'node:crypto';
import { and, asc, count, desc, eq, exists, ilike, inArray, ne, or, sql } from 'drizzle-orm';
import type { z } from 'zod';
import type { Db } from '../../db/client.js';
import {
  supplyFlashSaleProducts,
  supplyFlashSales,
  supplyOrderItems,
  supplyPriceTiers,
  supplyProductImages,
  supplyProducts,
  supplyPromoCodes,
  supplyReviews,
  supplyShippingCities,
  supplyVariants,
} from '../../db/schema.js';
import { storage } from '../../shared/storage/storage.js';
import { AppError } from '../../shared/utils/AppError.js';
import { slugify, uniqueSlug } from '../../shared/utils/slug.js';
import { containsText, likeEscape } from '../search/search.sql.js';
import { getSetting } from '../settings/settings.service.js';
import { audit } from '../audit/audit.service.js';
import { cleanHtml } from '../cms/cms.schema.js';
import { imageOptions, processImage } from '../uploads/images.js';
import type { categoryInput, flashUpdate, productInput, productUpdate, promoUpdate, shippingCityInput, variantInput, variantUpdate } from './supply.schema.js';
import { fmt } from '../../shared/utils/message.js';
import { createCatalogCategory, deleteCatalogCategory, updateCatalogCategory } from '../taxonomy/catalog.js';

const MAX_IMAGES = 10;
const pgCode = (e: unknown) => (e as { cause?: { code?: string }; code?: string }).cause?.code ?? (e as { code?: string }).code;
const pgConstraint = (e: unknown) => (e as { cause?: { constraint?: string } }).cause?.constraint ?? (e as { constraint?: string }).constraint;

// ------------------------------------------------------------ Catégories (taxonomie commune, schéma `supply.category`, #50)
export async function createCategory(db: Db, input: z.infer<typeof categoryInput>, actorId: string) {
  const t = await createCatalogCategory(db, 'supply.category', { name: input.name, slug: input.slug ?? slugify(input.name), parentId: input.parentId ?? null, position: input.position ?? 0 }, actorId);
  await audit(db, { actorId, action: 'supply.category_created', targetType: 'supply_category', targetId: t.id });
  return { id: t.id, parentId: t.parentId, slug: t.slug, name: t.labelFr, position: t.sortOrder, createdAt: t.createdAt };
}

export async function updateCategory(db: Db, id: string, input: Partial<z.infer<typeof categoryInput>>, actorId: string) {
  if (input.parentId === id) throw AppError.badRequest('INVALID_PARENT', 'Une catégorie ne peut pas être son propre parent.');
  const t = await updateCatalogCategory(db, 'supply.category', id, input, actorId);
  await audit(db, { actorId, action: 'supply.category_updated', targetType: 'supply_category', targetId: id });
  return { id: t.id, parentId: t.parentId, slug: t.slug, name: t.labelFr, position: t.sortOrder, createdAt: t.createdAt };
}

export async function deleteCategory(db: Db, id: string, actorId: string) {
  const [{ n }] = (await db.select({ n: count() }).from(supplyProducts).where(eq(supplyProducts.categoryId, id))) as [{ n: number }];
  if (Number(n) > 0) throw AppError.conflict('CATEGORY_NOT_EMPTY', 'Déplacez d’abord les produits de cette catégorie.');
  await deleteCatalogCategory(db, 'supply.category', id, actorId);
  await audit(db, { actorId, action: 'supply.category_deleted', targetType: 'supply_category', targetId: id });
}

// ------------------------------------------------------------ Produits et variantes
async function writeTiers(tx: Parameters<Parameters<Db['transaction']>[0]>[0], variantId: string, tiers: { minQty: number; unitPriceCents: number }[] | undefined, basePrice: number) {
  if (tiers === undefined) return;
  for (const t of tiers) if (t.unitPriceCents >= basePrice) throw AppError.badRequest('INVALID_TIER', 'Un prix dégressif doit être inférieur au prix unitaire de base.');
  if (new Set(tiers.map((t) => t.minQty)).size !== tiers.length) throw AppError.badRequest('INVALID_TIER', 'Deux paliers ont la même quantité minimale.');
  await tx.delete(supplyPriceTiers).where(eq(supplyPriceTiers.variantId, variantId));
  if (tiers.length) await tx.insert(supplyPriceTiers).values(tiers.map((t) => ({ variantId, ...t })));
}

export async function createProduct(db: Db, input: z.infer<typeof productInput>, actorId: string) {
  try {
    const vatRateBp = input.vatRateBp ?? (await getSetting(db, 'supply.vat')).defaultRateBp;
    return await db.transaction(async (tx) => {
      const [p] = await tx
        .insert(supplyProducts)
        .values({ slug: uniqueSlug(input.name), name: input.name, brand: input.brand ?? null, description: cleanHtml(input.description ?? ''), categoryId: input.categoryId ?? null, status: input.status ?? 'draft', featured: input.featured ?? false, vatRateBp })
        .returning();
      for (const [i, v] of input.variants.entries()) {
        const [row] = await tx
          .insert(supplyVariants)
          .values({ productId: p!.id, sku: v.sku, label: v.label, priceCents: v.priceCents, compareAtCents: v.compareAtCents ?? null, stock: v.stock, active: v.active ?? true, position: i })
          .returning();
        await writeTiers(tx, row!.id, v.tiers, v.priceCents);
      }
      await audit(tx, { actorId, action: 'supply.product_created', targetType: 'supply_product', targetId: p!.id });
      return p!;
    });
  } catch (e) {
    if (pgCode(e) === '23505') throw AppError.conflict('SKU_TAKEN', 'Une référence (SKU) existe déjà.');
    throw e;
  }
}

export async function updateProduct(db: Db, id: string, input: z.infer<typeof productUpdate>, actorId: string) {
  const patch: Partial<typeof supplyProducts.$inferInsert> = {};
  if (input.name !== undefined) patch.name = input.name;
  if (input.brand !== undefined) patch.brand = input.brand;
  if (input.description !== undefined) patch.description = cleanHtml(input.description);
  if (input.categoryId !== undefined) patch.categoryId = input.categoryId;
  if (input.status !== undefined) patch.status = input.status;
  if (input.featured !== undefined) patch.featured = input.featured;
  if (input.vatRateBp !== undefined) patch.vatRateBp = input.vatRateBp;
  // Étiquettes seules : rien à écrire ici, la route les enregistre ensuite
  const [p] = Object.keys(patch).length ? await db.update(supplyProducts).set(patch).where(eq(supplyProducts.id, id)).returning() : await db.select().from(supplyProducts).where(eq(supplyProducts.id, id));
  if (!p) throw AppError.notFound('Produit introuvable.');
  await audit(db, { actorId, action: 'supply.product_updated', targetType: 'supply_product', targetId: id, meta: { fields: Object.keys(patch) } });
  return p;
}

export async function addVariant(db: Db, productId: string, v: z.infer<typeof variantInput>, actorId: string) {
  try {
    return await db.transaction(async (tx) => {
      const [{ n }] = (await tx.select({ n: count() }).from(supplyVariants).where(eq(supplyVariants.productId, productId))) as [{ n: number }];
      const [row] = await tx
        .insert(supplyVariants)
        .values({ productId, sku: v.sku, label: v.label, priceCents: v.priceCents, compareAtCents: v.compareAtCents ?? null, stock: v.stock, active: v.active ?? true, position: Number(n) })
        .returning();
      await writeTiers(tx, row!.id, v.tiers, v.priceCents);
      await audit(tx, { actorId, action: 'supply.variant_created', targetType: 'supply_variant', targetId: row!.id });
      return row!;
    });
  } catch (e) {
    if (pgCode(e) === '23505') throw AppError.conflict('SKU_TAKEN', 'Cette référence (SKU) existe déjà.');
    if (pgCode(e) === '23503') throw AppError.notFound('Produit introuvable.');
    throw e;
  }
}

export async function updateVariant(db: Db, variantId: string, v: z.infer<typeof variantUpdate>, actorId: string) {
  const save = db.transaction(async (tx) => {
    const [cur] = await tx.select().from(supplyVariants).where(eq(supplyVariants.id, variantId)).for('update');
    if (!cur) throw AppError.notFound('Variante introuvable.');
    if (v.expectedStock !== undefined && cur.stock !== v.expectedStock) {
      throw new AppError(409, 'STOCK_CHANGED', fmt('Rien n’a été enregistré : le stock est passé de {avant} à {maintenant} depuis l’ouverture. Vérifiez la quantité, puis enregistrez de nouveau.', { avant: v.expectedStock, maintenant: cur.stock }), { stock: cur.stock });
    }
    const patch: Partial<typeof supplyVariants.$inferInsert> = {};
    for (const k of ['sku', 'label', 'priceCents', 'compareAtCents', 'stock', 'active'] as const) if (v[k] !== undefined) (patch as Record<string, unknown>)[k] = v[k];
    const [row] = Object.keys(patch).length ? await tx.update(supplyVariants).set(patch).where(eq(supplyVariants.id, variantId)).returning() : [cur];
    await writeTiers(tx, variantId, v.tiers, row!.priceCents);
    await audit(tx, { actorId, action: 'supply.variant_updated', targetType: 'supply_variant', targetId: variantId, meta: { fields: Object.keys(v), stock: v.stock } });
    return row!;
  });
  return save.catch((e: unknown) => {
    if (pgCode(e) === '23505') throw AppError.conflict('SKU_TAKEN', 'Cette référence (SKU) existe déjà.');
    throw e;
  });
}

/** `q` : nom ou marque (sans accents ni casse), ou référence d'une variante. */
export async function adminListProducts(db: Db, page: number, trash: 'exclude' | 'only' = 'exclude', q?: string) {
  // Corbeille commune (ADMIN-CRUD-2) : les produits supprimés n'apparaissent que dans la vue « Corbeille »
  const inTrash = sql`exists (select 1 from content_trash t where t.target_type = 'supply_product' and t.target_id = "supply_products"."id")`;
  const bySku = (text: string) => exists(db.select({ x: sql`1` }).from(supplyVariants).where(and(eq(supplyVariants.productId, supplyProducts.id), ilike(supplyVariants.sku, `%${likeEscape(text)}%`))));
  const where = and(trash === 'only' ? inTrash : sql`not ${inTrash}`, q ? or(containsText(supplyProducts.searchText, q), bySku(q)) : undefined);
  const rows = await db.select().from(supplyProducts).where(where).orderBy(desc(supplyProducts.updatedAt), desc(supplyProducts.id)).limit(50).offset((page - 1) * 50);
  const vars = rows.length
    ? await db
        .select()
        .from(supplyVariants)
        .where(
          inArray(
            supplyVariants.productId,
            rows.map((r) => r.id),
          ),
        )
        .orderBy(asc(supplyVariants.position))
    : [];
  return rows.map((p) => ({ ...p, variants: vars.filter((v) => v.productId === p.id) }));
}

export async function adminGetProduct(db: Db, id: string) {
  const [p] = await db.select().from(supplyProducts).where(eq(supplyProducts.id, id));
  if (!p) throw AppError.notFound('Produit introuvable.');
  const vars = await db.select().from(supplyVariants).where(eq(supplyVariants.productId, id)).orderBy(asc(supplyVariants.position));
  const tiers = vars.length
    ? await db
        .select()
        .from(supplyPriceTiers)
        .where(
          inArray(
            supplyPriceTiers.variantId,
            vars.map((v) => v.id),
          ),
        )
    : [];
  const imgs = await db.select().from(supplyProductImages).where(eq(supplyProductImages.productId, id)).orderBy(asc(supplyProductImages.position));
  return {
    ...p,
    variants: vars.map((v) => ({ ...v, tiers: tiers.filter((t) => t.variantId === v.id).map((t) => ({ minQty: t.minQty, unitPriceCents: t.unitPriceCents })) })),
    images: imgs.map((i) => ({ id: i.id, small: storage.publicUrl(`${i.storageKey}-sm.webp`), large: storage.publicUrl(`${i.storageKey}-lg.webp`), position: i.position, origine: i.origine })),
  };
}

/** Images : réencodées en WebP (EXIF supprimé), contenu vérifié par le pipeline d'images commun. */
export async function addImages(db: Db, productId: string, files: Buffer[], actorId: string) {
  const [p] = await db.select({ id: supplyProducts.id }).from(supplyProducts).where(eq(supplyProducts.id, productId));
  if (!p) throw AppError.notFound('Produit introuvable.');
  const [{ n }] = (await db.select({ n: count() }).from(supplyProductImages).where(eq(supplyProductImages.productId, productId))) as [{ n: number }];
  if (Number(n) + files.length > MAX_IMAGES) throw AppError.badRequest('TOO_MANY_PHOTOS', fmt('{max} images maximum par produit.', { max: MAX_IMAGES }));
  const imgOpts = await imageOptions();
  const processed = await Promise.all(files.map((f) => processImage(f, imgOpts)));
  const rows = [];
  for (const [i, img] of processed.entries()) {
    const key = `supply/${productId}/${randomUUID()}`;
    await storage.put('public', `${key}-lg.webp`, img.large, 'image/webp');
    await storage.put('public', `${key}-sm.webp`, img.small, 'image/webp');
    rows.push({ productId, storageKey: key, width: img.width, height: img.height, position: Number(n) + i });
  }
  const inserted = await db.insert(supplyProductImages).values(rows).returning();
  await audit(db, { actorId, action: 'supply.images_added', targetType: 'supply_product', targetId: productId, meta: { count: files.length } });
  return inserted;
}

export async function deleteImage(db: Db, productId: string, imageId: string, actorId: string) {
  const [img] = await db.delete(supplyProductImages).where(and(eq(supplyProductImages.id, imageId), eq(supplyProductImages.productId, productId))).returning();
  if (!img) throw AppError.notFound('Image introuvable.');
  await storage.delete('public', `${img.storageKey}-lg.webp`).catch(() => undefined);
  await storage.delete('public', `${img.storageKey}-sm.webp`).catch(() => undefined);
  await audit(db, { actorId, action: 'supply.image_deleted', targetType: 'supply_product', targetId: productId });
}

export async function reorderImages(db: Db, productId: string, ids: string[]) {
  const imgs = await db.select({ id: supplyProductImages.id }).from(supplyProductImages).where(eq(supplyProductImages.productId, productId));
  if (imgs.length !== ids.length || !imgs.every((i) => ids.includes(i.id))) throw AppError.badRequest('INVALID_ORDER', 'La liste doit contenir toutes les images du produit.');
  await db.transaction(async (tx) => {
    for (const [i, id] of ids.entries()) await tx.update(supplyProductImages).set({ position: i }).where(eq(supplyProductImages.id, id));
  });
}

/** Suppression définitive seulement si jamais commandé ; sinon archivage (l'historique des commandes reste lisible). */
export async function deleteProduct(db: Db, id: string, actorId: string) {
  const [{ n }] = (await db.select({ n: count() }).from(supplyOrderItems).where(eq(supplyOrderItems.productId, id))) as [{ n: number }];
  if (Number(n) > 0) {
    await db.update(supplyProducts).set({ status: 'archived' }).where(eq(supplyProducts.id, id));
    await audit(db, { actorId, action: 'supply.product_archived', targetType: 'supply_product', targetId: id });
    return { archived: true };
  }
  // Les lignes d'images partent en cascade : leurs fichiers aussi (ils restaient sur le disque, trouvé par l'e2e CRUD)
  const images = await db.select({ key: supplyProductImages.storageKey }).from(supplyProductImages).where(eq(supplyProductImages.productId, id));
  await db.delete(supplyProducts).where(eq(supplyProducts.id, id));
  for (const img of images) {
    await storage.delete('public', `${img.key}-lg.webp`).catch(() => undefined);
    await storage.delete('public', `${img.key}-sm.webp`).catch(() => undefined);
  }
  await audit(db, { actorId, action: 'supply.product_deleted', targetType: 'supply_product', targetId: id });
  return { archived: false };
}

// ------------------------------------------------------------ Codes promo, ventes flash, livraison
export async function listPromos(db: Db) {
  return db.select().from(supplyPromoCodes).orderBy(desc(supplyPromoCodes.createdAt));
}

export async function upsertPromo(db: Db, id: string | null, input: z.infer<typeof promoUpdate>, actorId: string) {
  if (input.kind === 'percent' && input.value > 90) throw AppError.badRequest('INVALID_PROMO', 'Remise de 90 % maximum.');
  if (input.startsAt && input.expiresAt && input.startsAt >= input.expiresAt) throw AppError.badRequest('INVALID_DATES', 'La date de fin doit suivre la date de début.');
  const values = {
    code: input.code,
    kind: input.kind,
    value: input.value,
    minSubtotalCents: input.minSubtotalCents ?? 0,
    maxUses: input.maxUses ?? null,
    oncePerCustomer: input.oncePerCustomer ?? true,
    startsAt: input.startsAt ?? null,
    expiresAt: input.expiresAt ?? null,
    active: input.active ?? true,
  };
  try {
    return await db.transaction(async (tx) => {
      if (id) {
        const [now] = await tx.select({ revision: supplyPromoCodes.revision }).from(supplyPromoCodes).where(eq(supplyPromoCodes.id, id)).for('update');
        if (!now) throw AppError.notFound('Code promo introuvable.');
        if (input.revision !== undefined && input.revision !== now.revision) throw AppError.conflict('PROMO_CHANGED', 'Une autre personne a modifié ce code promo : rechargez-le avant d’enregistrer.');
      }
      const [row] = id
        ? await tx.update(supplyPromoCodes).set({ ...values, revision: sql`${supplyPromoCodes.revision} + 1` }).where(eq(supplyPromoCodes.id, id)).returning()
        : await tx.insert(supplyPromoCodes).values(values).returning();
      await audit(tx, { actorId, action: id ? 'supply.promo_updated' : 'supply.promo_created', targetType: 'supply_promo', targetId: row!.id, meta: { code: row!.code } });
      return row!;
    });
  } catch (e) {
    if (pgCode(e) === '23505') throw AppError.conflict('PROMO_EXISTS', 'Ce code promo existe déjà.');
    if (pgCode(e) === '23514') {
      if (pgConstraint(e) === 'supply_promo_used_le_max') throw AppError.badRequest('INVALID_PROMO', 'Le plafond d’utilisations est inférieur aux utilisations déjà faites.');
      throw AppError.badRequest('INVALID_PROMO', 'Une valeur de ce code promo n’est pas acceptée : vérifiez la remise, le montant minimum et les dates.');
    }
    throw e;
  }
}

export async function listFlashSales(db: Db) {
  const sales = await db.select().from(supplyFlashSales).orderBy(desc(supplyFlashSales.startsAt));
  const links = sales.length
    ? await db
        .select()
        .from(supplyFlashSaleProducts)
        .where(
          inArray(
            supplyFlashSaleProducts.flashSaleId,
            sales.map((s) => s.id),
          ),
        )
    : [];
  return sales.map((s) => ({ ...s, productIds: links.filter((l) => l.flashSaleId === s.id).map((l) => l.productId) }));
}

export async function upsertFlashSale(db: Db, id: string | null, input: z.infer<typeof flashUpdate>, actorId: string) {
  if (input.startsAt >= input.endsAt) throw AppError.badRequest('INVALID_DATES', 'La date de fin doit suivre la date de début.');
  return db.transaction(async (tx) => {
    const values = { name: input.name, discountPercent: input.discountPercent, startsAt: input.startsAt, endsAt: input.endsAt, active: input.active ?? true };
    if (id) {
      const [now] = await tx.select({ revision: supplyFlashSales.revision }).from(supplyFlashSales).where(eq(supplyFlashSales.id, id)).for('update');
      if (!now) throw AppError.notFound('Vente flash introuvable.');
      if (input.revision !== undefined && input.revision !== now.revision) throw AppError.conflict('FLASH_SALE_CHANGED', 'Une autre personne a modifié cette vente flash : rechargez-la avant d’enregistrer.');
    }
    const [saved] = id
      ? await tx.update(supplyFlashSales).set({ ...values, revision: sql`${supplyFlashSales.revision} + 1` }).where(eq(supplyFlashSales.id, id)).returning()
      : await tx.insert(supplyFlashSales).values(values).returning();
    const row = saved!;
    const exist = await tx.select({ id: supplyProducts.id }).from(supplyProducts).where(inArray(supplyProducts.id, input.productIds));
    if (exist.length !== new Set(input.productIds).size) throw AppError.badRequest('UNKNOWN_PRODUCT', 'Un produit de la liste n’existe pas.');
    await tx.delete(supplyFlashSaleProducts).where(eq(supplyFlashSaleProducts.flashSaleId, row.id));
    await tx.insert(supplyFlashSaleProducts).values([...new Set(input.productIds)].map((productId) => ({ flashSaleId: row.id, productId })));
    await audit(tx, { actorId, action: id ? 'supply.flash_updated' : 'supply.flash_created', targetType: 'supply_flash_sale', targetId: row.id });
    return row;
  });
}

export async function listShippingCities(db: Db) {
  return db.select().from(supplyShippingCities).orderBy(asc(supplyShippingCities.city));
}

export async function upsertShippingCity(db: Db, id: string | null, input: z.infer<typeof shippingCityInput>, actorId: string) {
  try {
    const values = { city: input.city, feeCents: input.feeCents, active: input.active ?? true };
    const [row] = id ? await db.update(supplyShippingCities).set(values).where(eq(supplyShippingCities.id, id)).returning() : await db.insert(supplyShippingCities).values(values).returning();
    if (!row) throw AppError.notFound('Ville introuvable.');
    await audit(db, { actorId, action: 'supply.shipping_city_saved', targetType: 'supply_shipping_city', targetId: row.id, meta: { city: row.city, feeCents: row.feeCents } });
    return row;
  } catch (e) {
    if (pgCode(e) === '23505') throw AppError.conflict('CITY_EXISTS', 'Cette ville a déjà un tarif.');
    throw e;
  }
}

export async function deleteShippingCity(db: Db, id: string, actorId: string) {
  await db.delete(supplyShippingCities).where(eq(supplyShippingCities.id, id));
  await audit(db, { actorId, action: 'supply.shipping_city_deleted', targetType: 'supply_shipping_city', targetId: id });
}

export async function hideReview(db: Db, reviewId: string, hidden: boolean, actorId: string) {
  const [r] = await db.update(supplyReviews).set({ hidden }).where(eq(supplyReviews.id, reviewId)).returning();
  if (!r) throw AppError.notFound('Avis introuvable.');
  await audit(db, { actorId, action: hidden ? 'supply.review_hidden' : 'supply.review_shown', targetType: 'supply_review', targetId: reviewId });
  return r;
}

export async function adminListReviews(db: Db) {
  return db
    .select({ id: supplyReviews.id, rating: supplyReviews.rating, comment: supplyReviews.comment, hidden: supplyReviews.hidden, createdAt: supplyReviews.createdAt, product: supplyProducts.name })
    .from(supplyReviews)
    .innerJoin(supplyProducts, eq(supplyProducts.id, supplyReviews.productId))
    .where(ne(supplyReviews.rating, 0))
    .orderBy(desc(supplyReviews.createdAt))
    .limit(200);
}
